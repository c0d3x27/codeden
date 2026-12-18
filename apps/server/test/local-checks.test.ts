import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunnerCommandOf } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Database, openDatabase } from "../src/db/client";
import { EventStore } from "../src/events/store";
import { runTool } from "../src/services/exec";
import { LocalChanges } from "../src/services/factory/local-changes";
import { LocalChecks } from "../src/services/factory/local-checks";
import { LocalIssues } from "../src/services/factory/local-issues";
import { localMergeEvidence } from "../src/services/factory/local-merge-evidence";
import { LocalMerges } from "../src/services/factory/local-merges";
import { withLocalOperation } from "../src/services/factory/local-operation";
import { ProjectService } from "../src/services/projects/project-service";
import type { RunnerPort } from "../src/services/runner-port";
import { sampleSession } from "./helpers";
import { removeTree } from "./support/remove-tree";

let dir: string;
let folder: string;
let database: Database;
let store: EventStore;
let issues: LocalIssues;
let changes: LocalChanges;
let checks: LocalChecks;
let merges: LocalMerges;
let projectId: string;
let requests: RunnerCommandOf<"check.run">[];

const owner = { kind: "owner" } as const;
const builder = { kind: "session", sessionId: "builder" } as const;
const draft = { issueNumber: 1, title: "Work", body: "", headBranch: "feature" };
const git = (...args: string[]) =>
  execFileSync("git", ["-C", folder, ...args], { stdio: "pipe" })
    .toString()
    .trim();

// The transport is a test adapter, but the fixture's checks really execute a Node process
// in the detached Git worktree. No provider, GitHub service or network is involved.
const runner = {
  isConnected: () => true,
  async request(command: RunnerCommandOf<"check.run">) {
    requests.push(command);
    if (command.command !== "node check.cjs") throw new Error("Unexpected check command");
    const start = Date.now();
    const result = await runTool(process.execPath, ["check.cjs"], {
      cwd: command.cwd,
      timeoutMs: command.timeoutMs,
    });
    return {
      exitCode: result.code,
      timedOut: result.timedOut,
      cancelled: false,
      durationMs: Date.now() - start,
      output: result.stdout + result.stderr,
      truncated: false,
    };
  },
} as unknown as RunnerPort;

function open(): void {
  database = openDatabase(join(dir, "codeden.db"));
  store = new EventStore(database.db);
  issues = new LocalIssues(database.db, store);
  changes = new LocalChanges(database.db, store, issues, runTool);
  checks = new LocalChecks(database.db, store, changes, runTool, runner);
  merges = new LocalMerges(database.db, store, changes, checks, issues, runTool);
}

function commit(message: string): void {
  git("add", ".");
  git("-c", "core.hooksPath=.git/no-hooks", "commit", "--no-gpg-sign", "-m", message);
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "codeden-local-checks-"));
  folder = join(dir, "repo");
  mkdirSync(folder);
  requests = [];
  open();
  const projects = new ProjectService({
    db: database.db,
    store,
    exec: runTool,
    projectsDir: join(dir, "clones"),
  });
  const result = await projects.create({ source: { type: "init", path: folder } });
  projectId = result.project.id;
  mkdirSync(join(folder, ".codeden"));
  writeFileSync(
    join(folder, ".codeden", "project.json"),
    JSON.stringify({ checks: ["node check.cjs"] }),
  );
  writeFileSync(join(folder, "check.cjs"), 'console.log("real check passed");');
  writeFileSync(join(folder, ".codeden", "VISION.md"), "# Vision\n\n## Goals\n- Build locally\n");
  commit("Configure checks");
  git("switch", "-c", "feature");
  writeFileSync(join(folder, "feature.txt"), "new work");
  commit("Build feature");
  const session = {
    ...sampleSession,
    status: "idle" as const,
    id: builder.sessionId,
    projectId,
    scope: { projectId },
    branch: "feature",
    worktreePath: folder,
  };
  store.append([{ type: "session.created", sessionId: session.id, payload: { session } }]);
  issues.create(projectId, { title: "Work", body: "", labels: [] }, owner);
});

afterEach(async () => {
  database.close();
  await removeTree(dir);
});

describe("local checks and merge evidence", () => {
  it("runs real checks at the reviewed commit and preserves evidence across restart", async () => {
    const change = await changes.publish(projectId, draft, builder);
    const ref = change.revision.ref;
    expect((await localMergeEvidence(database.db, runTool, changes, checks, ref)).ready).toBe(
      false,
    );
    changes.review(change.revision, owner, "approve", "Reviewed");
    const result = await checks.run(ref);
    expect(result.state).toBe("passed");
    expect(result.results[0]).toMatchObject({
      status: "passed",
      exitCode: 0,
      output: expect.stringContaining("real check passed"),
    });
    expect(result.worktreePath).toBeNull();
    expect(requests).toHaveLength(1);
    expect(requests[0]?.cwd).not.toBe(folder);
    expect(existsSync(requests[0]?.cwd ?? "")).toBe(false);
    expect(git("rev-parse", "HEAD")).toBe(change.revision.headSha);
    database.close();
    open();
    expect(checks.latest(ref)).toEqual(result);
    expect(await localMergeEvidence(database.db, runTool, changes, checks, ref)).toEqual({
      ready: true,
      blockers: [],
    });
  });

  it("uses the base check configuration and blocks a genuine failing check", async () => {
    writeFileSync(join(folder, "check.cjs"), 'console.error("failed"); process.exit(1);');
    writeFileSync(join(folder, ".codeden", "project.json"), JSON.stringify({ checks: [] }));
    commit("Change test and candidate configuration");
    const change = await changes.publish(projectId, draft, builder);
    changes.review(change.revision, owner, "approve", "Reviewed");
    const result = await checks.run(change.revision.ref);
    expect(result.state).toBe("failed");
    expect(result.results[0]).toMatchObject({ status: "failed", exitCode: 1 });
    expect(requests[0]?.command).toBe("node check.cjs");
    expect(
      (await localMergeEvidence(database.db, runTool, changes, checks, change.revision.ref)).ready,
    ).toBe(false);
  });

  it("never records passing evidence for a check cancelled while executing", async () => {
    const change = await changes.publish(projectId, draft, builder);
    let entered!: () => void;
    let release!: () => void;
    const running = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const resume = new Promise<void>((resolve) => {
      release = resolve;
    });
    const cancelled: string[] = [];
    const controlledRunner = {
      isConnected: () => true,
      async request(command: RunnerCommandOf<"check.run"> | RunnerCommandOf<"check.cancel">) {
        if (command.name === "check.cancel") {
          cancelled.push(command.sessionId);
          return {};
        }
        entered();
        await resume;
        return {
          exitCode: 0,
          timedOut: false,
          cancelled: false,
          durationMs: 1,
          output: "would otherwise pass",
          truncated: false,
        };
      },
    } as unknown as RunnerPort;
    const controller = new LocalChecks(database.db, store, changes, runTool, controlledRunner);
    const execution = controller.run(change.revision.ref);
    await running;
    await controller.cancelActive(projectId);
    release();
    const result = await execution;
    expect(cancelled).toEqual([result.id]);
    expect(result.state).toBe("unavailable");
    expect(controller.hasUnfinished(projectId)).toBe(false);
    expect(controller.recoverable(projectId)).toEqual([result]);
  });

  it("does not execute checks against a stale published branch", async () => {
    const change = await changes.publish(projectId, draft, builder);
    writeFileSync(join(folder, "feature.txt"), "changed");
    commit("New revision");
    expect((await checks.run(change.revision.ref)).state).toBe("unavailable");
    expect(requests).toHaveLength(0);
  });

  it("refuses new runs while an earlier check has not been recovered", async () => {
    const change = await changes.publish(projectId, draft, builder);
    store.append([
      {
        type: "local.checks.updated",
        sessionId: null,
        payload: {
          run: {
            id: "interrupted",
            revision: change.revision,
            state: "running",
            results: [],
            worktreePath: null,
            startedAt: new Date().toISOString(),
            finishedAt: null,
            detail: null,
          },
        },
      },
    ]);
    database.close();
    open();
    await expect(checks.run(change.revision.ref)).rejects.toThrow();
    expect(requests).toHaveLength(0);
    const request = { runId: "interrupted", expectedWorktreePath: null, confirmed: true } as const;
    await expect(checks.recover(projectId, request)).rejects.toThrow();
    const projects = new ProjectService({
      db: database.db,
      store,
      exec: runTool,
      projectsDir: join(dir, "clones"),
    });
    const project = projects.get(projectId);
    store.append([
      {
        type: "project.updated",
        sessionId: null,
        payload: { project: { ...project, killSwitch: true } },
      },
    ]);
    const recovered = await checks.recover(projectId, request);
    expect(recovered.state).toBe("recovered");
    expect(checks.hasUnfinished(projectId)).toBe(false);
    expect(
      (await localMergeEvidence(database.db, runTool, changes, checks, change.revision.ref)).ready,
    ).toBe(false);
    await expect(checks.recover(projectId, request)).rejects.toThrow();
    store.append([{ type: "project.updated", sessionId: null, payload: { project } }]);
    expect((await checks.run(change.revision.ref)).state).toBe("passed");
    expect(requests).toHaveLength(1);
  });
});

async function reviewedChange() {
  const change = await changes.publish(projectId, draft, builder);
  changes.review(change.revision, owner, "approve", "Reviewed");
  expect((await checks.run(change.revision.ref)).state).toBe("passed");
  git("switch", "main");
  return change;
}

describe("strict local merge", () => {
  it("integrates exactly the checked revision into the clean base and records it", async () => {
    const change = await reviewedChange();
    const result = await merges.merge(change.revision.ref, "manual");
    expect(result.state).toBe("merged");
    expect(git("rev-parse", "main")).toBe(change.revision.headSha);
    expect(readFileSync(join(folder, "feature.txt"), "utf8")).toBe("new work");
    expect(git("status", "--porcelain")).toBe("");
    expect(git("remote")).toBe("");
    database.close();
    open();
    expect(merges.history(projectId)).toEqual([result]);
    await expect(merges.merge(change.revision.ref, "manual")).rejects.toThrow();
  });

  it("refuses a dirty checkout or disabled automatic merging", async () => {
    const change = await reviewedChange();
    await expect(merges.merge(change.revision.ref, "automatic")).rejects.toThrow();
    writeFileSync(join(folder, "uncommitted.txt"), "owner data");
    await expect(merges.merge(change.revision.ref, "manual")).rejects.toThrow();
    expect(git("rev-parse", "main")).toBe(change.revision.baseSha);
    expect(readFileSync(join(folder, "uncommitted.txt"), "utf8")).toBe("owner data");
    expect(merges.history(projectId)).toEqual([]);
  });

  it("refuses protected changes even with approval and passing checks", async () => {
    writeFileSync(join(folder, ".codeden", "VISION.md"), "# Changed vision");
    commit("Change protected vision");
    const change = await reviewedChange();
    await expect(merges.merge(change.revision.ref, "manual")).rejects.toThrow();
    expect(git("rev-parse", "main")).toBe(change.revision.baseSha);
    expect(merges.history(projectId)).toEqual([]);
  });

  it("refuses a base that moved after review and checks", async () => {
    const change = await reviewedChange();
    writeFileSync(join(folder, "owner.txt"), "new base");
    commit("Owner changes");
    const head = git("rev-parse", "main");
    await expect(merges.merge(change.revision.ref, "manual")).rejects.toThrow();
    expect(git("rev-parse", "main")).toBe(head);
    expect(merges.history(projectId)).toEqual([]);
  });

  it("keeps an interrupted merge fenced across a server restart", async () => {
    const change = await reviewedChange();
    store.append([
      {
        type: "local.merge.updated",
        sessionId: null,
        payload: {
          attempt: {
            id: "interrupted-merge",
            revision: change.revision,
            baseBranch: "main",
            mode: "manual",
            state: "prepared",
            startedAt: new Date().toISOString(),
            finishedAt: null,
            detail: null,
          },
        },
      },
    ]);
    database.close();
    open();
    await expect(merges.merge(change.revision.ref, "manual")).rejects.toThrow();
    expect(git("rev-parse", "main")).toBe(change.revision.baseSha);
    expect(merges.history(projectId)[0]?.state).toBe("prepared");
    const recovered = await merges.reconcile(
      projectId,
      "interrupted-merge",
      change.revision.baseSha,
    );
    expect(recovered.state).toBe("aborted");
    expect((await merges.merge(change.revision.ref, "manual")).state).toBe("merged");
  });
});

describe("local operation exclusion", () => {
  it("blocks check and merge operations for a busy project without blocking other projects", async () => {
    const change = await changes.publish(projectId, draft, builder);
    await withLocalOperation(database.db, projectId, async () => {
      await expect(checks.run(change.revision.ref)).rejects.toThrow();
      await expect(merges.merge(change.revision.ref, "manual")).rejects.toThrow();
      expect(await withLocalOperation(database.db, "other-project", async () => true)).toBe(true);
    });
    expect((await checks.run(change.revision.ref)).state).toBe("passed");
  });
});
