import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { lstat, realpath } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import type { RecoveryPoint, RunnerCommandOf, RunnerCommandResult } from "@codeden/contracts";
import { CommandError } from "../errors";
import { snapshotTree } from "../git/checkpoints";
import { git, gitText } from "../git/exec";
import { currentBranch } from "../git/ops";
import { irreplaceableIgnored } from "./ignored";
import { worktreeState } from "./removal";
import { isManagedWorktreePath } from "./trash";

type Inspect = RunnerCommandOf<"workspace.inspect">;
type Result = RunnerCommandResult<"workspace.inspect">;
const refuse = (why: string) => new CommandError("workspace_protected", why);
const prefix = (id: string) =>
  `refs/codeden/recovery/${createHash("sha256").update(id).digest("hex")}/`;
async function pin(cwd: string, id: string, sha: string) {
  const ref = prefix(id) + sha;
  await git(cwd, ["update-ref", ref, sha]);
  if ((await gitText(cwd, ["rev-parse", "--verify", ref])) !== sha)
    throw refuse("Could not verify the recovery reference");
}
async function verify(cwd: string, id: string, r: RecoveryPoint) {
  for (const sha of [r.head, r.index, r.tree]) {
    if (!sha) continue;
    if ((await gitText(cwd, ["rev-parse", "--verify", prefix(id) + sha])) !== sha)
      throw refuse("Missing recovery reference");
    await git(cwd, ["cat-file", "-e", `${sha}^{tree}`]);
  }
}
async function files(cwd: string) {
  const changes = await git(cwd, [
    "status",
    "--porcelain=v1",
    "-z",
    "--untracked-files=all",
    "--ignore-submodules=none",
  ]);
  return changes.stdout.length > 0;
}
/** Name a few paths in a blocker; the rest are counted. */
function some(paths: string[]): string {
  const shown = paths.slice(0, 3).join(", ");
  return paths.length > 3 ? `${shown} and ${paths.length - 3} more` : shown;
}
/** Git state a release could lose, and ignored files that may be the only copy. */
async function hazard(cwd: string): Promise<string | null> {
  const meta = await gitText(cwd, ["rev-parse", "--absolute-git-dir"]);
  for (const f of [
    "index.lock",
    "MERGE_HEAD",
    "CHERRY_PICK_HEAD",
    "REVERT_HEAD",
    "BISECT_LOG",
    "rebase-merge",
    "rebase-apply",
    "sequencer",
    "info/sparse-checkout",
  ]) {
    if (existsSync(join(meta, f))) return "Git operation or sparse checkout needs attention";
  }
  if (existsSync(join(cwd, ".gitmodules")) || (await gitText(cwd, ["ls-files", "--unmerged"])))
    return "Submodules or unresolved files need inspection";
  const flags = (await git(cwd, ["ls-files", "-v", "-z"])).stdout.toString().split("\0");
  if (flags.some((f) => /^[a-zS] /.test(f))) return "Index flags may hide local changes";
  const kept = await irreplaceableIgnored(cwd);
  if (kept.length) return `Ignored files that may exist only here: ${some(kept)}`;
  return null;
}
/**
 * The checkout's folder is already gone, so nothing in it can be lost and the release only
 * drops Git's record of it. The branch tip is pinned as for a clean release, so the task can
 * still be restored from it.
 */
async function missingCheckout(cmd: Inspect, empty: Result): Promise<Result> {
  const { repoPath: repo, branch, sessionId: id } = cmd;
  const result: Result = { ...empty, missing: true };
  if (!branch) return result;
  const tip = await git(repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], {
    okCodes: [0, 1],
  });
  const head = tip.code === 0 ? tip.stdout.toString().trim() : "";
  if (!head) return result;
  Object.assign(result, { head, branch });
  if (!cmd.reserve) return result;
  const recovery: RecoveryPoint = { head, branch };
  await pin(repo, id, head);
  await verify(repo, id, recovery);
  return { ...result, recovery };
}
export async function inspectWorkspace(cmd: Inspect, home: string): Promise<Result> {
  const { repoPath: repo, path, branch, sessionId: id } = cmd;
  const result: Result = {
    blocker: null,
    head: null,
    branch: null,
    changes: false,
    bytes: 0,
    singleLinkBytes: 0,
  };
  const blocked = (blocker: string) => ({ ...result, blocker });
  if (!isManagedWorktreePath(home, path)) return blocked("Outside CodeDen storage");
  if (cmd.retire) {
    const r = cmd.retire;
    if (!branch || branch !== r.branch || !branch.startsWith("codeden/") || existsSync(path))
      return blocked("Only released task branches can be retired");
    await verify(repo, id, r);
    const ref = `refs/heads/${branch}`;
    const list = await gitText(repo, ["worktree", "list", "--porcelain"]);
    if (list.split(/\r?\n/).includes(`branch ${ref}`)) return blocked("Branch in use");
    if ((await gitText(repo, ["rev-parse", "--verify", ref])) !== r.head)
      return blocked("Branch moved since release");
    await git(repo, ["update-ref", "-d", ref, r.head]);
    return result;
  }
  const info = await worktreeState(repo, path);
  if (info.state === "missing") {
    if (info.locked) return blocked("Unverified, nested or locked checkout");
    // An unmounted or moved CodeDen home also looks like a missing checkout: never release then.
    if (!existsSync(join(home, "wt"))) return blocked("CodeDen storage is unavailable");
    return missingCheckout(cmd, result);
  }
  if (info.state !== "registered" || info.containsOther || info.locked)
    return blocked("Unverified, nested or locked checkout");
  if (
    (await lstat(path)).isSymbolicLink() ||
    relative(await realpath(join(home, "wt")), await realpath(path)) !==
      relative(resolve(home, "wt"), resolve(path))
  )
    return blocked("Storage path is redirected");
  const common = async (cwd: string) =>
    realpath(await gitText(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]));
  if ((await common(repo)) !== (await common(path)))
    return blocked("Checkout belongs to another repository");
  result.branch = await currentBranch(path);
  result.head = await gitText(path, ["rev-parse", "--verify", "HEAD"]);
  result.changes = await files(path);
  if (!branch || result.branch !== branch)
    return blocked("Branch changed or detached. Inspect before release.");
  const why = await hazard(path);
  if (why) return blocked(why);
  if (!cmd.reserve) return result;
  if (result.changes && cmd.reserve !== "save") return result;
  const recovery: RecoveryPoint = { head: result.head, branch };
  await pin(repo, id, recovery.head);
  if (result.changes) {
    recovery.index = await gitText(path, ["write-tree"]);
    recovery.tree = await snapshotTree(path);
    await pin(repo, id, recovery.index);
    await pin(repo, id, recovery.tree);
  }
  await verify(repo, id, recovery);
  return { ...result, recovery };
}
/** Re-read mutable state after stopping the provider and immediately before moving the directory. */
export async function checkExpected(path: string, r: RecoveryPoint) {
  if (
    (await currentBranch(path)) !== r.branch ||
    (await gitText(path, ["rev-parse", "HEAD"])) !== r.head
  )
    throw refuse("The checkout changed during release");
  const why = await hazard(path);
  if (why) throw refuse(why);
  if (r.tree) {
    if ((await gitText(path, ["write-tree"])) !== r.index || (await snapshotTree(path)) !== r.tree)
      throw refuse("Changes were made while saving");
  } else if (await files(path)) throw refuse("New uncommitted changes");
}
export async function recoverCheckout(repo: string, path: string, id: string, r: RecoveryPoint) {
  await verify(repo, id, r);
  if (existsSync(path)) {
    await checkExpected(path, r);
    return { cwd: path, branch: r.branch, created: false };
  }
  const ref = `refs/heads/${r.branch}`;
  const exists =
    (await git(repo, ["show-ref", "--verify", "--quiet", ref], { okCodes: [0, 1] })).code === 0;
  if (exists && (await gitText(repo, ["rev-parse", ref])) !== r.head)
    throw refuse("The saved branch has moved. Inspect it before restoring.");
  await git(
    repo,
    [
      "worktree",
      "add",
      ...(exists ? [path, r.branch] : ["--no-track", "-b", r.branch, path, r.head]),
    ],
    { timeoutMs: 600000 },
  );
  if (r.tree && r.index) {
    await git(path, ["restore", `--source=${r.tree}`, "--worktree", "--", "."]);
    await git(path, ["read-tree", r.index]);
  }
  await checkExpected(path, r);
  return { cwd: path, branch: r.branch, created: true };
}
