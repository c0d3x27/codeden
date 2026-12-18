import {
  isFactoryMode,
  type LocalChangeRevision,
  type LocalMergeAttempt,
} from "@codeden/contracts";
import type { Db } from "../../db/client";
import { conflict } from "../errors";
import { budgetSpend, type FactoryContext } from "./context";
import { localProject } from "./local-access";
import { sameRevision } from "./local-changes";
import { localDrainAllows } from "./local-drain";
import type { LocalForge } from "./local-forge";
import { inspectInterruptedMerge } from "./local-merge-recovery";
import { localReviewKey } from "./local-review-request";
import { localGit } from "./local-revision";
import { localBuilderKey } from "./local-session-request";
import { budgetExceeded, hasBudget, localDay } from "./policy";
import { overSizeLimit } from "./size";
import { isFactorySession } from "./starter";

/**
 * Complete an exact revision under the session-admission fence. The caller must
 * still ensure exclusive external checkout access. No agent can call this via MCP.
 * Automatic mode is restricted to the explicitly enabled scheduler preview.
 * A durable merged record precedes issue closure; never replay a finished merge.
 */
export async function completeLocalChange(
  db: Db,
  ctx: FactoryContext,
  forge: LocalForge,
  revision: LocalChangeRevision,
  mode: LocalMergeAttempt["mode"] = "manual",
): Promise<{ attempt: LocalMergeAttempt; issueClosed: boolean }> {
  return ctx.sessions.withQuiescentProject(revision.ref.projectId, () =>
    completeQuiescent(db, ctx, forge, revision, mode),
  );
}

async function completeQuiescent(
  db: Db,
  ctx: FactoryContext,
  forge: LocalForge,
  revision: LocalChangeRevision,
  mode: LocalMergeAttempt["mode"],
): Promise<{ attempt: LocalMergeAttempt; issueClosed: boolean }> {
  const { ref } = revision;
  const project = localProject(db, ref.projectId, true);
  const change = forge.changes.get(ref);
  const issueRef = { ...ref, number: change.issueNumber };
  if (!sameRevision(change.revision, revision)) {
    throw conflict("The authorized revision is stale", "stale_change");
  }
  const assertCurrent = () => {
    const current = localProject(db, ref.projectId, true);
    const loop = ctx.store.loop(ref.projectId);
    if (
      JSON.stringify(current) !== JSON.stringify(project) ||
      !isFactoryMode(current.autonomyMode) ||
      current.execution.backend !== "local" ||
      current.killSwitch ||
      ctx.settings.get().factory.killSwitch ||
      loop?.state === "paused" ||
      !localDrainAllows(ctx, issueRef) ||
      !sameRevision(forge.changes.get(ref).revision, revision)
    ) {
      throw conflict("Local completion is stopped or stale", "local_admission");
    }
    const issue = forge.issues.get(issueRef);
    if (issue.title !== change.title || issue.body !== change.body) {
      throw conflict("Issue requirements changed after publication", "stale_change");
    }
  };
  assertCurrent();
  const remotes = await localGit(ctx.exec, project.path, ["remote"]);
  if (remotes.code !== 0 || remotes.stdout.trim()) {
    throw conflict("Local completion requires a repository without remotes", "local_admission");
  }
  assertCurrent();
  const prior = forge.merges
    .history(ref.projectId)
    .find((a) => a.state === "merged" && sameRevision(a.revision, revision));
  if (prior) {
    if (forge.issues.get(issueRef).state === "closed") {
      return { attempt: prior, issueClosed: true };
    }
    // A previous merge finished before issue closure. Never replay the merge.
    await inspectInterruptedMerge(ctx.exec, project, prior, revision.headSha);
    assertCurrent();
    forge.issues.update(issueRef, { state: "closed" }, { kind: "owner" });
    return { attempt: prior, issueClosed: true };
  }
  const tuning = ctx.store.loopOrNew(ref.projectId, ctx.now()).tuning;
  const authorize = () => {
    assertCurrent();
    if (mode === "automatic") {
      const loop = ctx.store.loop(ref.projectId);
      const issue = forge.issues.get(issueRef);
      if (
        !loop?.enabledAt ||
        JSON.stringify(loop.tuning) !== JSON.stringify(tuning) ||
        !project.factoryLimits.autoMerge ||
        (issue.author.kind !== "owner" &&
          !issue.ownerRequested &&
          !(project.autonomyMode === "dark_factory" && issue.discovery))
      ) {
        throw conflict("Automatic merge authorization changed", "local_admission");
      }
      if (
        tuning.specApproval ||
        tuning.auditCommand ||
        (tuning.spotCheckPercent ?? 0) > 0 ||
        Object.keys(project.factoryLimits.itemBudget).length > 0
      ) {
        throw conflict(
          "Configured policy requires owner review; local automatic support is incomplete",
          "local_merge_policy",
        );
      }
    }
    const builders = ctx.repo
      .list({ projectId: ref.projectId, workKey: localBuilderKey(issueRef) })
      .filter(isFactorySession);
    const reviewers = ctx.repo
      .list({ projectId: ref.projectId, workKey: localReviewKey(revision) })
      .filter(isFactorySession);
    const builder = builders[0];
    const reviewer = reviewers[0];
    if (
      builders.length !== 1 ||
      reviewers.length !== 1 ||
      !builder ||
      !reviewer ||
      change.author.kind !== "session" ||
      change.author.sessionId !== builder.id ||
      reviewer.id === builder.id ||
      reviewer.autonomy !== "read_only" ||
      [builder, reviewer].some(
        (s) => s.status !== "idle" || s.archivedAt || ctx.sessions.hasPendingMessage(s.id),
      ) ||
      !forge.changes
        .currentReviews(ref)
        .some(
          (r) =>
            r.reviewer.kind === "session" &&
            r.reviewer.sessionId === reviewer.id &&
            r.verdict === "approve",
        )
    ) {
      throw conflict("Settled independent factory review is required", "local_merge_checks");
    }
    if (
      !hasBudget(project.factoryLimits) ||
      budgetExceeded(
        budgetSpend(ctx, ref.projectId, localDay(ctx.now()), project.factoryLimits),
        project.factoryLimits,
      )
    ) {
      throw conflict("Daily factory budget is exhausted or unavailable", "local_admission");
    }
  };
  authorize();
  if (mode === "automatic") {
    const diff = await localGit(ctx.exec, project.path, [
      "diff",
      "--numstat",
      "-z",
      "--no-renames",
      "--no-ext-diff",
      "--no-textconv",
      revision.baseSha,
      revision.headSha,
      "--",
    ]);
    if (diff.code !== 0 || !diff.stdout.endsWith("\0") || diff.stdout.length >= 1024 * 1024) {
      throw conflict("Cannot verify the size of the change", "local_merge_size");
    }
    const size = { lines: 0, files: 0, uncounted: 0 };
    for (const row of diff.stdout.slice(0, -1).split("\0")) {
      const match = /^(\d+)\t(\d+)\t[\s\S]+$/.exec(row);
      if (!match) {
        throw conflict("Binary or unknown change size requires owner review", "local_merge_size");
      }
      size.lines += Number(match[1]) + Number(match[2]);
      size.files++;
    }
    if (!Number.isSafeInteger(size.lines) || overSizeLimit(size, tuning)) {
      throw conflict("Change exceeds automatic merge size limits", "local_merge_size");
    }
  }
  const attempt = await forge.merges.merge(ref, mode, { revision, assertCurrent: authorize });
  if (attempt.state !== "merged") return { attempt, issueClosed: false };
  // Do not close a concurrently edited issue; the merged record is still durable.
  const issue = forge.issues.get(issueRef);
  if (
    !sameRevision(forge.changes.get(ref).revision, revision) ||
    issue.title !== change.title ||
    issue.body !== change.body
  ) {
    return { attempt, issueClosed: false };
  }
  if (issue.state !== "closed") {
    forge.issues.update(issueRef, { state: "closed" }, { kind: "owner" });
  }
  return { attempt, issueClosed: true };
}
