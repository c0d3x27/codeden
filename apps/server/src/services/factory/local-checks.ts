import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import {
  CHECK_OUTPUT_LIMIT,
  type CheckResult,
  checksOf,
  checkTimeoutMs,
  type LocalChange,
  type LocalChangeRef,
  type LocalChangeRevision,
  type LocalCheckRecoveryRequest,
  LocalCheckRun,
  ProjectConfigFile,
  redactAndCount,
} from "@codeden/contracts";
import { and, asc, eq, sql } from "drizzle-orm";
import type { Db } from "../../db/client";
import { events } from "../../db/schema";
import type { EventStore } from "../../events/store";
import { conflict } from "../errors";
import type { Exec } from "../exec";
import { sameRealPath } from "../projects/detect";
import { isRemoteRunner, type RunnerPort } from "../runner-port";
import { localProject } from "./local-access";
import { type LocalChanges, sameRevision } from "./local-changes";
import { createCheckWorktree } from "./local-check-worktree";
import { withLocalOperation } from "./local-operation";
import { captureLocalRevision, localGit } from "./local-revision";

/**
 * Execute the trusted base's check commands against the exact published commit.
 * Only the owner or the factory controller may invoke this service, never an agent tool.
 * The runner executes trusted project code, not an OS-level network sandbox.
 */
export class LocalChecks {
  private readonly active = new Map<string, { id: string; cancelled: boolean }>();

  constructor(
    private readonly db: Db,
    private readonly store: EventStore,
    private readonly changes: LocalChanges,
    private readonly exec: Exec,
    private readonly runner: RunnerPort,
    private readonly now: () => Date = () => new Date(),
  ) {}

  latest(ref: LocalChangeRef): LocalCheckRun | null {
    const change = this.changes.get(ref);
    const rows = this.db
      .select({ payload: events.payload })
      .from(events)
      .where(
        and(
          eq(events.type, "local.checks.updated"),
          sql`json_extract(${events.payload}, '$.run.revision.ref.projectId') = ${ref.projectId}`,
          sql`json_extract(${events.payload}, '$.run.revision.ref.number') = ${ref.number}`,
        ),
      )
      .orderBy(asc(events.seq))
      .all();
    const latest = rows.at(-1);
    if (!latest) return null;
    const run = LocalCheckRun.parse((latest.payload as { run: unknown }).run);
    return sameRevision(run.revision, change.revision) ? run : null;
  }

  /** Latest record for each run, including runs from previous server processes. */
  history(projectId: string): LocalCheckRun[] {
    const rows = this.db
      .select({ payload: events.payload })
      .from(events)
      .where(
        and(
          eq(events.type, "local.checks.updated"),
          sql`json_extract(${events.payload}, '$.run.revision.ref.projectId') = ${projectId}`,
        ),
      )
      .orderBy(asc(events.seq))
      .all();
    const latest = new Map<string, LocalCheckRun>();
    for (const row of rows) {
      const run = LocalCheckRun.parse((row.payload as { run: unknown }).run);
      latest.set(run.id, run);
    }
    return [...latest.values()];
  }

  hasUnfinished(projectId: string): boolean {
    return this.history(projectId).some(
      (run) => run.state === "running" || run.worktreePath !== null,
    );
  }

  recoverable(projectId: string): LocalCheckRun[] {
    return this.history(projectId).filter((run) => {
      if (run.state === "running" || run.worktreePath !== null) return true;
      const latest = this.latest(run.revision.ref);
      return (
        latest?.id === run.id &&
        (run.state === "unavailable" ||
          (run.state === "failed" &&
            run.results.some((r) => r.status === "cancelled" || r.status === "timed_out")))
      );
    });
  }

  /** Only request cancellation; a runner acknowledgement is not proof of process exit. */
  async cancelActive(projectId: string): Promise<void> {
    const active = this.active.get(projectId);
    if (!active) return;
    active.cancelled = true;
    try {
      await this.runner.request({ name: "check.cancel", sessionId: active.id }, 15_000);
    } catch {
      // The run's transport error path retains its worktree and durable fence.
    }
  }

  /** No deletion here: the owner must verify termination and remove the old checkout first. */
  async recover(projectId: string, request: LocalCheckRecoveryRequest): Promise<LocalCheckRun> {
    return withLocalOperation(this.db, projectId, async () => {
      const project = localProject(this.db, projectId, true);
      const run = this.recoverable(projectId).find((candidate) => candidate.id === request.runId);
      if (
        !project.killSwitch ||
        !request.confirmed ||
        !run ||
        run.worktreePath !== request.expectedWorktreePath ||
        this.active.has(projectId)
      ) {
        throw conflict(
          "Stop the factory and confirm the exact interrupted check",
          "local_admission",
        );
      }
      const root = await localGit(this.exec, project.path, ["rev-parse", "--show-toplevel"]);
      const worktrees = await localGit(this.exec, project.path, [
        "worktree",
        "list",
        "--porcelain",
        "-z",
      ]);
      if (
        root.code !== 0 ||
        !sameRealPath(root.stdout.trim(), project.path) ||
        worktrees.code !== 0 ||
        !worktrees.stdout.endsWith("\0") ||
        worktrees.stdout.length >= 1024 * 1024
      ) {
        throw conflict("Could not verify local worktree registry", "check_cleanup_failed");
      }
      const path = run.worktreePath;
      if (
        path &&
        (existsSync(path) ||
          worktrees.stdout
            .split("\0")
            .some((line) => line.startsWith("worktree ") && sameRealPath(line.slice(9), path)))
      ) {
        throw conflict(
          "Remove the old check worktree after confirming termination",
          "check_cleanup_failed",
        );
      }
      if (
        JSON.stringify(localProject(this.db, projectId, true)) !== JSON.stringify(project) ||
        JSON.stringify(this.recoverable(projectId).find((candidate) => candidate.id === run.id)) !==
          JSON.stringify(run)
      ) {
        throw conflict("Check recovery changed during inspection", "stale_change");
      }
      const recovered: LocalCheckRun = {
        ...run,
        state: "recovered",
        worktreePath: null,
        finishedAt: this.now().toISOString(),
        detail: "Owner confirmed old check termination and absence of retained checkout",
      };
      this.save(recovered);
      return recovered;
    });
  }

  async run(
    ref: LocalChangeRef,
    expected?: LocalChangeRevision,
    allowed: () => boolean = () => true,
  ): Promise<LocalCheckRun> {
    return withLocalOperation(this.db, ref.projectId, async () => {
      if (this.hasUnfinished(ref.projectId)) {
        throw conflict("A local check suite is already running", "local_checks_running");
      }
      const project = localProject(this.db, ref.projectId, true);
      const change = this.changes.get(ref);
      if (expected && !sameRevision(expected, change.revision)) {
        throw conflict("The requested check revision is stale", "stale_change");
      }
      if (project.killSwitch || !allowed()) {
        throw conflict("Factory is stopped", "factory_stopped");
      }
      return this.execute(change, allowed);
    });
  }

  private async execute(change: LocalChange, allowed: () => boolean): Promise<LocalCheckRun> {
    const { ref } = change.revision;
    const project = localProject(this.db, ref.projectId, true);
    const run: LocalCheckRun = {
      id: randomUUID(),
      revision: change.revision,
      state: "running",
      results: [],
      worktreePath: null,
      startedAt: this.now().toISOString(),
      finishedAt: null,
      detail: null,
    };
    const active = { id: run.id, cancelled: false };
    this.active.set(ref.projectId, active);
    this.save(run);
    const assertRunning = () => {
      if (active.cancelled || !allowed() || localProject(this.db, ref.projectId, true).killSwitch) {
        throw conflict("Local checks were stopped", "factory_stopped");
      }
    };
    let worktree: Awaited<ReturnType<typeof createCheckWorktree>> | undefined;
    let cleanupSafe = true;
    try {
      if (!this.runner.isConnected() || isRemoteRunner(this.runner)) {
        throw conflict("A connected home runner is required", "local_runner_unavailable");
      }
      await this.assertCurrent(change);
      assertRunning();
      const config = await localGit(this.exec, project.path, [
        "show",
        `${change.revision.baseSha}:.codeden/project.json`,
      ]);
      if (config.code !== 0 || config.stdout.length >= 1024 * 1024) {
        throw conflict("Commit the project's check configuration to the base branch", "no_checks");
      }
      const parsed = ProjectConfigFile.safeParse(JSON.parse(config.stdout));
      const commands = checksOf(parsed.success ? parsed.data : null);
      if (commands.length === 0) {
        throw conflict("No valid checks configured on the base commit", "no_checks");
      }
      assertRunning();
      worktree = await createCheckWorktree(this.exec, project, change.revision, (path) => {
        run.worktreePath = path;
        this.save(run);
      });
      for (const check of commands) {
        await this.assertCurrent(change);
        await worktree.assertClean();
        assertRunning();
        const timeoutMs = checkTimeoutMs(check);
        // If the request fails, a disconnected runner may still be using the checkout.
        // Do not remove that worktree until cancellation is confirmed.
        cleanupSafe = false;
        const result = await this.runner.request(
          {
            name: "check.run",
            sessionId: run.id,
            cwd: worktree.path,
            command: check.command,
            timeoutMs,
            ciEnv: project.agentCiEnv,
          },
          timeoutMs + 30_000,
        );
        cleanupSafe = true;
        const status: CheckResult["status"] = result.cancelled
          ? "cancelled"
          : result.timedOut
            ? "timed_out"
            : result.exitCode === 0
              ? "passed"
              : "failed";
        run.results.push({
          command: redactAndCount(check.command).text,
          status,
          exitCode: result.exitCode,
          durationMs: result.durationMs,
          output: redactAndCount(result.output).text.slice(-CHECK_OUTPUT_LIMIT),
          truncated: result.truncated,
        });
        await worktree.assertClean();
        this.save(run);
        if (status !== "passed") break;
      }
      await this.assertCurrent(change);
      assertRunning();
      run.state =
        run.results.length === commands.length && run.results.every((r) => r.status === "passed")
          ? "passed"
          : "failed";
    } catch (error) {
      run.state = "unavailable";
      run.detail = redactAndCount(
        error instanceof Error ? error.message : "Local checks could not finish",
      ).text;
    } finally {
      if (!cleanupSafe) {
        try {
          await this.runner.request({ name: "check.cancel", sessionId: run.id }, 15_000);
          // Cancellation acknowledges the request, not process-tree termination.
          run.detail = "Check transport was interrupted; worktree retained for recovery";
        } catch {
          run.detail = "Check cancellation could not be confirmed; worktree retained";
        }
      }
      if (worktree && cleanupSafe) {
        try {
          await worktree.remove();
          run.worktreePath = null;
        } catch {
          run.state = "unavailable";
          run.detail = "Check worktree cleanup failed; inspect retained worktree";
        }
      }
      run.finishedAt = this.now().toISOString();
      this.active.delete(ref.projectId);
      this.save(run);
    }
    return run;
  }

  private async assertCurrent(change: LocalChange): Promise<void> {
    const { ref } = change.revision;
    const project = localProject(this.db, ref.projectId, true);
    const captured = await captureLocalRevision(this.exec, project, change.headBranch);
    const current = this.changes.get(ref);
    const latestProject = localProject(this.db, ref.projectId, true);
    if (
      latestProject.killSwitch ||
      latestProject.path !== project.path ||
      latestProject.defaultBranch !== captured.baseBranch ||
      !sameRevision(current.revision, change.revision) ||
      captured.baseBranch !== change.baseBranch ||
      captured.baseSha !== change.revision.baseSha ||
      captured.headSha !== change.revision.headSha
    ) {
      throw conflict("The published revision is stale or the factory stopped", "stale_change");
    }
  }

  private save(run: LocalCheckRun): void {
    this.store.append([
      { type: "local.checks.updated", sessionId: null, payload: { run: LocalCheckRun.parse(run) } },
    ]);
  }
}
