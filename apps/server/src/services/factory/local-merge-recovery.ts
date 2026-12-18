import { existsSync } from "node:fs";
import type { LocalMergeAttempt, Project } from "@codeden/contracts";
import { conflict } from "../errors";
import type { Exec } from "../exec";
import { sameRealPath } from "../projects/detect";
import { localGit } from "./local-revision";

/** Read-only recovery; the caller must have exclusive access and confirm the observed head. */
export async function inspectInterruptedMerge(
  exec: Exec,
  project: Project,
  attempt: LocalMergeAttempt,
  expectedHead: string,
): Promise<"merged" | "aborted"> {
  const { baseSha, headSha } = attempt.revision;
  const uncertain = () =>
    conflict("Checkout does not match a recoverable merge state", "local_merge_uncertain");
  if (
    project.defaultBranch !== attempt.baseBranch ||
    (expectedHead !== baseSha && expectedHead !== headSha)
  ) {
    throw uncertain();
  }
  const git = (args: string[]) => localGit(exec, project.path, args);
  const [root, branch, head, status] = await Promise.all([
    git(["rev-parse", "--show-toplevel"]),
    git(["symbolic-ref", "--short", "HEAD"]),
    git(["rev-parse", "HEAD"]),
    git(["status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignore-submodules=none"]),
  ]);
  if (
    [root, branch, head, status].some((r) => r.code !== 0) ||
    !sameRealPath(root.stdout.trim(), project.path) ||
    branch.stdout.trim() !== attempt.baseBranch ||
    head.stdout.trim() !== expectedHead ||
    status.stdout.length !== 0
  ) {
    throw uncertain();
  }
  for (const marker of [
    "MERGE_HEAD",
    "CHERRY_PICK_HEAD",
    "REVERT_HEAD",
    "rebase-apply",
    "rebase-merge",
    "sequencer",
    "index.lock",
    "HEAD.lock",
    `refs/heads/${attempt.baseBranch}.lock`,
  ]) {
    const result = await git(["rev-parse", "--path-format=absolute", "--git-path", marker]);
    if (result.code !== 0 || !result.stdout.trim() || existsSync(result.stdout.trim())) {
      throw uncertain();
    }
  }
  const finalHead = await git(["rev-parse", "HEAD"]);
  if (finalHead.code !== 0 || finalHead.stdout.trim() !== expectedHead) throw uncertain();
  return expectedHead === headSha ? "merged" : "aborted";
}
