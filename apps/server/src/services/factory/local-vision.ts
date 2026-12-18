import { existsSync, lstatSync, mkdtempSync, readFileSync, realpathSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import type { LocalVisionCommitRequest, LocalVisionStatus, Project } from "@codeden/contracts";
import { conflict } from "../errors";
import type { Exec } from "../exec";
import { sameRealPath } from "../projects/detect";
import { localGit } from "./local-revision";
import { visionPathOf } from "./vision";

const shaPattern = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const normalize = (contents: string) => contents.replaceAll("\r\n", "\n");

export function safeVisionPath(project: Project): string {
  const path = visionPathOf(project).replaceAll("\\", "/");
  const parts = path.split("/");
  if (
    isAbsolute(path) ||
    /^[A-Za-z]:/.test(path) ||
    /[\0\r\n]/.test(path) ||
    parts.some((p) => !p || /[.: ]$/.test(p) || p.includes(":") || p.toLowerCase() === ".git")
  ) {
    throw conflict("Unsafe local vision path", "invalid_vision_path");
  }
  let current = realpathSync(project.path);
  for (const [i, part] of parts.entries()) {
    current = join(current, part);
    let info: ReturnType<typeof lstatSync>;
    try {
      info = lstatSync(current);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") break;
      throw error;
    }
    if (info.isSymbolicLink() || (i === parts.length - 1 ? !info.isFile() : !info.isDirectory())) {
      throw conflict("The vision must be a regular file inside the project", "invalid_vision_path");
    }
  }
  return path;
}

export async function inspectLocalVision(exec: Exec, project: Project): Promise<LocalVisionStatus> {
  const path = safeVisionPath(project);
  const git = (args: string[]) => localGit(exec, project.path, args);
  const root = await git(["rev-parse", "--show-toplevel"]);
  const branch = project.defaultBranch;
  if (root.code !== 0 || !sameRealPath(root.stdout.trim(), project.path) || !branch) {
    return {
      path,
      baseSha: null,
      state: "unavailable",
      detail: "Local base checkout is unavailable",
    };
  }
  const base = await git([
    "rev-parse",
    "--verify",
    "--end-of-options",
    `refs/heads/${branch}^{commit}`,
  ]);
  const sha = base.stdout.trim();
  if (base.code !== 0 || !shaPattern.test(sha)) {
    return { path, baseSha: null, state: "unavailable", detail: "The base branch has no commit" };
  }
  const file = join(project.path, path);
  if (!existsSync(file)) return { path, baseSha: sha, state: "missing", detail: null };
  const entry = await git(["--literal-pathspecs", "ls-tree", "-z", sha, "--", path]);
  const blob = await git(["show", `${sha}:${path}`]);
  const regular = /^100(?:644|755) blob [0-9a-f]{40,64}\t/.test(entry.stdout);
  const contents = readFileSync(file, "utf8");
  const committed =
    entry.code === 0 &&
    regular &&
    blob.code === 0 &&
    contents.trim() !== "" &&
    contents.length <= 200_001 &&
    normalize(blob.stdout) === normalize(contents);
  return {
    path,
    baseSha: sha,
    state: committed ? "committed" : "uncommitted",
    detail: committed ? null : "Save and commit the vision to the selected base branch",
  };
}

/**
 * Commit only the reviewed vision from the base checkout. The caller holds
 * exclusive session admission and confirms that other Git processes have stopped.
 * No reset or automatic replay after an uncertain Git result.
 */
export async function commitLocalVision(
  exec: Exec,
  project: Project,
  request: LocalVisionCommitRequest,
  assertCurrent: () => void,
): Promise<LocalVisionStatus> {
  const git = (args: string[]) => localGit(exec, project.path, args);
  const state = await inspectLocalVision(exec, project);
  if (
    !request.confirmed ||
    state.path !== request.expectedPath ||
    state.baseSha !== request.expectedBaseSha ||
    (state.state !== "uncommitted" && state.state !== "committed")
  ) {
    throw conflict("The vision or base branch changed; refresh its status", "stale_vision");
  }
  const path = state.path;
  const assertFile = () => {
    if (
      safeVisionPath(project) !== path ||
      readFileSync(join(project.path, path), "utf8") !== request.expectedContents
    ) {
      throw conflict("The saved vision changed", "stale_vision");
    }
    assertCurrent();
  };
  assertFile();
  if (state.state === "committed") return state;
  const [branch, head, remotes, status] = await Promise.all([
    git(["symbolic-ref", "--short", "HEAD"]),
    git(["rev-parse", "HEAD"]),
    git(["remote"]),
    git(["status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignore-submodules=none"]),
  ]);
  if (
    [branch, head, remotes, status].some((r) => r.code !== 0) ||
    branch.stdout.trim() !== project.defaultBranch ||
    head.stdout.trim() !== state.baseSha ||
    remotes.stdout.trim() ||
    !status.stdout.endsWith("\0") ||
    status.stdout.length >= 1024 * 1024 ||
    status.stdout
      .slice(0, -1)
      .split("\0")
      .some((entry) => entry.slice(3) !== path)
  ) {
    throw conflict(
      "Only the vision may be modified in the local base checkout",
      "local_vision_dirty",
    );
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
  ]) {
    const result = await git(["rev-parse", "--path-format=absolute", "--git-path", marker]);
    if (result.code !== 0 || !result.stdout.trim() || existsSync(result.stdout.trim())) {
      throw conflict("Resolve the existing Git operation first", "local_vision_busy");
    }
  }
  assertFile();
  const hooks = mkdtempSync(join(tmpdir(), "codeden-vision-hooks-"));
  const uncertain = () =>
    conflict("Inspect the saved vision and Git status before retrying", "local_vision_uncertain");
  try {
    const staged = await git(["--literal-pathspecs", "add", "--", path]);
    if (staged.code !== 0) throw uncertain();
    const [index, finalHead] = await Promise.all([
      git(["show", `:${path}`]),
      git(["rev-parse", "HEAD"]),
    ]);
    if (
      index.code !== 0 ||
      normalize(index.stdout) !== normalize(request.expectedContents) ||
      finalHead.code !== 0 ||
      finalHead.stdout.trim() !== state.baseSha
    ) {
      throw uncertain();
    }
    assertFile();
    const result = await git([
      "-c",
      `core.hooksPath=${hooks}`,
      "--literal-pathspecs",
      "commit",
      "--only",
      "--no-gpg-sign",
      "-m",
      "Update project vision",
      "--",
      path,
    ]);
    if (result.code !== 0) throw uncertain();
    const after = await inspectLocalVision(exec, project);
    const [parent, changed, committed, currentHead] = await Promise.all([
      git(["rev-parse", "HEAD^"]),
      git(["diff-tree", "--no-commit-id", "--name-only", "-r", "-z", "HEAD"]),
      git(["show", `HEAD:${path}`]),
      git(["rev-parse", "HEAD"]),
    ]);
    if (
      after.state !== "committed" ||
      after.baseSha === state.baseSha ||
      parent.code !== 0 ||
      parent.stdout.trim() !== state.baseSha ||
      changed.code !== 0 ||
      changed.stdout !== `${path}\0` ||
      committed.code !== 0 ||
      normalize(committed.stdout) !== normalize(request.expectedContents) ||
      currentHead.code !== 0 ||
      currentHead.stdout.trim() !== after.baseSha
    ) {
      throw uncertain();
    }
    return after;
  } finally {
    try {
      rmdirSync(hooks);
    } catch {
      // Only a private empty hooks directory, never project data.
    }
  }
}
