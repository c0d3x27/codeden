import { createHash } from "node:crypto";
import { lstatSync, readdirSync, rmSync } from "node:fs";
import { isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import type { ProjectPurgeTarget } from "@codeden/contracts";
import { conflict } from "../errors";
import { isInside } from "../files/path-guard";

export function statIfPresent(path: string) {
  try {
    return lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/** No link or mount traversal. Worktrees are removed only by the runner's guarded command. */
export function inspectPurgeTarget(
  path: string,
  kind: ProjectPurgeTarget["kind"],
  managedRoot?: string,
): { target: ProjectPurgeTarget; digest: string } | null {
  if (
    !isAbsolute(path) ||
    (managedRoot && (!isInside(managedRoot, path) || resolve(path) === resolve(managedRoot)))
  ) {
    throw conflict("Purge target escapes its owned folder", "project_purge_unsafe");
  }
  const absolute = resolve(path);
  const root = parse(absolute).root;
  let current = root;
  for (const part of absolute.slice(root.length).split(sep).filter(Boolean)) {
    current = join(current, part);
    const stat = statIfPresent(current);
    if (!stat) return null;
    if (stat.isSymbolicLink() || (current !== absolute && !stat.isDirectory())) {
      throw conflict("Purge target contains a linked or invalid path", "project_purge_unsafe");
    }
  }
  const stat = lstatSync(absolute);
  if (!stat.isDirectory() && (kind !== "artifacts" || !stat.isFile())) {
    throw conflict(
      "Purge target is not an owned regular file or directory",
      "project_purge_unsafe",
    );
  }
  const identity = `${stat.dev}:${stat.ino}:${stat.birthtimeMs}`;
  const hash = createHash("sha256");
  const pending = [absolute];
  while (pending.length) {
    const file = pending.pop();
    if (!file) continue;
    const entry = lstatSync(file);
    hash.update(JSON.stringify([relative(absolute, file), entry.size, entry.mtimeMs, entry.ino]));
    if (kind === "worktree" && entry.isSymbolicLink()) continue;
    if (
      entry.dev !== stat.dev ||
      entry.isSymbolicLink() ||
      (!entry.isFile() && !entry.isDirectory())
    ) {
      throw conflict("Purge target has an unsafe filesystem entry", "project_purge_unsafe");
    }
    if (entry.isDirectory()) {
      for (const name of readdirSync(file).sort().reverse()) pending.push(join(file, name));
    }
  }
  return { target: { path: absolute, kind, identity }, digest: hash.digest("hex") };
}

export function removePurgeArtifacts(target: ProjectPurgeTarget, root: string): void {
  if (target.kind !== "artifacts") throw new Error("Not an artifact target");
  const current = inspectPurgeTarget(target.path, "artifacts", root);
  if (!current) return;
  if (current.target.identity !== target.identity) {
    throw conflict("An artifact target was replaced", "project_purge_stale");
  }
  rmSync(target.path, { recursive: true, force: false, maxRetries: 0 });
}
