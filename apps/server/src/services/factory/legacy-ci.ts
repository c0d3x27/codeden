import type { FactoryItem } from "@codeden/contracts";
import type { FactoryContext } from "./context";
import { stuckDecisionId, stuckInboxId } from "./stuck";

const OLD_FAILURE = "CI can never run on this repository:";

/** Older builds stopped an open PR solely because the repository had no workflows.
 * Only that specific failure is obsolete. Other stuck work still needs a decision. */
export function legacyCiWait(item: FactoryItem): boolean {
  return (
    item.stage === "failed" &&
    item.failureKind === "stuck" &&
    item.source !== "revert" &&
    item.pr?.state === "open" &&
    item.reason?.startsWith(OLD_FAILURE) === true
  );
}

/** Before the first active tick, show the pending recovery without changing saved history. */
export function pendingCiRecheck(item: FactoryItem): FactoryItem {
  if (!legacyCiWait(item)) return item;
  const note = "CodeDen will recheck this pull request when the factory runs.";
  return {
    ...item,
    failureKind: "infrastructure",
    reason: null,
    note,
    checks: item.checks.map((c) =>
      c.name === "ci" ? { ...c, state: "pending", detail: note } : c,
    ),
  };
}

/** The first version with automatic CI detection could recover and even merge
 * a PR without retiring its old decision. There is no failed item to revisit
 * in that case. Only settle the matching alert on the same project and PR. */
export function settleLegacyCiNotices(ctx: FactoryContext): void {
  const prefixes = [stuckInboxId(""), stuckDecisionId("")];
  for (const alert of ctx.inbox.list()) {
    if (!alert.pr || !alert.body?.includes(OLD_FAILURE)) continue;
    const prefix = prefixes.find((p) => alert.id.startsWith(p));
    if (!prefix) continue;
    const item = ctx.store.item(alert.id.slice(prefix.length));
    if (item?.projectId !== alert.projectId || item?.pr?.number !== alert.pr.number) continue;
    if (item.stage === "verifying" || item.pr.state === "merged" || item.pr.state === "closed")
      ctx.inbox.close(alert, "resolved", {
        note: "This pull request no longer needs a CI decision.",
      });
  }
}
