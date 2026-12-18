import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Project } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Database, openDatabase } from "../src/db/client";
import { EventStore } from "../src/events/store";
import { runTool } from "../src/services/exec";
import { ProjectService } from "../src/services/projects/project-service";
import { removeTree } from "./support/remove-tree";

let dir: string;
let database: Database;
let service: ProjectService;

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, ...args], { stdio: "pipe", encoding: "utf8" }).trim();

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "codeden-default-branch-"));
  database = openDatabase(join(dir, "codeden.db"));
  service = new ProjectService({
    db: database.db,
    store: new EventStore(database.db),
    exec: runTool,
    projectsDir: join(dir, "clones"),
  });
});

afterEach(async () => {
  database.close();
  await removeTree(dir);
});

/**
 * A GitHub project cloned from a local origin on `trunk`: `stale` is a local branch, and
 * `feature/next` exists only as `origin/feature/next` (never checked out).
 */
async function githubProject(): Promise<Project> {
  const origin = join(dir, "origin");
  mkdirSync(origin);
  git(origin, "init", "-q", "-b", "trunk");
  git(origin, "config", "user.email", "t@e.st");
  git(origin, "config", "user.name", "T");
  writeFileSync(join(origin, "README.md"), "hi");
  git(origin, "add", ".");
  git(origin, "commit", "-q", "-m", "init");
  git(origin, "branch", "feature/next");
  const { project: cloned } = await service.create({
    source: { type: "clone", url: pathToFileURL(origin).href },
  });
  git(cloned.path, "branch", "stale");
  git(cloned.path, "remote", "set-url", "origin", "https://github.com/octo/demo.git");
  service.archive(cloned.id);
  const { project } = await service.create({ source: { type: "local", path: cloned.path } });
  expect(project).toMatchObject({ kind: "github", defaultBranch: "trunk" });
  return project;
}

describe("a project's default branch", () => {
  it("lists the checkout's branches without fetching, with the stored default", async () => {
    const project = await githubProject();
    const before = git(project.path, "for-each-ref", "--format=%(refname)");
    const listed = await service.branches(project.id);
    expect(listed.defaultBranch).toBe("trunk");
    expect(listed.branches).toEqual([
      { name: "feature/next", local: false, remote: true },
      { name: "stale", local: true, remote: false },
      { name: "trunk", local: true, remote: true },
    ]);
    expect(git(project.path, "for-each-ref", "--format=%(refname)")).toBe(before);
  });

  it("saves a local or origin-only branch, and never the GitHub repository's default", async () => {
    const project = await githubProject();
    const saved = await service.updateChecked(project.id, { defaultBranch: " feature/next " });
    expect(saved.defaultBranch).toBe("feature/next");
    const stored = service.get(project.id);
    expect(stored.defaultBranch).toBe("feature/next");
    expect(stored.kind === "github" && stored.github.defaultBranch).toBe("trunk");
    expect(
      (await service.updateChecked(project.id, { defaultBranch: "stale" })).defaultBranch,
    ).toBe("stale");
    // Nothing was created: the remote-only branch is still remote-only.
    expect(git(project.path, "branch", "--list", "feature/next")).toBe("");
  });

  it("refuses a missing branch and keeps the stored one", async () => {
    const project = await githubProject();
    await expect(
      service.updateChecked(project.id, { defaultBranch: "wip/deleted" }),
    ).rejects.toMatchObject({ status: 400, code: "branch_not_found" });
    git(project.path, "branch", "-D", "stale");
    await expect(
      service.updateChecked(project.id, { defaultBranch: "stale" }),
    ).rejects.toMatchObject({ code: "branch_not_found" });
    expect(service.get(project.id).defaultBranch).toBe("trunk");
  });

  it("refuses names that aren't branch names, including ones git could read as options", async () => {
    const project = await githubProject();
    for (const bad of ["--upload-pack=evil", "a..b", "x y", "HEAD", "bad~1", "trunk; rm -rf /"]) {
      await expect(service.updateChecked(project.id, { defaultBranch: bad })).rejects.toMatchObject(
        { status: 400 },
      );
    }
    expect(service.get(project.id).defaultBranch).toBe("trunk");
  });

  it("has no branches to offer in a folder that isn't a git repository", async () => {
    mkdirSync(join(dir, "plain"));
    const { project } = await service.create({
      source: { type: "local", path: join(dir, "plain") },
    });
    await expect(service.branches(project.id)).rejects.toMatchObject({ code: "not_a_repo" });
    await expect(
      service.updateChecked(project.id, { defaultBranch: "main" }),
    ).rejects.toMatchObject({ code: "not_a_repo" });
  });

  it("leaves other fields to the plain update", async () => {
    const project = await githubProject();
    const renamed = await service.updateChecked(project.id, { name: "Demo" });
    expect(renamed).toMatchObject({ name: "Demo", defaultBranch: "trunk" });
  });
});
