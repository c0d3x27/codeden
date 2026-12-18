import type { LocalForgeActor, Project } from "@codeden/contracts";
import { and, eq } from "drizzle-orm";
import type { Db } from "../../db/client";
import { rowToProject } from "../../db/rows";
import { projects, sessions } from "../../db/schema";
import { conflict, forbidden, notFound } from "../errors";

/** Internal service guard; actors must be derived from authenticated context by callers. */
export function localProject(db: Db, id: string, write: boolean): Project {
  const row = db.select().from(projects).where(eq(projects.id, id)).get();
  if (!row) throw notFound("Project not found", "project_not_found");
  if (row.kind !== "local" || !row.isGitRepo) {
    throw conflict("Local forge requires a local Git project", "not_a_local_git_project");
  }
  if (write && row.archivedAt !== null) {
    throw conflict("This project is archived", "project_archived");
  }
  return rowToProject(row);
}

export function assertLocalActor(db: Db, projectId: string, actor: LocalForgeActor): Project {
  const project = localProject(db, projectId, true);
  if (actor.kind === "session") {
    const session = db
      .select()
      .from(sessions)
      .where(and(eq(sessions.id, actor.sessionId), eq(sessions.projectId, projectId)))
      .get();
    if (!session) throw forbidden("Session does not belong to this project", "wrong_project");
  }
  return project;
}
