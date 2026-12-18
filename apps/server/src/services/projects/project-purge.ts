import type {
  ProjectPurgePreview,
  ProjectPurgeRecord,
  ProjectPurgeRequest,
} from "@codeden/contracts";
import { conflict, errorMessage } from "../errors";
import { withLocalOperation } from "../factory/local-operation";
import { deleteProjectFolder } from "./delete-project-folder";
import { eraseProjectData } from "./purge-data";
import { inspectPurgeTarget, removePurgeArtifacts, statIfPresent } from "./purge-files";
import { type PurgeDeps, projectTrash, purgeInventory } from "./purge-inventory";

/** Owner-only local project purge. No remote deletion or provider-owned history operation. */
export class ProjectPurgeService {
  constructor(private readonly deps: PurgeDeps) {}

  async preview(id: string): Promise<ProjectPurgePreview> {
    return (await purgeInventory(this.deps, id)).preview;
  }

  async execute(id: string, request: ProjectPurgeRequest): Promise<void> {
    return withLocalOperation(this.deps.db, id, async () => {
      const { preview, scope, prior, project } = await purgeInventory(this.deps, id);
      if (
        request.confirmation !== preview.confirmation ||
        request.fingerprint !== preview.fingerprint ||
        !request.processesStopped
      ) {
        throw conflict(
          "Review the current purge preview and type its exact confirmation",
          "project_purge_stale",
        );
      }
      if (preview.blockers.length) {
        throw conflict(preview.blockers.join("; "), "project_purge_blocked");
      }
      const { store, projects, paths, runner } = this.deps;
      // Preserve the registered path and identity until all disk operations succeed.
      if (!prior) {
        const purge: ProjectPurgeRecord = { ...scope, state: "pending", targets: preview.targets };
        store.append([
          { type: "project.archived", sessionId: null, payload: { projectId: id } },
          { type: "project.purge.updated", sessionId: null, payload: { purge } },
        ]);
      }
      try {
        for (const target of preview.targets.filter((t) => t.kind === "worktree")) {
          const checked = inspectPurgeTarget(target.path, "worktree", paths.worktrees);
          if (!checked || checked.target.identity !== target.identity) {
            throw conflict("Worktree changed during purge");
          }
          await runner.request(
            { name: "workspace.remove", repoPath: project.path, path: target.path, force: true },
            120_000,
          );
          if (statIfPresent(target.path)) throw conflict("Worktree removal was not verified");
        }
        // A managed removal can leave its data in runner trash. Never claim completion yet.
        if (projectTrash(paths, project.slug).length) {
          throw conflict("Project worktree trash has not been emptied by the runner");
        }
        // Reinventory after every asynchronous runner call. No newly created target is accepted.
        const current = await purgeInventory(this.deps, id);
        if (current.preview.blockers.length) throw conflict(current.preview.blockers.join("; "));
        if (
          current.preview.targets.some(
            (t) =>
              !preview.targets.some(
                (old) => old.path === t.path && old.identity === t.identity && old.kind === t.kind,
              ),
          )
        )
          throw conflict("Purge inventory changed");
        for (const target of current.preview.targets.filter((t) => t.kind === "artifacts")) {
          removePurgeArtifacts(target, paths.artifacts);
        }
        const folder = current.preview.targets.find((t) => t.kind === "project");
        if (folder) {
          const checked = inspectPurgeTarget(folder.path, "project");
          if (!checked || checked.target.identity !== folder.identity) {
            throw conflict("Project folder changed during purge");
          }
          deleteProjectFolder(folder.path, projects.folderGuard(id, paths.home));
        }
        // No await between the final absence check and the event/row transaction.
        if (preview.targets.some((t) => statIfPresent(t.path))) {
          throw conflict("A purge target remains on disk");
        }
        const purge: ProjectPurgeRecord = { ...scope, state: "complete" };
        store.append(
          [{ type: "project.purge.updated", sessionId: null, payload: { purge } }],
          (tx) => eraseProjectData(tx, scope),
        );
      } catch (error) {
        throw conflict(
          `Purge is fenced and may be partial. Review a new preview before retrying: ${errorMessage(error)}`,
          "project_purge_partial",
        );
      }
    });
  }
}
