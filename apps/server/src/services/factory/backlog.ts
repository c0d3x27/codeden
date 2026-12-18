import type { FactoryItem, FactoryLoop, Project } from "@codeden/contracts";
import { type FactoryContext, raiseInbox } from "./context";
import { itemHeld } from "./hold";
import { legacyCiWait } from "./legacy-ci";
import { busySlots } from "./slots";
import { WAITING_STAGES } from "./store";

/** A dependency is an earlier issue in this project. Closing or rejecting it
 * does not supply the implementation. Watching starts after the merge. */
export function issueIndex(ctx: FactoryContext, projectId: string) {
  const index = new Map<number, FactoryItem>();
  for (const item of ctx.store.items(projectId)) {
    if (item.issue && !index.has(item.issue.number)) index.set(item.issue.number, item);
  }
  return index;
}

export function blockedBy(item: FactoryItem, index: Map<number, FactoryItem>) {
  return (item.dependsOn ?? []).filter((n) => {
    const stage = index.get(n)?.stage;
    return stage !== "watching" && stage !== "merged";
  });
}

export function nextDiscovery(ctx: FactoryContext, loop: FactoryLoop): number | null {
  const { projectId, tuning, scout } = loop;
  if (scout.round || !tuning.minBacklog) return null;
  const index = issueIndex(ctx, projectId);
  const queued = ctx.store.items(projectId, WAITING_STAGES).filter((i) => !itemHeld(ctx, i));
  const available = queued.filter((i) => !blockedBy(i, index).length).length;
  if (available >= tuning.minBacklog) return null;
  const last = scout.lastRoundAt;
  if (!last) return 0;
  const merged = ctx.store
    .items(projectId, ["watching", "merged"])
    .some((i) => i.mergedAt && i.mergedAt > last);
  if (merged) return 0;
  // An empty round backs off to the normal cadence. Bound speculative work
  // when every new issue requires the same foundation.
  const normal = tuning.discoveryIntervalMin * 60_000;
  const refill =
    !scout.emptyRounds &&
    !scout.lastRoundNote &&
    queued.length - available < tuning.minBacklog + tuning.maxIssuesPerRound;
  return Date.parse(last) + (refill ? Math.min(normal, 120_000) : normal);
}

const EMPTY =
  "The scout finished several rounds without filing work. Check whether the vision is complete or clarify the next milestone and run the scout again.";

/** Surface a concrete cause. Regular idle periods and planned pauses are quiet. */
export function diagnoseStall(
  ctx: FactoryContext,
  project: Project,
  loop: FactoryLoop,
): { reason: string; notify?: boolean } | undefined {
  if (
    loop.state === "stopped" ||
    loop.state === "paused" ||
    loop.drain ||
    project.killSwitch ||
    ctx.settings.get().factory.killSwitch
  )
    return;
  const items = ctx.store.items(project.id);
  const stuck = items.find(
    (i) =>
      i.failureKind === "stuck" &&
      i.pr?.state === "open" &&
      i.stage === "failed" &&
      !legacyCiWait(i),
  );
  const waiting = items.filter((i) => i.stage === "backlog" && !itemHeld(ctx, i));
  const index = issueIndex(ctx, project.id);
  const blocked = waiting.map((i) => blockedBy(i, index));
  const shared = blocked[0]?.find((n) => blocked.every((b) => b.includes(n)));
  const root = shared ? index.get(shared) : undefined;
  const reason = shared
    ? `All queued work depends on issue #${shared}${root?.pr ? ` (PR #${root.pr.number})` : ""}.`
    : "";
  if (stuck?.reason)
    return {
      reason: [stuck.reason, root?.id === stuck.id ? reason : ""].filter(Boolean).join(" "),
    };
  const idle = busySlots(ctx, project.id) === 0 && !loop.scout.round;
  if (!idle) return;
  if (root && legacyCiWait(root)) return;
  if (shared && (!root || ["rejected", "failed", "escalated", "ignored"].includes(root.stage)))
    return { reason: `${reason} Review the prerequisite before work can resume.`, notify: true };
  const overdue = (at: string) =>
    ctx.now().getTime() - Date.parse(at) > Math.max(600_000, ctx.ciGraceMs);
  const pr = items.find(
    (i) =>
      i.stage === "verifying" &&
      i.pr &&
      overdue(i.nudges.merge_queued ?? i.nudges.verifying ?? i.createdAt),
  );
  if (pr?.pr) {
    const detail = pr.checks.find((c) => c.state === "pending")?.detail ?? pr.note;
    if (
      pr.checks.some(
        (c) => c.name === "ci" && c.state === "pending" && c.detail === "CI is running",
      )
    )
      return;
    if (detail)
      return { reason: [`PR #${pr.pr.number}: ${detail}`, reason].filter(Boolean).join(" ") };
    if (project.factoryLimits.autoMerge)
      return {
        reason: `PR #${pr.pr.number} has not merged. Check the merge queue and branch rules.`,
        notify: true,
      };
  }
  if (
    items.some((i) => i.stage === "building" || i.stage === "verifying" || i.stage === "watching")
  )
    return;
  const ready = waiting.find((i) => !blockedBy(i, index).length && overdue(i.createdAt));
  if (ready)
    return {
      reason:
        ready.note ??
        `No agent has started “${ready.title}”. Check available providers and the daily merge limit.`,
      notify: true,
    };
  if (
    project.autonomyMode === "dark_factory" &&
    loop.tuning.minBacklog &&
    !waiting.length &&
    (loop.scout.emptyRounds ?? 0) >= 2
  )
    return { reason: EMPTY, notify: true };
}

/** Escalated PRs have their own actionable inbox entries. Only raise a new
 * planning question once per idle spell, even if the user dismisses it. */
export function watchBacklog(ctx: FactoryContext, project: Project, loop: FactoryLoop) {
  const stall = diagnoseStall(ctx, project, loop);
  const id = `inbox:factory-backlog:${project.id}`;
  const old = ctx.inbox.find(id);
  if (!stall?.notify) {
    if (
      old?.status === "open" &&
      ctx.store
        .items(project.id, ["building", "watching", "merged"])
        .some((i) => (i.mergedAt ?? i.updatedAt) > old.updatedAt)
    )
      ctx.inbox.close(old, "resolved", { note: "Work resumed" });
    return;
  }
  const { reason } = stall;
  if (
    old?.body === reason &&
    !ctx.store
      .items(project.id, ["merged", "watching"])
      .some((i) => i.mergedAt && i.mergedAt > old.updatedAt)
  )
    return;
  raiseInbox(ctx, {
    id,
    kind: "message",
    notify: "needs_you",
    projectId: project.id,
    title: "Factory backlog needs attention",
    body: reason,
  });
}
