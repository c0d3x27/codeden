import { randomUUID } from "node:crypto";
import { mkdtempSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ACTIVE_SESSION_STATUSES,
  type LocalChange,
  type LocalChangeRef,
  type LocalChangeRevision,
  LocalMergeAttempt,
  type Project,
  parseVision,
} from "@codeden/contracts";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "../../db/client";
import { events, sessions } from "../../db/schema";
import type { EventStore } from "../../events/store";
import { conflict } from "../errors";
import type { Exec } from "../exec";
import { localProject } from "./local-access";
import { type LocalChanges, sameRevision } from "./local-changes";
import type { LocalChecks } from "./local-checks";
import type { LocalIssues } from "./local-issues";
import { localMergeEvidence } from "./local-merge-evidence";
import { inspectInterruptedMerge } from "./local-merge-recovery";
import { withLocalOperation } from "./local-operation";
import { localGit } from "./local-revision";
import { localDay, mayMerge, protectedHits, withVisionFile } from "./policy";
import { visionPathOf } from "./vision";

/**
 * Internal strict fast-forward primitive. No HTTP or agent tool exposes it yet.
 * The factory controller must hold exclusive checkout access and apply its full
 * budget, review, test adequacy and evidence policy before calling this service.
 */
export class LocalMerges {
  constructor(
    private readonly db: Db,
    private readonly store: EventStore,
    private readonly changes: LocalChanges,
    private readonly checks: LocalChecks,
    private readonly issues: LocalIssues,
    private readonly exec: Exec,
    private readonly now: () => Date = () => new Date(),
  ) {}

  history(projectId: string): LocalMergeAttempt[] {
    localProject(this.db, projectId, false);
    const rows = this.db
      .select({ payload: events.payload })
      .from(events)
      .where(
        and(
          eq(events.type, "local.merge.updated"),
          sql`json_extract(${events.payload}, '$.attempt.revision.ref.projectId') = ${projectId}`,
        ),
      )
      .orderBy(asc(events.seq))
      .all();
    const latest = new Map<string, LocalMergeAttempt>();
    for (const row of rows) {
      const attempt = LocalMergeAttempt.parse((row.payload as { attempt: unknown }).attempt);
      latest.set(attempt.id, attempt);
    }
    return [...latest.values()];
  }

  async merge(
    ref: LocalChangeRef,
    mode: LocalMergeAttempt["mode"],
    authorization?: { revision: LocalChangeRevision; assertCurrent: () => void },
  ): Promise<LocalMergeAttempt> {
    return withLocalOperation(this.db, ref.projectId, () => this.execute(ref, mode, authorization));
  }

  /**
   * Owner-confirmed reconciliation only. The caller must first ensure the old
   * Git process and all other writers have stopped. Never runs a second merge
   * or changes the Git checkout to manufacture a recoverable state.
   */
  async reconcile(
    projectId: string,
    attemptId: string,
    expectedHead: string,
  ): Promise<LocalMergeAttempt> {
    return withLocalOperation(this.db, projectId, async () => {
      const project = localProject(this.db, projectId, true);
      const attempt = this.history(projectId).find((a) => a.id === attemptId);
      if (!attempt || (attempt.state !== "prepared" && attempt.state !== "uncertain")) {
        throw conflict("No unresolved merge with that ID", "local_merge_not_pending");
      }
      this.assertNoActiveSessions(projectId);
      if (this.checks.hasUnfinished(projectId)) {
        throw conflict("Resolve unfinished checks before recovery", "local_checks_running");
      }
      const state = await inspectInterruptedMerge(this.exec, project, attempt, expectedHead);
      const current = localProject(this.db, projectId, true);
      this.assertNoActiveSessions(projectId);
      if (
        JSON.stringify(current) !== JSON.stringify(project) ||
        this.checks.hasUnfinished(projectId)
      ) {
        throw conflict("Project changed during recovery", "local_merge_uncertain");
      }
      const resolved: LocalMergeAttempt = {
        ...attempt,
        state,
        detail: "Owner-confirmed reconciliation of a clean checkout",
        finishedAt: this.now().toISOString(),
      };
      this.save(resolved);
      return resolved;
    });
  }

  private async execute(
    ref: LocalChangeRef,
    mode: LocalMergeAttempt["mode"],
    authorization?: { revision: LocalChangeRevision; assertCurrent: () => void },
  ) {
    const change = this.changes.get(ref);
    if (authorization && !sameRevision(authorization.revision, change.revision)) {
      throw conflict("The authorized merge revision is stale", "stale_change");
    }
    authorization?.assertCurrent();
    const project = localProject(this.db, ref.projectId, true);
    this.assertAllowed(project, change, mode);
    const evidence = await localMergeEvidence(this.db, this.exec, this.changes, this.checks, ref);
    if (!evidence.ready) {
      throw conflict(evidence.blockers.join("; "), "local_merge_checks");
    }
    await this.assertCheckout(project, change);
    await this.assertProtected(project, change);
    const current = localProject(this.db, ref.projectId, true);
    if (JSON.stringify(current) !== JSON.stringify(project)) {
      throw conflict("Project settings changed; retry preflight", "stale_change");
    }
    this.assertAllowed(current, change, mode);
    const finalEvidence = await localMergeEvidence(
      this.db,
      this.exec,
      this.changes,
      this.checks,
      ref,
    );
    if (!finalEvidence.ready) {
      throw conflict(finalEvidence.blockers.join("; "), "local_merge_checks");
    }
    await this.assertCheckout(current, change);
    // Re-read synchronously after the last Git await, before recording the intent.
    const latestProject = localProject(this.db, ref.projectId, true);
    if (JSON.stringify(latestProject) !== JSON.stringify(project)) {
      throw conflict("Project settings changed; retry preflight", "stale_change");
    }
    this.assertAllowed(latestProject, change, mode);
    const reviews = this.changes.currentReviews(ref);
    if (
      !sameRevision(this.changes.get(ref).revision, change.revision) ||
      this.changes.pendingRevision(ref) ||
      !reviews.some((r) => r.verdict === "approve") ||
      reviews.some((r) => r.verdict === "request_changes") ||
      this.checks.latest(ref)?.state !== "passed" ||
      this.checks.hasUnfinished(ref.projectId)
    ) {
      throw conflict("Review or check evidence changed", "local_merge_checks");
    }
    authorization?.assertCurrent();
    const hooks = mkdtempSync(join(tmpdir(), "codeden-merge-hooks-"));
    const attempt: LocalMergeAttempt = {
      id: randomUUID(),
      revision: change.revision,
      baseBranch: change.baseBranch,
      mode,
      state: "prepared",
      startedAt: this.now().toISOString(),
      finishedAt: null,
      detail: null,
    };
    try {
      this.save(attempt);
      const result = await localGit(this.exec, project.path, [
        "-c",
        `core.hooksPath=${hooks}`,
        "merge",
        "--ff-only",
        "--no-autostash",
        "--no-overwrite-ignore",
        change.revision.headSha,
      ]);
      if (result.code !== 0) {
        throw conflict("Git merge outcome requires inspection", "local_merge_uncertain");
      }
      await inspectInterruptedMerge(this.exec, project, attempt, change.revision.headSha);
      attempt.state = "merged";
    } catch {
      // Never reset the checkout or claim success when Git's outcome is unknown.
      attempt.state = "uncertain";
      attempt.detail = "Inspect the base branch and checkout before allowing another merge";
    } finally {
      try {
        rmdirSync(hooks);
      } catch {
        // An empty temporary hooks directory is not project data.
      }
    }
    attempt.finishedAt = this.now().toISOString();
    this.save(attempt);
    return attempt;
  }

  private assertAllowed(project: Project, change: LocalChange, mode: LocalMergeAttempt["mode"]) {
    if (project.killSwitch) throw conflict("Factory is stopped", "factory_stopped");
    const history = this.history(project.id);
    if (history.some((a) => a.state === "prepared" || a.state === "uncertain")) {
      throw conflict("An earlier merge needs recovery", "local_merge_uncertain");
    }
    if (
      history.some(
        (a) => a.state === "merged" && a.revision.ref.number === change.revision.ref.number,
      )
    ) {
      throw conflict("This local change was already merged", "local_change_merged");
    }
    if (mode === "automatic") {
      const today = localDay(this.now());
      const count = history.filter(
        (a) =>
          a.state === "merged" &&
          a.mode === "automatic" &&
          localDay(new Date(a.startedAt)) === today,
      ).length;
      if (!project.factoryLimits.autoMerge || !mayMerge(count, project.factoryLimits)) {
        throw conflict("Automatic merges are disabled or capped today", "local_merge_limit");
      }
    }
    const issue = this.issues.get({
      backend: "local",
      projectId: project.id,
      number: change.issueNumber,
    });
    if (issue.state !== "open") throw conflict("The issue is closed", "local_issue_closed");
    this.assertNoActiveSessions(project.id);
  }

  private assertNoActiveSessions(projectId: string): void {
    const active = this.db
      .select({ id: sessions.id })
      .from(sessions)
      .where(
        and(
          eq(sessions.projectId, projectId),
          inArray(sessions.status, [...ACTIVE_SESSION_STATUSES]),
        ),
      )
      .get();
    if (active) throw conflict("Stop active project sessions before merging", "project_busy");
  }

  private async assertCheckout(project: Project, change: LocalChange): Promise<void> {
    const [branch, head, status] = await Promise.all([
      localGit(this.exec, project.path, ["symbolic-ref", "--short", "HEAD"]),
      localGit(this.exec, project.path, ["rev-parse", "HEAD"]),
      localGit(this.exec, project.path, [
        "status",
        "--porcelain=v1",
        "-z",
        "--untracked-files=all",
        "--ignore-submodules=none",
      ]),
    ]);
    if (
      branch.code !== 0 ||
      branch.stdout.trim() !== change.baseBranch ||
      head.code !== 0 ||
      head.stdout.trim() !== change.revision.baseSha ||
      status.code !== 0 ||
      status.stdout.length !== 0
    ) {
      throw conflict("Check out the unchanged, clean base branch before merging", "base_not_clean");
    }
  }

  private async assertProtected(project: Project, change: LocalChange): Promise<void> {
    const diff = await localGit(this.exec, project.path, [
      "diff",
      "--no-ext-diff",
      "--no-renames",
      "--name-only",
      "-z",
      change.revision.baseSha,
      change.revision.headSha,
      "--",
    ]);
    if (diff.code !== 0 || !diff.stdout.endsWith("\0") || diff.stdout.length >= 1024 * 1024) {
      throw conflict("Could not verify every changed path", "local_merge_paths");
    }
    const visionPath = visionPathOf(project).replaceAll("\\", "/");
    const tree = await localGit(this.exec, project.path, [
      "--literal-pathspecs",
      "ls-tree",
      "-z",
      change.revision.baseSha,
      "--",
      visionPath,
    ]);
    // Never derive policy from an ignored file, a symlink, or an uncommitted vision.
    if (
      tree.code !== 0 ||
      !/^100(?:644|755) blob [0-9a-f]{40,64}\t/.test(tree.stdout) ||
      tree.stdout.split("\t").slice(1).join("\t") !== `${visionPath}\0`
    ) {
      throw conflict("Commit the project vision to the base branch first", "vision_required");
    }
    const vision = await localGit(this.exec, project.path, [
      "show",
      `${change.revision.baseSha}:${visionPath}`,
    ]);
    if (vision.code !== 0 || vision.stdout.length >= 1024 * 1024) {
      throw conflict("Cannot read the committed vision", "vision_required");
    }
    const issue = this.issues.get({
      backend: "local",
      projectId: project.id,
      number: change.issueNumber,
    });
    const hits = protectedHits({
      files: diff.stdout.split("\0").filter(Boolean),
      text: [change.title, change.body, issue.title, issue.body].join("\n"),
      limits: project.factoryLimits,
      areas: withVisionFile(parseVision(vision.stdout).protectedAreas, visionPath),
    });
    if (hits.paths.length || hits.topics.length) {
      throw conflict(
        "Change touches protected paths or topics; human action required",
        "protected_paths",
      );
    }
  }

  private save(attempt: LocalMergeAttempt): void {
    this.store.append([
      {
        type: "local.merge.updated",
        sessionId: null,
        payload: { attempt: LocalMergeAttempt.parse(attempt) },
      },
    ]);
  }
}
