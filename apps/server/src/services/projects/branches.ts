import type { Project, ProjectBranch, ProjectBranchesResponse } from "@codeden/contracts";
import { badRequest, ServiceError } from "../errors";
import type { Exec } from "../exec";

const GIT_TIMEOUT_MS = 15_000;
const HEADS = "refs/heads/";
const ORIGIN = "refs/remotes/origin/";

function requireGit(project: Project): void {
  if (!project.isGitRepo) {
    throw badRequest(
      `${project.name} is not a git repository: its sessions run in the project folder, with no branch to start from`,
      "not_a_repo",
    );
  }
}

/**
 * The branches of a project's checkout, from the refs it already has (`refs/heads` and
 * `refs/remotes/origin`). Nothing is fetched, and git runs without a shell.
 */
export async function listProjectBranches(
  exec: Exec,
  project: Project,
): Promise<ProjectBranchesResponse> {
  requireGit(project);
  const out = await exec(
    "git",
    ["for-each-ref", "--format=%(refname)", "refs/heads", "refs/remotes/origin"],
    { cwd: project.path, timeoutMs: GIT_TIMEOUT_MS },
  );
  if (out.code !== 0) {
    throw new ServiceError(
      502,
      "git_failed",
      `Couldn't list the branches of ${project.name}: ${out.stderr.trim() || "git failed"}`,
    );
  }
  const byName = new Map<string, ProjectBranch>();
  for (const ref of out.stdout.split(/\r?\n/)) {
    const local = ref.startsWith(HEADS);
    const remote = ref.startsWith(ORIGIN);
    if (!local && !remote) continue;
    const name = ref.slice(local ? HEADS.length : ORIGIN.length);
    if (!name || (remote && name === "HEAD")) continue;
    const entry = byName.get(name) ?? { name, local: false, remote: false };
    if (local) entry.local = true;
    else entry.remote = true;
    byName.set(name, entry);
  }
  const branches = [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
  return { defaultBranch: project.defaultBranch, branches };
}

/**
 * Check that `name` can be a project's default branch: a valid branch name that the checkout
 * has as a local branch or as `origin/<name>` (as last fetched). Refused with an actionable
 * message otherwise, never swapped for another branch. Returns the trimmed name.
 */
export async function assertDefaultBranch(
  exec: Exec,
  project: Project,
  name: string,
): Promise<string> {
  requireGit(project);
  const branch = name.trim();
  const invalid = () => badRequest(`"${branch}" is not a valid branch name`, "invalid_branch_name");
  // A leading "-" would read as an option; HEAD is a pointer, not a branch to start from.
  if (!branch || branch.startsWith("-") || branch === "HEAD") throw invalid();
  const format = await exec("git", ["check-ref-format", `${HEADS}${branch}`], {
    cwd: project.path,
    timeoutMs: GIT_TIMEOUT_MS,
  });
  if (format.code !== 0) throw invalid();
  for (const ref of [`${HEADS}${branch}`, `${ORIGIN}${branch}`]) {
    const found = await exec("git", ["show-ref", "--verify", "--quiet", ref], {
      cwd: project.path,
      timeoutMs: GIT_TIMEOUT_MS,
    });
    if (found.code === 0) return branch;
  }
  throw badRequest(
    `No branch "${branch}" in ${project.name}, locally or on origin as last fetched. Pick an existing branch, or fetch it first.`,
    "branch_not_found",
  );
}
