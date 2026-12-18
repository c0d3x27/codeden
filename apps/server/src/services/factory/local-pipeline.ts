import {
  isActiveSession,
  isFactoryMode,
  type LocalIssueRef,
  type LocalPipelineStep,
} from "@codeden/contracts";
import type { Db } from "../../db/client";
import { errorMessage } from "../errors";
import type { AgentChoice } from "./agent-choice";
import { budgetSpend, type FactoryContext } from "./context";
import { localProject } from "./local-access";
import { assignLocalIssue } from "./local-assignment";
import { localDrainAllows } from "./local-drain";
import type { LocalForge } from "./local-forge";
import { publishLocalBuilder, resumeLocalReview, startLocalReview } from "./local-handoff";
import { localMergeEvidence } from "./local-merge-evidence";
import { requestLocalRevision } from "./local-retry";
import { localReviewKey, localReviewToolName } from "./local-review-request";
import { localBuilderKey } from "./local-session-request";
import { budgetExceeded, hasBudget, localDay } from "./policy";
import { isFactorySession } from "./starter";

/**
 * Advance one work item by at most one side effect. Durable sessions, revisions,
 * reviews and check runs are the checkpoints; no agent's prose advances a gate.
 * Initially serial across issues. Revisions use durable, bounded dispatch intents.
 * The existing scheduler will call this only after local readiness is established.
 */
export async function advanceLocalPipeline(
  db: Db,
  ctx: FactoryContext,
  forge: LocalForge,
  projectId: string,
  builder: AgentChoice,
  reviewer: AgentChoice,
): Promise<LocalPipelineStep> {
  const project = localProject(db, projectId, false);
  const step = (
    state: LocalPipelineStep["state"],
    detail: string,
    issue: LocalIssueRef | null = null,
  ): LocalPipelineStep => ({ state, issue, detail });
  if (
    project.archivedAt ||
    project.killSwitch ||
    ctx.settings.get().factory.killSwitch ||
    !isFactoryMode(project.autonomyMode)
  ) {
    return step("stopped", "Local factory is stopped");
  }
  if (ctx.store.loop(projectId)?.state === "paused") {
    return step("blocked", "Local factory is paused");
  }
  if (
    forge.checks.hasUnfinished(projectId) ||
    forge.merges.history(projectId).some((a) => a.state === "prepared" || a.state === "uncertain")
  ) {
    return step("blocked", "Resolve interrupted operations before continuing");
  }
  if (
    !hasBudget(project.factoryLimits) ||
    budgetExceeded(
      budgetSpend(ctx, projectId, localDay(ctx.now()), project.factoryLimits),
      project.factoryLimits,
    )
  ) {
    return step("blocked", "Daily factory budget is unavailable or exhausted");
  }
  const open = forge.issues
    .list(projectId)
    .filter((i) => i.state === "open" && localDrainAllows(ctx, i.ref));
  const work = open[0];
  if (!work) return step("idle", "No open local issues");
  const ref = work.ref;
  const result = (state: LocalPipelineStep["state"], detail: string) => step(state, detail, ref);
  try {
    const builders = ctx.repo
      .list({ projectId, workKey: localBuilderKey(ref) })
      .filter(isFactorySession);
    const proposals = forge.changes.list(projectId).filter((c) => c.issueNumber === ref.number);
    if (builders.length > 1 || proposals.length > 1) {
      return result("blocked", "Multiple builders or proposals require owner review");
    }
    const session = builders[0];
    const change = proposals[0];
    if (!session) {
      if (ctx.store.loop(projectId)?.drain) {
        return result("blocked", "No new builder may start during a drain");
      }
      if (change) return result("blocked", "A proposal exists without a factory builder");
      const started = await assignLocalIssue(db, ctx, forge, ref, builder);
      return started.status === "started"
        ? result("building", "Builder assigned")
        : result("blocked", "Builder admission did not start a session");
    }
    if (isActiveSession(session) || ctx.sessions.hasPendingMessage(session.id)) {
      return result("building", "Builder is still working");
    }
    if (session.status !== "idle" || session.archivedAt) {
      return result("blocked", "Builder needs recovery before publication");
    }
    if (!change) {
      await publishLocalBuilder(db, ctx, forge, ref);
      return result("reviewing", "Committed builder change published");
    }
    if (change.author.kind !== "session" || change.author.sessionId !== session.id) {
      return result("blocked", "Proposal is not owned by the assigned builder");
    }
    if (work.title !== change.title || work.body !== change.body) {
      return result("blocked", "Issue requirements changed; owner recovery is required");
    }
    const pending = forge.changes.pendingRevision(change.revision.ref);
    if (pending) {
      if (
        pending.builderSessionId !== session.id ||
        ctx.repo.turnCount(session.id) <= pending.priorTurnCount
      ) {
        return result(
          "blocked",
          "Revision delivery or completion is unverified; inspect the builder",
        );
      }
      await publishLocalBuilder(db, ctx, forge, ref, change.revision);
      return result("reviewing", "Revised commit published; fresh independent review required");
    }
    const reviews = forge.changes.currentReviews(change.revision.ref);
    const reviewers = ctx.repo
      .list({ projectId, workKey: localReviewKey(change.revision) })
      .filter(isFactorySession);
    if (reviewers.length > 1) return result("blocked", "Multiple review assignments");
    const assigned = reviewers[0];
    if (!assigned) {
      const started = await startLocalReview(db, ctx, forge, change.revision.ref, reviewer);
      return started.status === "started"
        ? result("reviewing", "Independent reviewer assigned")
        : result("blocked", "Reviewer admission did not start a session");
    }
    if (isActiveSession(assigned) || ctx.sessions.hasPendingMessage(assigned.id)) {
      return result("reviewing", "Independent review is still running");
    }
    const recovery = ctx.store
      .loop(projectId)
      ?.localReviewResumes?.find((entry) => entry.sessionId === assigned.id);
    const submissionRetry = ctx.store
      .loop(projectId)
      ?.localReviewSubmissionRetries?.find((entry) => entry.sessionId === assigned.id);
    const ownerRetry = ctx.store
      .loop(projectId)
      ?.localReviewOwnerRetries?.find((entry) => entry.sessionId === assigned.id);
    if (
      assigned.status === "stopped" &&
      !recovery &&
      !submissionRetry &&
      !ownerRetry &&
      reviews.length === 0
    ) {
      await resumeLocalReview(db, ctx, forge, change.revision.ref, assigned, reviewer);
      return result("reviewing", "Interrupted independent reviewer resumed");
    }
    if (
      ownerRetry &&
      (assigned.status !== "idle" || ctx.repo.turnCount(assigned.id) <= ownerRetry.priorTurnCount)
    ) {
      return result("blocked", "Owner reviewer retry delivery or completion is unverified");
    }
    if (
      submissionRetry &&
      (assigned.status !== "idle" ||
        ctx.repo.turnCount(assigned.id) <= submissionRetry.priorTurnCount)
    ) {
      return result(
        "blocked",
        "Reviewer retry delivery or completion is unverified; inspect the reviewer",
      );
    }
    if (
      (recovery && ctx.repo.turnCount(assigned.id) <= recovery.priorTurnCount) ||
      assigned.status !== "idle" ||
      assigned.archivedAt ||
      assigned.autonomy !== "read_only" ||
      ctx.repo.turnCount(assigned.id) === 0
    ) {
      return result("blocked", "Independent review needs attention");
    }
    const verdict = reviews.find(
      (r) => r.reviewer.kind === "session" && r.reviewer.sessionId === assigned.id,
    );
    if (!verdict) {
      if (ownerRetry) {
        return result("blocked", "Owner reviewer retry exhausted; authenticated verdict required");
      }
      if (submissionRetry) {
        return result(
          "blocked",
          "Reviewer submission retry exhausted; inspect the reviewer and obtain an authenticated verdict",
        );
      }
      const reviewTools = ["factory_submit_local_review", localReviewToolName(reviewer.provider)];
      if (reviews.length === 0 && ctx.repo.latestTurnHasTextToolCall(assigned, ...reviewTools)) {
        await resumeLocalReview(
          db,
          ctx,
          forge,
          change.revision.ref,
          assigned,
          reviewer,
          "submission",
        );
        return result("reviewing", "Independent reviewer asked to submit its completed review");
      }
      return result("blocked", "Independent review needs attention");
    }
    if (reviews.some((r) => r !== verdict && r.verdict === "request_changes")) {
      return result("blocked", "Conflicting review requires owner attention");
    }
    if (verdict.verdict === "request_changes") {
      const detail = await requestLocalRevision(db, ctx, forge, change, session, builder, "review");
      return result("building", detail);
    }
    const check = forge.checks.latest(change.revision.ref);
    if (!check || check.state === "recovered") {
      const run = await forge.checks.run(
        change.revision.ref,
        change.revision,
        () =>
          !ctx.settings.get().factory.killSwitch &&
          localDrainAllows(ctx, ref) &&
          ctx.store.loop(projectId)?.state !== "paused",
      );
      return run.state === "passed"
        ? result("checking", "Local checks passed; verifying evidence")
        : result("blocked", "Local checks did not pass");
    }
    if (check.state !== "passed") {
      if (
        check.state === "failed" &&
        check.results.some((r) => r.status === "failed" && r.exitCode !== null && r.exitCode !== 0)
      ) {
        const detail = await requestLocalRevision(
          db,
          ctx,
          forge,
          change,
          session,
          builder,
          "checks",
        );
        return result("building", detail);
      }
      return result("blocked", "Local checks need attention");
    }
    const evidence = await localMergeEvidence(
      db,
      ctx.exec,
      forge.changes,
      forge.checks,
      change.revision.ref,
    );
    return evidence.ready
      ? result("ready", "Review and checks passed; merge authorization still required")
      : result("blocked", evidence.blockers.join("; "));
  } catch (error) {
    return result("blocked", errorMessage(error));
  }
}
