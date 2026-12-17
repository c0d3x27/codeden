import type { FactoryItem, FactoryLoop } from "@codeden/contracts";
import type { CiExpectation, PolicyReads } from "./ci-policy";
import type { FactoryContext } from "./context";
import type { FactoryPr } from "./github-port";
import { MAX_RECOVERIES, recoveries } from "./recover";

type Decision = { absent?: boolean; wait?: string } & (
  | { stuck: string; action: string }
  | { stuck?: never }
);

export interface VerificationRead {
  pr: FactoryPr;
  expected?: CiExpectation;
}

/** Look up missing checks immediately. This read can overlap other PRs, but
 * the queue still checks the live head, checks and rules again before merge. */
export async function readVerification(
  ctx: FactoryContext,
  loop: FactoryLoop,
  item: FactoryItem,
  number: number,
  read?: () => Promise<FactoryPr>,
  policies?: PolicyReads,
): Promise<VerificationRead> {
  const pr = await (read ? read() : ctx.github.prDetails(item.projectId, number));
  if (
    pr.ref.state === "merged" ||
    pr.ref.state === "closed" ||
    pr.mergeable === "conflicting" ||
    (pr.checks !== "none" && !(pr.checks === "pending" && pr.reportedChecks === 0)) ||
    (!loop.tuning.requireCi && item.source !== "revert" && pr.mergeState !== "blocked")
  )
    return { pr };
  const expected = await ctx.github
    .ciExpectation(item.projectId, pr, policies)
    .catch(() => "unknown" as const);
  return { pr, expected };
}

/** The timer follows the head through restarts. A pending rollup, even an empty
 * one, is positive evidence and can never take the no-CI route. */
export function inspectCi(
  ctx: FactoryContext,
  loop: FactoryLoop,
  item: FactoryItem,
  { pr, expected }: VerificationRead,
  { age, headAge }: { age: number; headAge: number },
  kicking: boolean,
): Decision {
  if (pr.mergeable === "conflicting") return {};
  const timeout = age >= ctx.ciGraceMs;
  const limit = Math.max(60, loop.tuning.watchTimeoutMin) * 60_000;
  const missing = pr.checks === "none";
  if (pr.checks === "pending" && age >= limit)
    return {
      stuck: "CI has not finished within the waiting period.",
      action: "Check for a stalled runner or pending approval on GitHub, then retry the item.",
    };
  if (!expected) return {};
  // A PR that previously reported checks may use an external CI service
  // invisible to Actions. Keep its startup window after a push or rebase.
  if (expected === "absent" && item.nudges.ci_reported && headAge < Math.min(60_000, ctx.ciGraceMs))
    return { wait: "Waiting for previously reported checks to start on the new commit" };
  if (expected === "required" || item.source === "revert") {
    const wait = "GitHub has not reported the required checks.";
    return timeout
      ? {
          wait,
          stuck: wait,
          action:
            "Check the required workflows and branch rules on GitHub. Run the missing checks, then retry the item.",
        }
      : { wait };
  }
  if (!missing) return {};
  if (expected === "absent" && pr.mergeState !== "blocked" && pr.mergeState !== "unstable")
    return { absent: true };
  if (expected !== "configured") {
    const wait =
      pr.mergeState === "blocked"
        ? "GitHub is blocking the merge and reports no checks."
        : "Could not confirm the branch rules or CI configuration.";
    return timeout
      ? {
          wait,
          stuck: wait,
          action:
            "Check required reviews, branch rules and GitHub Actions read access, then retry the item.",
        }
      : { wait };
  }
  if (age >= limit || (timeout && !kicking && recoveries(item) >= MAX_RECOVERIES))
    return {
      stuck: "Configured CI did not start after retries.",
      action: "Check the workflow triggers and runner availability, then retry the item.",
    };
  return {};
}
