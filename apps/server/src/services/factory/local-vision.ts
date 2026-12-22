import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { LocalVisionCommitRequest, LocalVisionStatus, Project } from "@codeden/contracts";
import { conflict } from "../errors";
import type { Exec } from "../exec";
import { sameRealPath } from "../projects/detect";
import { commitLocalFiles, normalize, safeLocalFile } from "./local-commit";
import { localGit } from "./local-revision";
import { visionPathOf } from "./vision";

const shaPattern = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

export function safeVisionPath(project: Project): string {
  return safeLocalFile(project, visionPathOf(project));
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
  const state = await inspectLocalVision(exec, project);
  if (
    !request.confirmed ||
    state.path !== request.expectedPath ||
    state.baseSha !== request.expectedBaseSha ||
    (state.state !== "uncommitted" && state.state !== "committed")
  ) {
    throw conflict("The vision or base branch changed; refresh its status", "stale_vision");
  }
  if (state.state === "committed") {
    if (readFileSync(join(project.path, state.path), "utf8") !== request.expectedContents) {
      throw conflict("The saved vision changed", "stale_vision");
    }
    assertCurrent();
    return state;
  }
  await commitLocalFiles(exec, project, {
    baseSha: state.baseSha,
    files: [{ path: state.path, contents: request.expectedContents }],
    message: "Update project vision",
    assertCurrent,
  });
  return inspectLocalVision(exec, project);
}
