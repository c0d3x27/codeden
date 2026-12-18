import { FactoryStatus, isFactoryMode, type Project } from "@codeden/contracts";
import { budgetSpend, type FactoryContext, visionOf } from "./context";
import { localDrainStatus } from "./local-drain";
import type { LocalForge } from "./local-forge";
import { localReviewKey } from "./local-review-request";
import { localScoutKey } from "./local-scout";
import { localBuilderKey } from "./local-session-request";
import { localDay } from "./policy";
import { isFactorySession } from "./starter";

/** Native status without calling GitHub or presenting invented pull requests. */
export function buildLocalStatus(
  ctx: FactoryContext,
  forge: LocalForge,
  project: Project,
  previewAvailable: boolean,
): FactoryStatus {
  const id = project.id;
  const now = ctx.now();
  const loop = ctx.store.loopOrNew(id, now);
  const spend = budgetSpend(ctx, id, localDay(now), project.factoryLimits);
  const globalKill = ctx.settings.get().factory.killSwitch;
  const stopped = project.killSwitch || globalKill;
  const snapshot = forge.snapshot(id);
  const assigned = (workKey: string) => {
    const matches = ctx.repo.list({ projectId: id, workKey }).filter(isFactorySession);
    return matches.length === 1 ? (matches[0]?.id ?? null) : null;
  };
  return FactoryStatus.parse({
    projectId: id,
    mode: project.autonomyMode,
    experimental: isFactoryMode(project.autonomyMode),
    loopState: stopped ? "stopped" : loop.state,
    pausedReason: loop.pausedReason,
    drain: stopped ? null : localDrainStatus(ctx, forge, id, loop),
    killSwitch: project.killSwitch,
    globalKillSwitch: globalKill,
    limits: project.factoryLimits,
    tuning: loop.tuning,
    spendToday: { usd: Math.round(spend.usd * 10_000) / 10_000, tokens: spend.tokens },
    mergesToday: snapshot.merges.filter(
      (a) =>
        a.state === "merged" && a.finishedAt && localDay(new Date(a.finishedAt)) === localDay(now),
    ).length,
    consecutiveFailures: loop.consecutiveFailures,
    activeSessions: ctx.sessions.activeCount(id),
    backlog: [],
    inProgress: [],
    mergeChecks: [],
    recent: [],
    visionExists: visionOf(project).exists,
    lastDigest: null,
    lastTickAt: ctx.store.lastTick(id) ?? loop.lastTickAt,
    local: {
      previewAvailable,
      activationAvailable: project.execution.backend === "local" && !project.archivedAt,
      pipeline: stopped
        ? {
            state: "stopped",
            issue: loop.localPipeline?.issue ?? null,
            detail:
              loop.localPipeline?.state === "stopped"
                ? loop.localPipeline.detail
                : "Factory is stopped",
          }
        : (loop.localPipeline ?? null),
      scout: loop.localScout ?? null,
      scoutSessionId: loop.localScout ? assigned(localScoutKey(loop.localScout.id)) : null,
      assignments: snapshot.issues.map((issue) => {
        const change = snapshot.changes.find((c) => c.issueNumber === issue.ref.number);
        const reviewerSessionId = change ? assigned(localReviewKey(change.revision)) : null;
        const reviewer = reviewerSessionId ? ctx.repo.get(reviewerSessionId) : null;
        const turnCount = reviewer ? ctx.repo.turnCount(reviewer.id) : 0;
        const retries = [
          ...(loop.localReviewResumes ?? []),
          ...(loop.localReviewSubmissionRetries ?? []),
        ];
        return {
          issueNumber: issue.ref.number,
          builderSessionId: assigned(localBuilderKey(issue.ref)),
          reviewerSessionId,
          reviewRetryAvailable: Boolean(
            change &&
              issue.state === "open" &&
              issue.title === change.title &&
              issue.body === change.body &&
              loop.localPipeline?.state === "blocked" &&
              loop.localPipeline.issue?.number === issue.ref.number &&
              reviewer?.status === "idle" &&
              reviewer.autonomy === "read_only" &&
              !reviewer.archivedAt &&
              !reviewer.worktreeRemovedAt &&
              turnCount > 0 &&
              !ctx.sessions.hasPendingMessage(reviewer.id) &&
              !loop.localReviewOwnerRetries?.some((entry) => entry.sessionId === reviewer.id) &&
              !retries.some(
                (entry) => entry.sessionId === reviewer.id && turnCount <= entry.priorTurnCount,
              ) &&
              !forge.changes.pendingRevision(change.revision.ref) &&
              forge.changes.currentReviews(change.revision.ref).length === 0,
          ),
        };
      }),
      issues: snapshot.issues,
      changes: snapshot.changes.map((change) => ({
        change,
        reviews: forge.changes.currentReviews(change.revision.ref),
        check: forge.checks.latest(change.revision.ref),
      })),
      merges: snapshot.merges,
      unfinishedChecks: forge.checks.hasUnfinished(id),
      recoverableChecks: forge.checks.recoverable(id),
    },
  });
}
