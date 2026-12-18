import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { isFactoryMode, type Project } from "@codeden/contracts";
import { type Exec, runTool } from "../exec";
import { parseGitHubRemote } from "../projects/detect";

export function digest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export async function inside(root: string, path: string) {
  const actual = await realpath(resolve(root, path));
  const rel = relative(await realpath(root), actual);
  if (isAbsolute(rel) || rel === ".." || rel.startsWith("../") || rel.startsWith("..\\"))
    throw new Error("Preview paths must stay inside the checkout.");
  return actual;
}

/** Fetch through the project's own Git credentials. Never copy its remote URL
 * or uncommitted files into the preview. Only fast-forward a clean, tracking
 * default branch. Neither a different branch nor a diverged checkout is reset. */
export class Checkout {
  constructor(
    readonly home: string,
    private readonly exec: Exec = runTool,
  ) {}
  private async git(cwd: string, ...args: string[]) {
    const result = await this.exec(
      "git",
      [
        "-c",
        `core.hooksPath=${join(this.home, "disabled-hooks")}`,
        "-c",
        "submodule.recurse=false",
        ...args,
      ],
      { cwd, timeoutMs: 90_000 },
    );
    if (result.code !== 0)
      throw new Error(
        result.timedOut
          ? "Git timed out. Check your connection."
          : `Git ${args[0]} failed. Check repository access and local changes.`,
      );
    return result.stdout.trim();
  }
  async fetch(project: Project) {
    if (
      project.kind !== "github" ||
      !isFactoryMode(project.autonomyMode) ||
      project.archivedAt ||
      project.remoteWarning
    )
      throw new Error("Connect this factory to its GitHub repository first.");
    const { owner, repo, defaultBranch: branch } = project.github;
    const cwd = project.path;
    const gh = parseGitHubRemote(await this.git(cwd, "remote", "get-url", "origin"));
    if (
      !gh ||
      gh.owner.toLowerCase() !== owner.toLowerCase() ||
      gh.repo.toLowerCase() !== repo.toLowerCase()
    )
      throw new Error("The project origin no longer matches this GitHub repository.");
    await this.git(cwd, "check-ref-format", "--branch", branch);
    const ref = `refs/remotes/origin/${branch}`;
    await this.git(
      cwd,
      "fetch",
      "--no-tags",
      "--no-recurse-submodules",
      "origin",
      `refs/heads/${branch}:${ref}`,
    );
    const sha = await this.git(cwd, "rev-parse", "--verify", ref);
    const root = join(
      this.home,
      "factory-apps",
      digest([project.id, owner, repo, branch]).slice(0, 24),
    );
    return { cwd, root, ref, sha, branch };
  }
  async syncOriginal(target: Target): Promise<string | null> {
    const { cwd, branch, sha, ref } = target;
    try {
      if ((await this.git(cwd, "symbolic-ref", "HEAD")) !== `refs/heads/${branch}`)
        return "Working on another branch. Your checkout was left alone.";
      if ((await this.git(cwd, "rev-parse", "HEAD")) === sha) return null;
      if ((await this.git(cwd, "rev-parse", "--symbolic-full-name", "@{upstream}")) !== ref)
        return "Your branch tracks a different remote. Only the preview follows GitHub.";
      const gitDir = await this.git(cwd, "rev-parse", "--absolute-git-dir");
      if (
        [
          "rebase-merge",
          "rebase-apply",
          "MERGE_HEAD",
          "CHERRY_PICK_HEAD",
          "REVERT_HEAD",
          "BISECT_START",
          "sequencer",
          "index.lock",
        ].some((name) => existsSync(join(gitDir, name)))
      )
        return "Another Git operation is in progress. Your checkout was left alone.";
      if (await this.git(cwd, "status", "--porcelain", "--untracked-files=normal"))
        return "Your local edits are safe. Only the preview follows new merges.";
      await this.git(cwd, "merge-base", "--is-ancestor", "HEAD", sha);
      if ((await this.git(cwd, "symbolic-ref", "HEAD")) !== `refs/heads/${branch}`)
        return "Your branch changed during sync.";
      await this.fastForward(cwd, sha);
      return null;
    } catch {
      return "Your local branch could not fast-forward. Review its upstream and local commits.";
    }
  }
  private fastForward(root: string, sha: string) {
    return this.git(root, "merge", "--ff-only", "--no-autostash", "--no-overwrite-ignore", sha);
  }
  async update({ cwd, root, sha, branch }: Target) {
    await mkdir(root, { recursive: true });
    await inside(this.home, root);
    if (!existsSync(join(root, ".git"))) await this.git(root, "init", "--initial-branch", branch);
    if ((await this.git(root, "symbolic-ref", "HEAD")) !== `refs/heads/${branch}`)
      throw new Error("The preview branch changed. Restore the default branch to continue.");
    // Build products may be untracked. Git still refuses to overwrite them.
    if (await this.git(root, "status", "--porcelain", "--untracked-files=no"))
      throw new Error(
        `The preview checkout has tracked changes. Review them in ${root} and retry.`,
      );
    await this.git(root, "fetch", "--no-tags", "--no-recurse-submodules", "--", cwd, sha);
    await this.fastForward(root, sha);
    if ((await this.git(root, "rev-parse", "HEAD")) !== sha)
      throw new Error("The preview has local commits. Sync stopped without resetting them.");
  }
}
type Target = Awaited<ReturnType<Checkout["fetch"]>>;
