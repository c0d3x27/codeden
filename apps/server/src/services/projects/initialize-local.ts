import { readdirSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { badRequest, conflict, forbidden, ServiceError } from "../errors";
import type { Exec } from "../exec";
import { detectPlainFolder } from "./detect";

function canonical(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

function within(root: string, path: string): boolean {
  const part = relative(root, path);
  return part === "" || (part !== ".." && !part.startsWith(`..${sep}`) && !isAbsolute(part));
}

/** Initialize only an explicitly chosen empty directory. Never stage existing user files. */
export async function initializeLocalRepository(
  exec: Exec,
  requested: string,
  opts: { dataHome?: string; registeredPaths: readonly string[] },
): Promise<string> {
  if (!isAbsolute(requested)) throw badRequest("Choose an absolute folder path", "invalid_folder");
  let folder: string;
  try {
    folder = realpathSync(requested);
    if (!statSync(folder).isDirectory()) throw badRequest("Choose a directory", "not_a_folder");
  } catch (error) {
    if (error instanceof ServiceError) throw error;
    throw badRequest("Choose an existing, accessible folder", "folder_not_found");
  }
  if (opts.dataHome && within(canonical(opts.dataHome), folder)) {
    throw forbidden("CodeDen's data directory is protected", "protected_folder");
  }
  if (
    opts.registeredPaths.some((path) => {
      const registered = canonical(path);
      return within(registered, folder) || within(folder, registered);
    })
  ) {
    throw conflict("This folder overlaps a registered project", "project_exists");
  }
  if (readdirSync(folder).length > 0) {
    throw conflict(
      "Choose an empty folder; existing files will not be added",
      "destination_exists",
    );
  }
  if (!detectPlainFolder(folder)) {
    throw conflict("Choose a folder outside existing Git checkouts", "nested_repository");
  }
  // An inherited repository environment must not redirect an initialization into another repo.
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
  };
  const git = (args: string[]) => exec("git", args, { cwd: folder, env });
  const version = await git(["--version"]);
  if (version.notFound) throw new ServiceError(503, "git_missing", "Git is not installed");
  if (version.code !== 0) throw new ServiceError(503, "git_unavailable", "Git could not start");
  if ((await git(["rev-parse", "--git-dir"])).code === 0) {
    throw conflict("Choose a folder outside existing Git repositories", "nested_repository");
  }
  // Recheck after the asynchronous probes. Git init never overwrites existing working files.
  if (readdirSync(folder).length > 0 || !detectPlainFolder(folder)) {
    throw conflict(
      "The folder changed while preparing Git; choose an empty folder",
      "destination_exists",
    );
  }
  const init = await git(["init", "--initial-branch=main", "--template="]);
  if (init.code !== 0) {
    throw new ServiceError(
      502,
      "git_init_failed",
      "Git initialization failed; inspect the folder before retrying",
    );
  }
  // Existing global identity remains untouched. A fresh offline machine gets a local-only
  // fallback so the initial commit and later agent commits do not need global configuration.
  const identity = [
    ["user.name", "CodeDen"],
    ["user.email", "codeden@localhost"],
  ] as const;
  const failCommit = () =>
    new ServiceError(
      502,
      "git_initial_commit_failed",
      "Git was initialized, but the first commit failed. The repository is preserved; check its Git configuration before adding it.",
    );
  for (const [key, fallback] of identity) {
    const current = await git(["config", "--get", key]);
    if (current.code !== 0 && current.code !== 1) throw failCommit();
    if (!current.stdout.trim() && (await git(["config", "--local", key, fallback])).code !== 0) {
      throw failCommit();
    }
  }
  // A global hooksPath may execute arbitrary tooling, including network calls. Bootstrap
  // with an absent hooks directory inside this new, template-free repository; leave the
  // user's global and repository-local configuration unchanged.
  const commit = await git([
    "-c",
    `core.hooksPath=${join(folder, ".git", "codeden-bootstrap-no-hooks")}`,
    "commit",
    "--allow-empty",
    "--no-gpg-sign",
    "-m",
    "Initial commit",
  ]);
  if (commit.code !== 0 || (await git(["rev-parse", "--verify", "HEAD"])).code !== 0) {
    throw failCommit();
  }
  return folder;
}
