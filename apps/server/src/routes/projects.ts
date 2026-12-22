import {
  ActivateOnboardingRequest,
  ArchivedSessionsQuery,
  CreateProjectRequest,
  checksOf,
  DeleteProjectFolderRequest,
  type ProjectBranchesResponse,
  type ProjectChecksResponse,
  ProjectCommandsQuery,
  ProjectOnboarding,
  ProjectPurgeRequest,
  ReorderProjectsRequest,
  type SessionFileList,
  type SlashCommandList,
  UpdateProjectRequest,
} from "@codeden/contracts";
import { Hono } from "hono";
import { z } from "zod";
import type { AppServices } from "../services/container";
import { listFolderFiles } from "../services/files/session-files";
import { inspectProjectConfig } from "../services/projects/project-config";
import { archivedSessionsPage } from "../services/sessions/archived";
import { jsonBody, queryOf } from "./validate";

/**
 * `/api/projects`: add from a folder or clone, list, reorder, update (and pin), archive, and
 * re-detect the folder's git checkout and GitHub remote (`refresh`, `disconnect-github`).
 * `sessions/archived` pages through the project's archived sessions (the snapshot carries only
 * the recent ones).
 * `commands` and `files` feed the composer's `/` and `@` menus in the New session draft, before
 * the session and its worktree exist: they read the project folder. `checks` lists the project's
 * checks a new session would freeze, for "Keep going until checks pass" (§9 Project checks).
 */
export function projectRoutes(s: AppServices) {
  return new Hono()
    .get("/", queryOf(z.object({ archived: z.enum(["true", "false"]).optional() })), (c) =>
      c.json(s.projects.list({ includeArchived: c.req.valid("query").archived === "true" })),
    )
    .post("/", jsonBody(CreateProjectRequest), async (c) =>
      c.json(await s.projects.create(c.req.valid("json")), 201),
    )
    .put("/order", jsonBody(ReorderProjectsRequest), (c) =>
      c.json({ projects: s.projects.reorder(c.req.valid("json").projectIds) }),
    )
    .get("/:id", (c) => c.json(s.projects.get(c.req.param("id"))))
    .patch("/:id", jsonBody(UpdateProjectRequest), async (c) => {
      const patch = c.req.valid("json");
      // Docker must be there to switch a project to it (checked now, not cached).
      if (patch.execution) {
        await s.sandboxes.assertUsable(s.projects.get(c.req.param("id")), patch.execution.backend);
      }
      return c.json(await s.projects.updateChecked(c.req.param("id"), patch));
    })
    .get("/:id/branches", async (c) =>
      c.json<ProjectBranchesResponse>(await s.projects.branches(c.req.param("id"))),
    )
    .get("/:id/commands", queryOf(ProjectCommandsQuery), (c) =>
      c.json<SlashCommandList>(
        s.agentConfig.projectSlashCommands(c.req.param("id"), c.req.valid("query").provider),
      ),
    )
    .get("/:id/sessions/archived", queryOf(ArchivedSessionsQuery), (c) => {
      const project = s.projects.get(c.req.param("id"));
      return c.json(archivedSessionsPage(s.db, project.id, c.req.valid("query")));
    })
    .get("/:id/files", (c) =>
      c.json<SessionFileList>(
        listFolderFiles(s.projects.get(c.req.param("id")).path, s.paths.home),
      ),
    )
    .get("/:id/checks", (c) => {
      const { config, problems } = inspectProjectConfig(s.projects.get(c.req.param("id")).path);
      return c.json<ProjectChecksResponse>({ checks: checksOf(config), problems });
    })
    .get("/:id/onboarding", async (c) =>
      c.json(ProjectOnboarding.parse(await s.factory.onboarding.inspect(c.req.param("id")))),
    )
    .post("/:id/onboarding/activate", jsonBody(ActivateOnboardingRequest), async (c) =>
      c.json(await s.factory.activateOnboarding(c.req.param("id"), c.req.valid("json"))),
    )
    .post("/:id/refresh", async (c) => c.json(await s.redetector.refresh(c.req.param("id"))))
    .post("/:id/disconnect-github", async (c) =>
      c.json(await s.projects.disconnectGithub(c.req.param("id"))),
    )
    .get("/:id/purge", async (c) => c.json(await s.projectPurge.preview(c.req.param("id"))))
    .post("/:id/purge", jsonBody(ProjectPurgeRequest), async (c) => {
      const id = c.req.param("id");
      const request = c.req.valid("json");
      await s.factory.withProjectPurge(id, () => s.projectPurge.execute(id, request));
      return c.json({ ok: true as const });
    })
    .post("/:id/delete-folder", jsonBody(DeleteProjectFolderRequest), (c) => {
      s.projects.deleteFolder(c.req.param("id"), c.req.valid("json").confirmation, s.paths.home);
      return c.json({ ok: true as const });
    })
    .delete("/:id", (c) => {
      s.projects.archive(c.req.param("id"));
      return c.json({ ok: true as const });
    });
}
