import type { Project } from "@codeden/contracts";
import { conflict, ServiceError } from "../errors";
import type { Exec } from "../exec";
import { sameRealPath } from "../projects/detect";

/** No implicit fetch, inherited repository override, or remote transport. */
export function localGit(exec: Exec, cwd: string, args: string[]) {
  const env = {
    GIT_DIR: undefined,
    GIT_WORK_TREE: undefined,
    GIT_COMMON_DIR: undefined,
    GIT_INDEX_FILE: undefined,
    GIT_OBJECT_DIRECTORY: undefined,
    GIT_ALTERNATE_OBJECT_DIRECTORIES: undefined,
    GIT_NAMESPACE: undefined,
    GIT_CONFIG: undefined,
    GIT_CONFIG_COUNT: undefined,
    GIT_CONFIG_PARAMETERS: undefined,
    GIT_NO_LAZY_FETCH: "1",
    GIT_NO_REPLACE_OBJECTS: "1",
    GIT_ALLOW_PROTOCOL: "",
  };
  return exec("git", ["-c", "core.fsmonitor=false", ...args], { cwd, env });
}

/** Read only local Git objects. Never fetch missing objects from a partial clone. */
export async function captureLocalRevision(exec: Exec, project: Project, headBranch: string) {
  const baseBranch = project.defaultBranch;
  if (!baseBranch || baseBranch === headBranch) {
    throw conflict("Choose a branch other than the project's base branch", "invalid_change_branch");
  }
  const git = (args: string[]) => localGit(exec, project.path, args);
  const root = await git(["rev-parse", "--show-toplevel"]);
  if (root.code !== 0 || !sameRealPath(root.stdout.trim(), project.path)) {
    throw conflict("Project checkout is no longer available", "not_a_repo");
  }
  async function tip(branch: string): Promise<string> {
    const ref = `refs/heads/${branch}`;
    if ((await git(["check-ref-format", ref])).code !== 0) {
      throw conflict("Invalid local branch", "invalid_change_branch");
    }
    const result = await git(["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`]);
    const sha = result.stdout.trim();
    if (result.code !== 0 || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(sha)) {
      throw conflict("Local branch has no available commit", "change_branch_missing");
    }
    return sha;
  }
  const baseSha = await tip(baseBranch);
  const headSha = await tip(headBranch);
  if (baseSha === headSha) throw conflict("The branch has no new commits", "empty_change");
  const ancestry = await git(["merge-base", "--is-ancestor", baseSha, headSha]);
  if (ancestry.code === 1) {
    throw conflict("Bring the change branch up to date with the base first", "change_behind_base");
  }
  if (ancestry.code !== 0) {
    throw new ServiceError(502, "git_failed", "Could not verify local commit ancestry");
  }
  if ((await tip(baseBranch)) !== baseSha || (await tip(headBranch)) !== headSha) {
    throw conflict("A branch changed while preparing the revision; retry", "stale_change");
  }
  return { baseBranch, baseSha, headSha };
}
