import type { LocalChangeRef } from "@codeden/contracts";
import type { Db } from "../../db/client";
import type { Exec } from "../exec";
import { localProject } from "./local-access";
import type { LocalChanges } from "./local-changes";
import type { LocalChecks } from "./local-checks";
import { captureLocalRevision } from "./local-revision";

/**
 * Evidence prerequisites only. The merge controller must still enforce protected
 * paths, budgets, checkout/branch ownership, issue state and the final Git CAS.
 * Never call this result a complete factory merge decision.
 */
export async function localMergeEvidence(
  db: Db,
  exec: Exec,
  changes: LocalChanges,
  checks: LocalChecks,
  ref: LocalChangeRef,
): Promise<{ ready: boolean; blockers: string[] }> {
  const change = changes.get(ref);
  const project = localProject(db, ref.projectId, true);
  const blockers: string[] = [];
  if (project.killSwitch) blockers.push("Factory is stopped");
  try {
    const current = await captureLocalRevision(exec, project, change.headBranch);
    if (
      current.baseBranch !== change.baseBranch ||
      current.baseSha !== change.revision.baseSha ||
      current.headSha !== change.revision.headSha
    ) {
      blockers.push("The published revision is stale");
    }
  } catch {
    blockers.push("The published revision is no longer available or up to date");
  }
  const latest = changes.get(ref);
  if (latest.revision.generation !== change.revision.generation) {
    blockers.push("The change was republished; evaluate the new revision");
  }
  const currentProject = localProject(db, ref.projectId, true);
  if (
    currentProject.killSwitch ||
    currentProject.path !== project.path ||
    currentProject.defaultBranch !== project.defaultBranch
  ) {
    blockers.push("Project configuration changed or the factory stopped");
  }
  if (changes.pendingRevision(ref)) blockers.push("A revision was requested for this commit");
  const reviews = changes.currentReviews(ref);
  if (!reviews.some((review) => review.verdict === "approve")) {
    blockers.push("Independent approval is required");
  }
  if (reviews.some((review) => review.verdict === "request_changes")) {
    blockers.push("A reviewer requested changes");
  }
  const run = checks.latest(ref);
  if (
    run?.state !== "passed" ||
    run.results.length === 0 ||
    run.results.some((result) => result.status !== "passed" || result.exitCode !== 0) ||
    checks.hasUnfinished(ref.projectId)
  ) {
    blockers.push("A completed passing check suite is required; resolve interrupted runs first");
  }
  return { ready: blockers.length === 0, blockers };
}
