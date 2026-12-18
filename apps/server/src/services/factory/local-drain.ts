import type {
  FactoryDrainStatus,
  FactoryLoop,
  LocalIssueRef,
  LocalPipelineStep,
  Project,
} from "@codeden/contracts";
import { type FactoryContext, raiseInbox } from "./context";
import { stoppedLoop } from "./controls";
import { drainInboxId } from "./drain";
import type { LocalForge } from "./local-forge";
import { localBuilderKey } from "./local-session-request";
import { isFactorySession } from "./starter";

export function localDrainAllows(ctx: FactoryContext, ref: LocalIssueRef): boolean {
  const loop = ctx.store.loop(ref.projectId);
  return (
    !loop?.drain ||
    (!localDrainExpired(ctx, loop) && loop.drain.itemIds.includes(localBuilderKey(ref)))
  );
}

/** Snapshot only issues with an existing factory assignment. No new intake during a drain. */
export function beginLocalDrain(
  ctx: FactoryContext,
  forge: LocalForge,
  projectId: string,
  limitMin: number | null | undefined,
): FactoryLoop {
  const now = ctx.now();
  const loop = ctx.store.loopOrNew(projectId, now);
  const deadline = limitMin ? new Date(now.getTime() + limitMin * 60_000).toISOString() : null;
  if (loop.drain) {
    return limitMin === undefined ? loop : { ...loop, drain: { ...loop.drain, deadline } };
  }
  const itemIds = forge.issues
    .list(projectId)
    .filter(
      (issue) =>
        issue.state === "open" &&
        ctx.repo.list({ projectId, workKey: localBuilderKey(issue.ref) }).some(isFactorySession),
    )
    .map((issue) => localBuilderKey(issue.ref));
  return {
    ...loop,
    state: loop.state === "paused" ? "paused" : "draining",
    drain: { startedAt: now.toISOString(), itemIds, deadline },
  };
}

function localBusy(ctx: FactoryContext, projectId: string): boolean {
  return (
    ctx.sessions.activeCount(projectId) > 0 ||
    ctx.sessions.list(projectId).some((session) => ctx.sessions.hasPendingMessage(session.id))
  );
}

export function localDrainStatus(
  _ctx: FactoryContext,
  forge: LocalForge,
  projectId: string,
  loop: FactoryLoop,
): FactoryDrainStatus | null {
  const drain = loop.drain;
  if (!drain) return null;
  const open = forge.issues
    .list(projectId)
    .filter(
      (issue) => issue.state === "open" && drain.itemIds.includes(localBuilderKey(issue.ref)),
    );
  return {
    since: drain.startedAt,
    deadline: drain.deadline,
    total: drain.itemIds.length,
    inFlight: open.length,
  };
}

export function localDrainExpired(ctx: FactoryContext, loop: FactoryLoop): boolean {
  return Boolean(loop.drain?.deadline && ctx.now().getTime() >= Date.parse(loop.drain.deadline));
}

/**
 * Stop at a safe checkpoint or at the deadline. Keep idle builders and all local
 * evidence on an ordinary drain so a later resume does not lose their work.
 * A blocked issue waits for the owner instead of holding a drain indefinitely.
 */
export async function finishLocalDrain(
  ctx: FactoryContext,
  forge: LocalForge,
  project: Project,
  loop: FactoryLoop,
  step?: LocalPipelineStep,
): Promise<{ loop: FactoryLoop; stoppedSessions: string[] }> {
  if (!loop.drain || project.killSwitch || ctx.settings.get().factory.killSwitch) {
    return { loop, stoppedSessions: [] };
  }
  const id = project.id;
  const expired = localDrainExpired(ctx, loop);
  const remaining = localDrainStatus(ctx, forge, id, loop)?.inFlight ?? 0;
  const blocked = step?.state === "blocked" || step?.state === "stopped";
  const manual = step?.state === "ready" && !project.factoryLimits.autoMerge;
  if (!expired && (localBusy(ctx, id) || (remaining > 0 && !blocked && !manual))) {
    return { loop, stoppedSessions: [] };
  }
  ctx.setKillSwitch(id, true);
  const stoppedSessions = expired
    ? (await Promise.all([ctx.sessions.stopAll(id), forge.checks.cancelActive(id)]))[0]
    : [];
  const unresolved =
    forge.checks.hasUnfinished(id) ||
    forge.merges.history(id).some((a) => a.state === "prepared" || a.state === "uncertain");
  const detail = expired
    ? "Local drain deadline reached; stopped with retained evidence"
    : unresolved || blocked || manual || remaining > 0
      ? "Local drain stopped at an owner-review checkpoint; evidence retained"
      : "Local drain finished; no new work admitted";
  raiseInbox(ctx, {
    id: drainInboxId(id),
    kind: expired || unresolved ? "run_failed" : "automation_result",
    notify: expired || unresolved ? "failure" : "factory",
    projectId: id,
    title: "Local factory stopped",
    body: detail,
  });
  return {
    loop: {
      ...stoppedLoop(ctx.store.loopOrNew(id, ctx.now())),
      localPipeline: { state: "stopped", issue: step?.issue ?? null, detail },
    },
    stoppedSessions,
  };
}
