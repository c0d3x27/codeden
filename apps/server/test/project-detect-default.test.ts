import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Exec, runTool } from "../src/services/exec";
import { detectProject } from "../src/services/projects/detect";
import { removeTree } from "./support/remove-tree";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, ...args], { stdio: "pipe" })
    .toString()
    .trim();

let dir: string;
let remote: string;
let clone: string;

// A remote whose default branch is `trunk`, cloned while it was `old`, then switched: the
// clone's `origin/HEAD` still names `old`, which the remote has since deleted.
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "codeden-default-"));
  remote = join(dir, "remote.git");
  clone = join(dir, "clone");
  const seed = join(dir, "seed");
  execFileSync("git", ["init", "-q", "-b", "old", seed]);
  git(
    seed,
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@t",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "a",
  );
  git(seed, "branch", "trunk");
  git(seed, "branch", "wip");
  execFileSync("git", ["clone", "-q", "--bare", seed, remote]);
  execFileSync("git", ["clone", "-q", remote, clone]);
  git(clone, "fetch", "-q", "origin");
  git(clone, "switch", "-q", "wip");
  git(remote, "symbolic-ref", "HEAD", "refs/heads/trunk");
  git(remote, "branch", "-D", "old");
});

afterEach(async () => {
  await removeTree(dir);
});

describe("detectProject's default branch", () => {
  it("is what the remote's HEAD names, not a stale origin/HEAD or the checked-out branch", async () => {
    expect(git(clone, "symbolic-ref", "--short", "refs/remotes/origin/HEAD")).toBe("origin/old");
    const detected = await detectProject(runTool, clone, { askOrigin: true });
    expect(detected).toMatchObject({ defaultBranch: "trunk", currentBranch: "wip" });
  });

  it("ignores an origin/HEAD that names a deleted branch when the remote can't be reached", async () => {
    git(clone, "fetch", "-q", "--prune", "origin");
    git(clone, "remote", "set-url", "origin", join(dir, "gone.git"));
    const detected = await detectProject(runTool, clone, { askOrigin: true });
    expect(detected).toMatchObject({ defaultBranch: "wip", currentBranch: "wip" });
  });

  it("asks the remote only when told to, within git's timeout", async () => {
    const calls: { args: string[]; timeoutMs: number | undefined }[] = [];
    const recording: Exec = (command, args, opts) => {
      calls.push({ args, timeoutMs: opts?.timeoutMs });
      return runTool(command, args, opts);
    };
    const asksRemote = () => calls.filter((c) => c.args.includes("ls-remote"));

    expect(await detectProject(recording, clone)).toMatchObject({ defaultBranch: "old" });
    expect(asksRemote()).toEqual([]);

    await detectProject(recording, clone, { askOrigin: true });
    expect(asksRemote()).toEqual([expect.objectContaining({ timeoutMs: 10_000 })]);
  });
});
