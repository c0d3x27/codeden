import type { Db } from "../../db/client";
import { conflict } from "../errors";

/** One in-process operation per project, shared by local check and merge services.
 * Durable intent records still fence interrupted operations after restart.
 * This is not a lock against session admission or external Git processes.
 */
const active = new WeakMap<Db, Set<string>>();

export async function withLocalOperation<T>(
  db: Db,
  projectId: string,
  work: () => Promise<T>,
): Promise<T> {
  let projects = active.get(db);
  if (!projects) {
    projects = new Set();
    active.set(db, projects);
  }
  if (projects.has(projectId)) {
    throw conflict("A local project operation is already in progress", "local_operation_running");
  }
  projects.add(projectId);
  try {
    return await work();
  } finally {
    projects.delete(projectId);
  }
}
