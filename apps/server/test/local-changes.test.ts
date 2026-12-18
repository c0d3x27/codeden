import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Database, openDatabase } from "../src/db/client";
import { EventStore } from "../src/events/store";
import { runTool } from "../src/services/exec";
import { LocalChanges } from "../src/services/factory/local-changes";
import { LocalIssues } from "../src/services/factory/local-issues";
import { ProjectService } from "../src/services/projects/project-service";
import { sampleSession } from "./helpers";
import { removeTree } from "./support/remove-tree";

let dir: string;
let folder: string;
let database: Database;
let store: EventStore;
let issues: LocalIssues;
let changes: LocalChanges;
let projectId: string;

const owner = { kind: "owner" } as const;
const builder = { kind: "session", sessionId: "builder" } as const;
const reviewer = { kind: "session", sessionId: "reviewer" } as const;
const git = (...args: string[]) =>
  execFileSync("git", ["-C", folder, ...args], { stdio: "pipe" })
    .toString()
    .trim();

function open(): void {
  database = openDatabase(join(dir, "codeden.db"));
  store = new EventStore(database.db);
  issues = new LocalIssues(database.db, store);
  changes = new LocalChanges(database.db, store, issues, runTool);
}

function commit(message: string): void {
  writeFileSync(join(folder, "file.txt"), message);
  git("add", "file.txt");
  git("-c", "core.hooksPath=.git/no-hooks", "commit", "--no-gpg-sign", "-m", message);
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "codeden-local-changes-"));
  folder = join(dir, "repo");
  mkdirSync(folder);
  open();
  const projects = new ProjectService({
    db: database.db,
    store,
    exec: runTool,
    projectsDir: join(dir, "clones"),
  });
  const result = await projects.create({ source: { type: "init", path: folder } });
  projectId = result.project.id;
  git("switch", "-c", "feature");
  commit("first");
  const sessions = [
    { ...sampleSession, id: "builder", branch: "feature", worktreePath: folder },
    { ...sampleSession, id: "reviewer", branch: "review" },
  ];
  for (const source of sessions) {
    const session = { ...source, projectId, scope: { projectId } };
    store.append([{ type: "session.created", sessionId: session.id, payload: { session } }]);
  }
  issues.create(projectId, { title: "Work", body: "", labels: [] }, owner);
});

afterEach(async () => {
  database.close();
  await removeTree(dir);
});

const draft = { issueNumber: 1, title: "Work", body: "", headBranch: "feature" };

describe("local change publication", () => {
  it("pins real Git commits, records independent reviews and persists across restart", async () => {
    const change = await changes.publish(projectId, draft, builder);
    expect(change.revision.baseSha).toBe(git("rev-parse", "main"));
    expect(change.revision.headSha).toBe(git("rev-parse", "feature"));
    expect(() => changes.review(change.revision, builder, "approve", "Self")).toThrow();
    const review = changes.review(change.revision, reviewer, "approve", "Independent review");
    database.close();
    open();
    expect(changes.get(change.revision.ref)).toEqual(change);
    expect(changes.currentReviews(change.revision.ref)).toEqual([review]);
    expect(git("remote")).toBe("");
  });

  it("invalidates old reviews on new revisions and rejects stale review submissions", async () => {
    const first = await changes.publish(projectId, draft, builder);
    changes.review(first.revision, reviewer, "approve", "First review");
    commit("second");
    const next = await changes.publish(projectId, draft, builder);
    expect(next.revision.ref).toEqual(first.revision.ref);
    expect(next.revision.headSha).not.toBe(first.revision.headSha);
    expect(changes.currentReviews(next.revision.ref)).toEqual([]);
    expect(changes.reviews(next.revision.ref)).toHaveLength(1);
    expect(() => changes.review(first.revision, reviewer, "approve", "Stale")).toThrow();
    expect(await changes.publish(projectId, draft, builder)).toEqual(next);
    expect(changes.list(projectId)).toHaveLength(1);
    git("reset", "--hard", first.revision.headSha);
    const restored = await changes.publish(projectId, draft, builder);
    expect(restored.revision.headSha).toBe(first.revision.headSha);
    expect(restored.revision.generation).toBe(3);
    expect(changes.currentReviews(restored.revision.ref)).toEqual([]);
    expect(() => changes.review(first.revision, reviewer, "approve", "Old review")).toThrow();
  });

  it("refuses missing, empty and other sessions' branches", async () => {
    await expect(
      changes.publish(projectId, { ...draft, headBranch: "missing" }, owner),
    ).rejects.toThrow();
    await expect(
      changes.publish(projectId, { ...draft, headBranch: "main" }, owner),
    ).rejects.toThrow();
    await expect(changes.publish(projectId, draft, reviewer)).rejects.toThrow();
    git("branch", "empty", "main");
    await expect(
      changes.publish(projectId, { ...draft, headBranch: "empty" }, owner),
    ).rejects.toThrow();
    expect(changes.list(projectId)).toEqual([]);
  });
});
