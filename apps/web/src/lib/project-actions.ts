import type { Project, ProjectExecutionBackend, Snapshot } from "@codeden/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { toast } from "sonner";
import { useClient } from "./api";
import { moveWithinGroup, restoreOrder, withOrder, withPinned } from "./project-order";
import { snapshotKey } from "./queries";

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** A project's own defaults for new sessions (#261); see `setSessionDefaults`. */
export type ProjectSessionDefaults =
  | Pick<Project, "defaultProvider" | "defaultModel" | "defaultEffort" | "defaultSpeed">
  | Pick<Project, "autonomy">;

/**
 * Pin, unpin, reorder and archive projects (§13), set their defaults for new sessions, and turn
 * `CI=true` in their agent sessions on or off (§4.2). Other than archiving, changes apply to the snapshot at once and
 * are rolled back with a toast if the server rejects them; the server's event then confirms them.
 */
export function useProjectActions() {
  const client = useClient();
  const queryClient = useQueryClient();

  return useMemo(() => {
    const projects = () => queryClient.getQueryData<Snapshot>(snapshotKey)?.projects ?? [];
    const setProjects = (change: (list: Project[]) => Project[]) =>
      queryClient.setQueryData<Snapshot>(snapshotKey, (s) =>
        s ? { ...s, projects: change(s.projects) } : s,
      );

    async function optimistic(
      change: (list: Project[]) => Project[],
      save: () => Promise<unknown>,
      failure: string,
    ): Promise<boolean> {
      const before = projects();
      setProjects(change);
      try {
        await save();
        return true;
      } catch (error) {
        setProjects((list) => restoreOrder(list, before));
        toast.error(failure, { description: message(error) });
        return false;
      }
    }

    const reorder = (projectIds: string[]) =>
      optimistic(
        (list) => withOrder(list, projectIds),
        () => client.reorderProjects(projectIds),
        "Couldn't save the project order",
      );

    return {
      setPinned: (project: Project, pinned: boolean) =>
        optimistic(
          (list) => withPinned(list, project.id, pinned),
          () => client.updateProject(project.id, { pinned }),
          pinned ? `Couldn't pin ${project.name}` : `Couldn't unpin ${project.name}`,
        ),
      /**
       * The project's defaults for new sessions: provider, model and effort (set together, since
       * a model id belongs to its provider) and permissions. Null falls back to Settings.
       */
      setSessionDefaults: async (project: Project, patch: ProjectSessionDefaults) => {
        const set = (
          value: Partial<
            Pick<
              Project,
              "defaultProvider" | "defaultModel" | "defaultEffort" | "defaultSpeed" | "autonomy"
            >
          >,
        ) => setProjects((list) => list.map((p) => (p.id === project.id ? { ...p, ...value } : p)));
        set(patch);
        try {
          await client.updateProject(project.id, patch);
          return true;
        } catch (error) {
          const { defaultProvider, defaultModel, defaultEffort, defaultSpeed, autonomy } = project;
          set({ defaultProvider, defaultModel, defaultEffort, defaultSpeed, autonomy });
          toast.error(`Couldn't change ${project.name}'s session defaults`, {
            description: message(error),
          });
          return false;
        }
      },
      /**
       * The branch new sessions start from (`Project.defaultBranch`). Not optimistic: the server
       * checks the branch against the checkout first, so the stored value only changes once it
       * agrees. Returns the server's message when it refuses.
       */
      setDefaultBranch: async (
        project: Project,
        defaultBranch: string,
      ): Promise<{ ok: true } | { ok: false; error: string }> => {
        try {
          const saved = await client.updateProject(project.id, { defaultBranch });
          setProjects((list) =>
            list.map((p) =>
              p.id === project.id ? { ...p, defaultBranch: saved.defaultBranch } : p,
            ),
          );
          toast.success(`Default branch: ${saved.defaultBranch}`, {
            description: "New sessions start from it. Existing sessions keep their own base.",
          });
          return { ok: true };
        } catch (error) {
          toast.error(`Couldn't change ${project.name}'s default branch`, {
            description: message(error),
          });
          return { ok: false, error: message(error) };
        }
      },
      setAgentCiEnv: async (project: Project, agentCiEnv: boolean) => {
        const set = (value: boolean) =>
          setProjects((list) =>
            list.map((p) => (p.id === project.id ? { ...p, agentCiEnv: value } : p)),
          );
        set(agentCiEnv);
        try {
          await client.updateProject(project.id, { agentCiEnv });
          return true;
        } catch (error) {
          set(project.agentCiEnv);
          toast.error(`Couldn't change ${project.name}'s agent environment`, {
            description: message(error),
          });
          return false;
        }
      },
      /** Where the project's new agent sessions run (`Project.execution`); refused with a toast. */
      setExecutionBackend: async (project: Project, backend: ProjectExecutionBackend) => {
        const set = (value: ProjectExecutionBackend) =>
          setProjects((list) =>
            list.map((p) => (p.id === project.id ? { ...p, execution: { backend: value } } : p)),
          );
        set(backend);
        try {
          await client.updateProject(project.id, { execution: { backend } });
          return true;
        } catch (error) {
          set(project.execution?.backend ?? "local");
          toast.error(`Couldn't change where ${project.name}'s sessions run`, {
            description: message(error),
          });
          return false;
        }
      },
      /**
       * Archive a project: it leaves the list here once the server has archived it (the
       * `project.archived` event says the same). Adding its folder again restores it.
       */
      archive: async (project: Project) => {
        try {
          await client.archiveProject(project.id);
        } catch (error) {
          toast.error(`Couldn't archive ${project.name}`, { description: message(error) });
          return false;
        }
        setProjects((list) => list.filter((p) => p.id !== project.id));
        toast.success(`${project.name} archived`, {
          description: "Add its folder again to bring it back.",
        });
        return true;
      },
      /** Permanently delete project files only after the user types the project name. */
      deleteFolder: async (project: Project, confirmation: string) => {
        try {
          await client.deleteProjectFolder(project.id, confirmation);
        } catch (error) {
          toast.error(`Couldn't delete ${project.name}'s folder`, {
            description: message(error),
          });
          return false;
        }
        setProjects((list) => list.filter((p) => p.id !== project.id));
        toast.success(`${project.name} folder deleted`, {
          description: "The on-disk files were removed. CodeDen session history was archived.",
        });
        return true;
      },
      reorder,
      /** Move a project to position `to` within its group (pinned or not). */
      moveTo: async (projectId: string, to: number) => {
        const ids = moveWithinGroup(projects(), projectId, to);
        return ids ? reorder(ids) : false;
      },
    };
  }, [client, queryClient]);
}
