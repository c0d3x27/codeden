import { existsSync, lstatSync, mkdtempSync, readFileSync, realpathSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import type { Project } from "@codeden/contracts";
import { conflict } from "../errors";
import type { Exec } from "../exec";
import { localGit } from "./local-revision";

export const normalize = (contents: string) => contents.replaceAll("\r\n", "\n");

/** `relative` as a Git path, refused unless it is (or can become) a regular file in the project. */
export function safeLocalFile(project: Project, relative: string): string {
  const path = relative.replaceAll("\\", "/");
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
      throw conflict(`${path} must be a regular file inside the project`, "invalid_vision_path");
    }
  }
  return path;
}

export interface LocalCommit {
  /** The base commit the files were reviewed against; null on a branch without any commit. */
  baseSha: string | null;
  /** Exact contents on disk, by Git path. Nothing else may be modified in the checkout. */
  files: Array<{ path: string; contents: string }>;
  message: string;
  /** Throws when the project changed or work started since the commit was prepared. */
  assertCurrent: () => void;
}

/** Changed and untracked paths of the base checkout; null when Git could not list them all. */
export async function changedPaths(exec: Exec, cwd: string): Promise<string[] | null> {
  const status = await localGit(exec, cwd, [
    "status",
    "--porcelain=v1",
    "-z",
    "--no-renames",
    "--untracked-files=all",
    "--ignore-submodules=none",
  ]);
  if (status.code !== 0 || status.stdout.length >= 1024 * 1024) return null;
  return status.stdout
    .split("\0")
    .filter(Boolean)
    .map((entry) => entry.slice(3));
}

/**
 * Commit only the reviewed files on the local base checkout and return the new commit. The caller
 * holds exclusive session admission. No hooks run, nothing is pushed, and an uncertain Git result
 * is reported, never reset or replayed.
 */
export async function commitLocalFiles(
  exec: Exec,
  project: Project,
  { baseSha, files, message, assertCurrent }: LocalCommit,
): Promise<string> {
  const git = (args: string[]) => localGit(exec, project.path, args);
  const paths = files.map((f) => f.path);
  const assertFiles = () => {
    for (const { path, contents } of files) {
      if (
        safeLocalFile(project, path) !== path ||
        readFileSync(join(project.path, path), "utf8") !== contents
      ) {
        throw conflict(`${path} changed while it was being committed`, "stale_vision");
      }
    }
    assertCurrent();
  };
  /** Whether HEAD is still the reviewed base (or still has no commit). */
  const atBase = async () => {
    const head = await git(["rev-parse", "--verify", "--quiet", "HEAD"]);
    return baseSha === null
      ? head.code !== 0 && !head.stdout.trim()
      : head.code === 0 && head.stdout.trim() === baseSha;
  };
  assertFiles();
  const [branch, base, remotes, changed] = await Promise.all([
    git(["symbolic-ref", "--short", "HEAD"]),
    atBase(),
    git(["remote"]),
    changedPaths(exec, project.path),
  ]);
  if (
    branch.code !== 0 ||
    branch.stdout.trim() !== project.defaultBranch ||
    !base ||
    remotes.code !== 0 ||
    remotes.stdout.trim() ||
    !changed?.length ||
    changed.some((path) => !paths.includes(path))
  ) {
    throw conflict(
      `Only ${paths.join(" and ")} may be modified in the local base checkout`,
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
  assertFiles();
  const hooks = mkdtempSync(join(tmpdir(), "codeden-commit-hooks-"));
  const uncertain = () =>
    conflict("Inspect the saved files and Git status before retrying", "local_vision_uncertain");
  const matches = async (rev: string) => {
    const blobs = await Promise.all(paths.map((path) => git(["show", `${rev}:${path}`])));
    return blobs.every(
      (blob, i) =>
        blob.code === 0 && normalize(blob.stdout) === normalize(files[i]?.contents ?? ""),
    );
  };
  try {
    const staged = await git(["--literal-pathspecs", "add", "--", ...paths]);
    if (staged.code !== 0 || !(await matches("")) || !(await atBase())) throw uncertain();
    assertFiles();
    const result = await git([
      "-c",
      `core.hooksPath=${hooks}`,
      "--literal-pathspecs",
      "commit",
      "--only",
      "--no-gpg-sign",
      "-m",
      message,
      "--",
      ...paths,
    ]);
    if (result.code !== 0) throw uncertain();
    const [head, parent, committed] = await Promise.all([
      git(["rev-parse", "HEAD"]),
      git(["rev-parse", "--verify", "--quiet", "HEAD^"]),
      git(["diff-tree", "--root", "--no-commit-id", "--name-only", "-r", "-z", "HEAD"]),
    ]);
    const sha = head.stdout.trim();
    if (
      head.code !== 0 ||
      !sha ||
      sha === baseSha ||
      (baseSha === null ? parent.code === 0 : parent.stdout.trim() !== baseSha) ||
      committed.code !== 0 ||
      committed.stdout.split("\0").filter(Boolean).sort().join("\0") !==
        [...changed].sort().join("\0") ||
      !(await matches("HEAD"))
    ) {
      throw uncertain();
    }
    return sha;
  } finally {
    try {
      rmdirSync(hooks);
    } catch {
      // Only a private empty hooks directory, never project data.
    }
  }
}
