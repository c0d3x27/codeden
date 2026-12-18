import { lstatSync, readdirSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import { conflict } from "../errors";

export interface DeleteFolderGuard {
  /** CodeDen's persistent home (events, credentials, worktrees). */
  dataHome: string;
  /** Default location of cloned projects, itself not deletable. */
  projectsDir: string;
  /** Other registered projects, including archived ones. */
  otherProjectPaths: readonly string[];
}

/** Path comparison without a naive startsWith (C:\\work must not match C:\\workspace). */
function within(base: string, candidate: string): boolean {
  const part = relative(resolve(base), resolve(candidate));
  return part === "" || (part !== ".." && !part.startsWith(`..${sep}`) && !isAbsolute(part));
}

function unsafe(): never {
  throw conflict("This location is protected. No files were deleted.", "project_folder_unsafe");
}

/**
 * Delete one explicitly confirmed project folder, never any parent or other registered project.
 * Both the final path and every parent must be real directories, and linked/junction entries
 * inside the tree are rejected. The removal is deliberately non-forceful and non-following.
 * A filesystem error during removal can leave partial contents; callers must report that fact.
 */
export function inspectProjectFolder(path: string, guard: DeleteFolderGuard): string {
  if (!isAbsolute(path)) unsafe();
  const folder = resolve(path);
  const root = parse(folder).root;
  if (folder === root || dirname(folder) === folder) unsafe();

  // Protect CodeDen's own storage, its runtime, the OS, home and temp roots, and their parents.
  const protectedRoots = [
    homedir(),
    tmpdir(),
    process.cwd(),
    guard.dataHome,
    guard.projectsDir,
  ].filter(Boolean);
  for (const protectedPath of protectedRoots) {
    if (within(folder, protectedPath)) unsafe();
  }
  // Protect system folders in both directions: neither them nor their contents can be
  // deleted, and a parent that contains a protected folder cannot be removed either.
  // Windows user projects under the owner's own home remain permitted.
  const systemRoots = [
    guard.dataHome,
    process.env.SystemRoot,
    process.env.windir,
    process.env.ProgramFiles,
    process.env["ProgramFiles(x86)"],
    process.env.ProgramData,
    ...(process.platform === "win32"
      ? [
          join(root, "Windows"),
          join(root, "Program Files"),
          join(root, "Program Files (x86)"),
          join(root, "ProgramData"),
        ]
      : [
          "/etc",
          "/usr",
          "/var",
          "/bin",
          "/sbin",
          "/lib",
          "/lib64",
          "/boot",
          "/dev",
          "/proc",
          "/sys",
          "/run",
          "/root",
        ]),
  ].filter((value): value is string => Boolean(value));
  if (systemRoots.some((systemPath) => within(systemPath, folder) || within(folder, systemPath))) {
    unsafe();
  }
  // Another OS user's home must not be deleted even if CodeDen is running elevated.
  const usersParent = process.platform === "win32" ? join(root, "Users") : "/home";
  if (within(usersParent, folder) && !within(homedir(), folder)) unsafe();

  // An app process must never delete the directory it is running in or its descendants.
  const cwd = resolve(process.cwd());
  if (cwd !== parse(cwd).root && within(cwd, folder)) unsafe();

  // A project may not consume another project's checkout or be nested within one.
  if (guard.otherProjectPaths.some((other) => within(other, folder) || within(folder, other))) {
    unsafe();
  }

  // Check every component of the path: Windows junctions and symlinked parents are unsafe.
  let current = root;
  for (const segment of folder.slice(root.length).split(sep).filter(Boolean)) {
    current = join(current, segment);
    let status: ReturnType<typeof lstatSync>;
    try {
      status = lstatSync(current);
    } catch {
      throw conflict("The project folder is missing or inaccessible.", "project_folder_missing");
    }
    if (status.isSymbolicLink() || !status.isDirectory()) unsafe();
  }

  // Preflight the entire tree. Links, junctions, special files and mount boundaries are
  // never traversed; a mounted child filesystem must not be removed with its parent.
  const expectedDevice = lstatSync(folder).dev;
  const pending = [folder];
  while (pending.length > 0) {
    const dir = pending.pop();
    if (!dir) continue;
    for (const entry of readdirSync(dir)) {
      const file = join(dir, entry);
      let status: ReturnType<typeof lstatSync>;
      try {
        status = lstatSync(file);
      } catch {
        throw conflict("The project folder changed while checking it.", "project_folder_changed");
      }
      if (status.dev !== expectedDevice || status.isSymbolicLink()) unsafe();
      if (!status.isDirectory() && !status.isFile()) unsafe();
      if (status.isDirectory()) pending.push(file);
    }
  }

  return folder;
}

export function deleteProjectFolder(path: string, guard: DeleteFolderGuard): void {
  const folder = inspectProjectFolder(path, guard);
  try {
    rmSync(folder, { recursive: true, force: false, maxRetries: 0 });
  } catch {
    throw conflict(
      "Could not finish deleting the folder. Some files may already be gone; check the folder before retrying.",
      "project_folder_delete_failed",
    );
  }
}
