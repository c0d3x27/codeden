import {
  isFactoryMode,
  type LocalChangeRef,
  type LocalChangeRevision,
  type LocalIssueRef,
  type LocalReviewSubmission,
  type Project,
  type Session,
} from "@codeden/contracts";
import type { Db } from "../../db/client";
import { conflict, forbidden } from "../errors";
import type { Exec } from "../exec";
import { sameRealPath } from "../projects/detect";
import type { AgentChoice } from "./agent-choice";
import { budgetSpend, type FactoryContext } from "./context";
import { localProject } from "./local-access";
import { sameRevision } from "./local-changes";
import { localDrainAllows } from "./local-drain";
import type { LocalForge } from "./local-forge";
import { withLocalOperation } from "./local-operation";
import { localReviewKey, localReviewRequest, localReviewToolName } from "./local-review-request";
import { captureLocalRevision, localGit } from "./local-revision";
import { localBuilderKey } from "./local-session-request";
import { budgetExceeded, hasBudget, localDay } from "./policy";
import { isFactorySession } from "./starter";

function activeProject(db: Db, ctx: FactoryContext, projectId: string): Project {
  const project = localProject(db, projectId, true);
  if (
    !isFactoryMode(project.autonomyMode) ||
    project.killSwitch ||
    ctx.settings.get().factory.killSwitch
  ) {
    throw conflict("Local factory is not running", "factory_stopped");
  }
  return project;
}

/** A real linked checkout, on the claimed branch and commit, not the owner's root. */
export async function verifyCheckout(exec: Exec, project: Project, session: Session, sha: string) {
  const path = session.worktreePath;
  if (!path || session.worktreeRemovedAt || sameRealPath(path, project.path)) {
    throw conflict("The assigned worktree is not available", "local_worktree_missing");
  }
  const git = (args: string[]) => localGit(exec, path, args);
  const [root, common, original, head, branch, status] = await Promise.all([
    git(["rev-parse", "--show-toplevel"]),
    git(["rev-parse", "--path-format=absolute", "--git-common-dir"]),
    localGit(exec, project.path, ["rev-parse", "--path-format=absolute", "--git-common-dir"]),
    git(["rev-parse", "HEAD"]),
    git(["symbolic-ref", "--short", "HEAD"]),
    git(["status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignore-submodules=none"]),
  ]);
  if (
    [root, common, original, head, branch, status].some((r) => r.code !== 0) ||
    !sameRealPath(root.stdout.trim(), path) ||
    !sameRealPath(common.stdout.trim(), original.stdout.trim()) ||
    head.stdout.trim() !== sha ||
    branch.stdout.trim() !== session.branch ||
    status.stdout.length !== 0
  ) {
    throw conflict(
      "The assigned worktree is dirty or does not match the commit",
      "local_stale_tree",
    );
  }
}

function assertSettled(ctx: FactoryContext, session: Session): void {
  if (
    session.status !== "idle" ||
    session.archivedAt ||
    ctx.repo.turnCount(session.id) === 0 ||
    ctx.sessions.hasPendingMessage(session.id)
  ) {
    throw conflict("Wait for the builder's completed turn", "local_builder_not_settled");
  }
}

/** Server publication from real Git state, never from a builder's text claiming success. */
export async function publishLocalBuilder(
  db: Db,
  ctx: FactoryContext,
  forge: LocalForge,
  ref: LocalIssueRef,
  previous?: LocalChangeRevision,
) {
  return withLocalOperation(db, ref.projectId, async () => {
    const project = activeProject(db, ctx, ref.projectId);
    const issue = forge.issues.get(ref);
    const builders = ctx.repo
      .list({ projectId: ref.projectId, workKey: localBuilderKey(ref) })
      .filter(isFactorySession);
    const builder = builders[0];
    if (builders.length !== 1 || !builder?.branch || issue.state !== "open") {
      throw conflict("No unique builder for this open issue", "local_builder_missing");
    }
    assertSettled(ctx, builder);
    const captured = await captureLocalRevision(ctx.exec, project, builder.branch);
    if (
      previous &&
      (!sameRevision(forge.changes.get(previous.ref).revision, previous) ||
        captured.baseSha !== previous.baseSha ||
        captured.headSha === previous.headSha)
    ) {
      throw conflict("A new commit on the same base is required", "local_revision_unchanged");
    }
    await verifyCheckout(ctx.exec, project, builder, captured.headSha);
    const current = ctx.repo.get(builder.id);
    assertSettled(ctx, current);
    if (
      current.branch !== builder.branch ||
      current.worktreePath !== builder.worktreePath ||
      JSON.stringify(activeProject(db, ctx, ref.projectId)) !== JSON.stringify(project) ||
      JSON.stringify(forge.issues.get(ref)) !== JSON.stringify(issue)
    ) {
      throw conflict("Assignment changed during publication", "stale_change");
    }
    return forge.changes.publish(
      ref.projectId,
      { issueNumber: ref.number, headBranch: builder.branch, title: issue.title, body: issue.body },
      { kind: "session", sessionId: builder.id },
      captured,
    );
  });
}

/** Start at most one independent review session per immutable generation. */
export async function startLocalReview(
  db: Db,
  ctx: FactoryContext,
  forge: LocalForge,
  ref: LocalChangeRef,
  agent: AgentChoice,
) {
  return withLocalOperation(db, ref.projectId, async () => {
    const project = activeProject(db, ctx, ref.projectId);
    const change = forge.changes.get(ref);
    const key = localReviewKey(change.revision);
    const assertAdmission = () => {
      const current = activeProject(db, ctx, ref.projectId);
      if (
        JSON.stringify(current) !== JSON.stringify(project) ||
        !sameRevision(forge.changes.get(ref).revision, change.revision) ||
        !localDrainAllows(ctx, { ...ref, number: change.issueNumber }) ||
        ctx.store.loop(ref.projectId)?.state === "paused" ||
        forge.issues.get({ ...ref, number: change.issueNumber }).state !== "open" ||
        ctx.repo.list({ projectId: ref.projectId, workKey: key }).length ||
        forge.checks.hasUnfinished(ref.projectId) ||
        forge.merges
          .history(ref.projectId)
          .some((a) => a.state === "prepared" || a.state === "uncertain") ||
        ctx.sessions.activeCount(ref.projectId) >= current.factoryLimits.maxConcurrentSessions ||
        !hasBudget(current.factoryLimits) ||
        budgetExceeded(
          budgetSpend(ctx, ref.projectId, localDay(ctx.now()), current.factoryLimits),
          current.factoryLimits,
        )
      ) {
        throw conflict("Local reviewer admission is blocked", "local_admission");
      }
    };
    assertAdmission();
    const choice = (await ctx.sessions.choices()).find((p) => p.id === agent.provider);
    if (!choice?.checked || !choice.runnable) {
      throw conflict("The selected review provider is not ready", "local_provider_unavailable");
    }
    const captured = await captureLocalRevision(ctx.exec, project, change.headBranch);
    if (
      captured.headSha !== change.revision.headSha ||
      captured.baseSha !== change.revision.baseSha
    ) {
      throw conflict("The published revision is stale", "stale_change");
    }
    assertAdmission();
    return ctx.sessions.startLocalReviewer(change, agent);
  });
}

/** Recover a reviewer once per failure kind, preserving its exact assignment and worktree. */
export async function resumeLocalReview(
  db: Db,
  ctx: FactoryContext,
  forge: LocalForge,
  ref: LocalChangeRef,
  reviewer: Session,
  agent: AgentChoice,
  recovery: "interrupted" | "submission" | "owner" = "interrupted",
  expectedRevision?: LocalChangeRevision,
): Promise<void> {
  return withLocalOperation(db, ref.projectId, async () => {
    const project = activeProject(db, ctx, ref.projectId);
    const change = forge.changes.get(ref);
    const key = localReviewKey(change.revision);
    const issueRef = { ...ref, number: change.issueNumber };
    const priorTurnCount = ctx.repo.turnCount(reviewer.id);
    const owner = recovery === "owner";
    const submission = recovery === "submission";
    const reviewTool = localReviewToolName(agent.provider);
    const reviewTools = ["factory_submit_local_review", reviewTool];
    const assertAdmission = () => {
      const current = activeProject(db, ctx, ref.projectId);
      const loop = ctx.store.loopOrNew(ref.projectId, ctx.now());
      const assigned = ctx.repo.list({ projectId: ref.projectId, workKey: key });
      const session = ctx.repo.get(reviewer.id);
      const issue = forge.issues.get(issueRef);
      const automaticRetries = [
        ...(loop.localReviewResumes ?? []),
        ...(loop.localReviewSubmissionRetries ?? []),
      ];
      const ownerRetryBlocked =
        !expectedRevision ||
        !sameRevision(change.revision, expectedRevision) ||
        loop.localPipeline?.state !== "blocked" ||
        loop.localPipeline.issue?.number !== change.issueNumber ||
        priorTurnCount === 0 ||
        ctx.sessions.activeCount(ref.projectId) !== 0 ||
        automaticRetries.some(
          (entry) => entry.sessionId === session.id && priorTurnCount <= entry.priorTurnCount,
        );
      const automaticRetryBlocked =
        loop.localReviewSubmissionRetries?.some((entry) => entry.sessionId === session.id) ||
        (submission
          ? !ctx.repo.latestTurnHasTextToolCall(session, ...reviewTools) ||
            loop.localReviewResumes?.some(
              (entry) => entry.sessionId === session.id && priorTurnCount <= entry.priorTurnCount,
            )
          : loop.localReviewResumes?.some((entry) => entry.sessionId === session.id));
      if (
        JSON.stringify(current) !== JSON.stringify(project) ||
        !loop.enabledAt ||
        loop.state === "paused" ||
        loop.drain ||
        loop.tuning.reviewerProvider !== agent.provider ||
        loop.tuning.reviewerModel !== agent.model ||
        !sameRevision(forge.changes.get(ref).revision, change.revision) ||
        (owner ? ownerRetryBlocked : automaticRetryBlocked) ||
        forge.changes.pendingRevision(ref) ||
        issue.state !== "open" ||
        issue.title !== change.title ||
        issue.body !== change.body ||
        assigned.length !== 1 ||
        assigned[0]?.id !== session.id ||
        !isFactorySession(session) ||
        session.status !== (submission || owner ? "idle" : "stopped") ||
        session.archivedAt ||
        session.worktreeRemovedAt ||
        session.autonomy !== "read_only" ||
        session.provider !== agent.provider ||
        session.model !== agent.model ||
        session.worktreePath !== reviewer.worktreePath ||
        session.branch !== reviewer.branch ||
        ctx.repo.turnCount(session.id) !== priorTurnCount ||
        ctx.sessions.hasPendingMessage(session.id) ||
        loop.localReviewOwnerRetries?.some((entry) => entry.sessionId === session.id) ||
        forge.changes.currentReviews(ref).length ||
        forge.checks.hasUnfinished(ref.projectId) ||
        forge.merges
          .history(ref.projectId)
          .some(
            (a) =>
              a.state === "prepared" ||
              a.state === "uncertain" ||
              (a.state === "merged" && a.revision.ref.number === ref.number),
          ) ||
        ctx.sessions.activeCount(ref.projectId) >= current.factoryLimits.maxConcurrentSessions ||
        !hasBudget(current.factoryLimits) ||
        budgetExceeded(
          budgetSpend(ctx, ref.projectId, localDay(ctx.now()), current.factoryLimits),
          current.factoryLimits,
        )
      ) {
        throw conflict("Local review recovery is blocked", "local_admission");
      }
      return loop;
    };
    assertAdmission();
    const captured = await captureLocalRevision(ctx.exec, project, change.headBranch);
    if (
      captured.baseSha !== change.revision.baseSha ||
      captured.headSha !== change.revision.headSha
    ) {
      throw conflict("The published revision is stale", "stale_change");
    }
    await verifyCheckout(ctx.exec, project, reviewer, change.revision.headSha);
    const loop = assertAdmission();
    const text = submission
      ? [
          `Use the actual ${reviewTool} tool immediately to submit your already completed review. Keep the body under 100 words if possible. Do not print the tool call as text, repeat the review, edit files or merge. Confirm the actual tool response. Do not approve on uncertainty.`,
          `Revision: ${JSON.stringify(change.revision)}`,
        ].join("\n\n")
      : localReviewRequest(change, agent).input?.text;
    if (!text) throw new Error("Missing review brief");
    // Save before sending: an uncertain delivery must not cause another attempt.
    const entry = { sessionId: reviewer.id, priorTurnCount };
    ctx.store.saveLoop(
      owner
        ? { ...loop, localReviewOwnerRetries: [...(loop.localReviewOwnerRetries ?? []), entry] }
        : submission
          ? {
              ...loop,
              localReviewSubmissionRetries: [...(loop.localReviewSubmissionRetries ?? []), entry],
            }
          : { ...loop, localReviewResumes: [...(loop.localReviewResumes ?? []), entry] },
    );
    await ctx.sessions.startTurn(reviewer.id, text);
  });
}

function reviewAssignment(db: Db, ctx: FactoryContext, forge: LocalForge, sessionId: string) {
  const session = ctx.repo.get(sessionId);
  if (!session.projectId || !isFactorySession(session) || session.autonomy !== "read_only") {
    throw forbidden(
      "Only an assigned read-only reviewer may submit a verdict",
      "local_review_role",
    );
  }
  const project = activeProject(db, ctx, session.projectId);
  const change = forge.changes
    .list(project.id)
    .find((c) => localReviewKey(c.revision) === session.workKey);
  if (!change || session.archivedAt) {
    throw forbidden("No current local review assignment", "local_review_role");
  }
  return { session, project, change };
}

export function canSubmitLocalReview(
  db: Db,
  ctx: FactoryContext,
  forge: LocalForge,
  sessionId: string,
) {
  try {
    reviewAssignment(db, ctx, forge, sessionId);
    return true;
  } catch {
    return false;
  }
}

/** The authenticated reviewer's identity and exact worktree are checked on the server. */
export async function submitLocalReview(
  db: Db,
  ctx: FactoryContext,
  forge: LocalForge,
  sessionId: string,
  input: LocalReviewSubmission,
) {
  const { session, project, change } = reviewAssignment(db, ctx, forge, sessionId);
  return withLocalOperation(db, project.id, async () => {
    if (!sameRevision(change.revision, input.revision)) {
      throw conflict("The reviewed revision is stale", "stale_change");
    }
    await verifyCheckout(ctx.exec, project, session, change.revision.headSha);
    const captured = await captureLocalRevision(ctx.exec, project, change.headBranch);
    const current = reviewAssignment(db, ctx, forge, sessionId);
    if (
      !sameRevision(current.change.revision, change.revision) ||
      current.session.worktreePath !== session.worktreePath ||
      current.session.branch !== session.branch ||
      captured.baseSha !== change.revision.baseSha ||
      captured.headSha !== change.revision.headSha
    ) {
      throw conflict("The review assignment changed", "stale_change");
    }
    return forge.changes.review(
      change.revision,
      { kind: "session", sessionId },
      input.verdict,
      input.body,
    );
  });
}
