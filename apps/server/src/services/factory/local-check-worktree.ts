import { existsSync, mkdtempSync, realpathSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LocalChangeRevision, Project } from "@codeden/contracts";
import { conflict, ServiceError } from "../errors";
import type { Exec } from "../exec";
import { sameRealPath } from "../projects/detect";
import { localGit } from "./local-revision";

/** A disposable worktree owned by this invocation, never an agent's or owner's checkout. */
export async function createCheckWorktree(
  exec: Exec,
  project: Project,
  revision: LocalChangeRevision,
  prepared: (path: string | null) => void,
) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "codeden-local-check-")));
  const path = join(root, "checkout");
  const hooks = join(root, "no-hooks");
  const git = (args: string[]) => localGit(exec, project.path, args);
  prepared(path);
  const added = await git([
    "-c",
    `core.hooksPath=${hooks}`,
    "worktree",
    "add",
    "--detach",
    path,
    revision.headSha,
  ]);
  if (added.code !== 0) {
    // A partially created checkout is deliberately left alone for inspection.
    if (!existsSync(path)) {
      rmdirSync(root);
      prepared(null);
    }
    throw new ServiceError(502, "check_worktree_failed", "Could not create the check worktree");
  }

  async function assertClean(): Promise<void> {
    const [head, status, top, common, original] = await Promise.all([
      localGit(exec, path, ["rev-parse", "HEAD"]),
      localGit(exec, path, ["status", "--porcelain", "--untracked-files=no"]),
      localGit(exec, path, ["rev-parse", "--show-toplevel"]),
      localGit(exec, path, ["rev-parse", "--path-format=absolute", "--git-common-dir"]),
      git(["rev-parse", "--path-format=absolute", "--git-common-dir"]),
    ]);
    if (
      [head, status, top, common, original].some((r) => r.code !== 0) ||
      head.stdout.trim() !== revision.headSha ||
      status.stdout.trim() ||
      !sameRealPath(top.stdout.trim(), path) ||
      !sameRealPath(common.stdout.trim(), original.stdout.trim())
    ) {
      throw conflict(
        "Check worktree changed or no longer matches the revision",
        "check_tree_changed",
      );
    }
  }

  return {
    path,
    assertClean,
    async remove(): Promise<void> {
      // Refuse to remove a replaced or redirected checkout. Git only removes its own
      // registered worktree; --force is limited to this disposable, generated path.
      const [current, common, original] = await Promise.all([
        localGit(exec, path, ["rev-parse", "--show-toplevel"]),
        localGit(exec, path, ["rev-parse", "--path-format=absolute", "--git-common-dir"]),
        git(["rev-parse", "--path-format=absolute", "--git-common-dir"]),
      ]);
      if (
        current.code !== 0 ||
        common.code !== 0 ||
        original.code !== 0 ||
        !sameRealPath(current.stdout.trim(), path) ||
        !sameRealPath(common.stdout.trim(), original.stdout.trim()) ||
        realpathSync(path) !== path
      ) {
        throw conflict("Check worktree ownership could not be verified", "check_cleanup_failed");
      }
      const removed = await git(["worktree", "remove", "--force", path]);
      if (removed.code !== 0 || existsSync(path)) {
        throw conflict("Could not remove the check worktree", "check_cleanup_failed");
      }
      rmdirSync(root);
    },
  };
}
