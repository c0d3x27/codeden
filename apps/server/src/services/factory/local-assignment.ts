import { isFactoryMode, type LocalIssueRef } from "@codeden/contracts";
import type { Db } from "../../db/client";
import { conflict } from "../errors";
import { sameRealPath } from "../projects/detect";
import type { AgentChoice } from "./agent-choice";
import { budgetSpend, type FactoryContext } from "./context";
import { localProject } from "./local-access";
import type { LocalForge } from "./local-forge";
import { withLocalOperation } from "./local-operation";
import { localGit } from "./local-revision";
import { localBuilderKey } from "./local-session-request";
import { budgetExceeded, hasBudget, localDay } from "./policy";
import { visionPathOf } from "./vision";

/**
 * Internal one-issue dispatch, using the existing factory's session launcher and
 * budget policy. It is not a separate scheduler. No unattended tick calls it yet.
 * Explicit model selection prevents automatic provider fallback, but does not
 * itself attest that the provider's configured endpoint is offline.
 */
export async function assignLocalIssue(
  db: Db,
  ctx: FactoryContext,
  forge: LocalForge,
  ref: LocalIssueRef,
  agent: AgentChoice,
) {
  return withLocalOperation(db, ref.projectId, async () => {
    const project = localProject(db, ref.projectId, true);
    const issue = forge.issues.get(ref);
    const assertAdmission = () => {
      const current = localProject(db, ref.projectId, true);
      if (
        JSON.stringify(current) !== JSON.stringify(project) ||
        current.killSwitch ||
        ctx.settings.get().factory.killSwitch ||
        !isFactoryMode(current.autonomyMode) ||
        current.execution.backend !== "local" ||
        ctx.store.loop(ref.projectId)?.drain ||
        ctx.store.loop(ref.projectId)?.state === "paused" ||
        forge.issues.get(ref).state !== "open"
      ) {
        throw conflict("Local factory is stopped or its configuration changed", "local_admission");
      }
      if (
        forge.checks.hasUnfinished(ref.projectId) ||
        forge.merges
          .history(ref.projectId)
          .some((a) => a.state === "prepared" || a.state === "uncertain")
      ) {
        throw conflict("Resolve unfinished local operations first", "local_admission");
      }
      // Never create a second builder on restart or after an ambiguous launch.
      if (ctx.repo.list({ projectId: ref.projectId, workKey: localBuilderKey(ref) }).length) {
        throw conflict("This issue already has a builder session", "local_issue_assigned");
      }
      if (ctx.sessions.activeCount(ref.projectId) >= current.factoryLimits.maxConcurrentSessions) {
        throw conflict("No factory session slot is available", "local_admission");
      }
      const spend = budgetSpend(ctx, ref.projectId, localDay(ctx.now()), current.factoryLimits);
      if (!hasBudget(current.factoryLimits) || budgetExceeded(spend, current.factoryLimits)) {
        throw conflict("Set a daily budget with remaining allowance", "local_admission");
      }
    };
    assertAdmission();
    if (!agent.model || agent.model === "default" || agent.provider === "auto") {
      throw conflict(
        "Choose an explicit provider and model for local work",
        "local_model_required",
      );
    }
    const choice = (await ctx.sessions.choices()).find((p) => p.id === agent.provider);
    if (!choice?.checked || !choice.runnable) {
      throw conflict("The selected provider is not ready", "local_provider_unavailable");
    }
    const git = (args: string[]) => localGit(ctx.exec, project.path, args);
    const branch = project.defaultBranch;
    if (!branch) throw conflict("Choose the local base branch", "local_admission");
    const [root, remotes, head] = await Promise.all([
      git(["rev-parse", "--show-toplevel"]),
      git(["remote"]),
      git(["rev-parse", "--verify", "--end-of-options", `refs/heads/${branch}^{commit}`]),
    ]);
    const sha = head.stdout.trim();
    if (
      [root, remotes, head].some((r) => r.code !== 0) ||
      !sameRealPath(root.stdout.trim(), project.path) ||
      remotes.stdout.trim() ||
      !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(sha)
    ) {
      throw conflict(
        "Local factory requires an available repository without remotes",
        "local_admission",
      );
    }
    const visionPath = visionPathOf(project).replaceAll("\\", "/");
    const vision = await git(["show", `${sha}:${visionPath}`]);
    if (vision.code !== 0 || !vision.stdout.trim() || vision.stdout.length >= 1024 * 1024) {
      throw conflict("Commit the project vision to the base branch first", "vision_required");
    }
    assertAdmission();
    if (JSON.stringify(forge.issues.get(ref)) !== JSON.stringify(issue)) {
      throw conflict("The issue changed during assignment", "local_admission");
    }
    return ctx.sessions.startLocalBuilder(issue, sha, vision.stdout, agent);
  });
}
