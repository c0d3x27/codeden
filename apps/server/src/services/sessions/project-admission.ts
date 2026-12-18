import { conflict } from "../errors";

/** Process-local coordination between session planning and native merge admission. */
export class ProjectAdmission {
  private readonly exclusiveProjects = new Set<string>();
  private readonly planning = new Map<string, number>();

  isExclusive(projectId: string | null | undefined): boolean {
    return Boolean(projectId && this.exclusiveProjects.has(projectId));
  }

  assertOpen(projectId: string | null | undefined): void {
    if (this.isExclusive(projectId)) {
      throw conflict("A local merge holds project admission", "project_busy");
    }
  }

  async shared<T>(projectId: string | null | undefined, work: () => Promise<T>): Promise<T> {
    this.assertOpen(projectId);
    if (!projectId) return work();
    this.planning.set(projectId, (this.planning.get(projectId) ?? 0) + 1);
    try {
      return await work();
    } finally {
      const count = (this.planning.get(projectId) ?? 1) - 1;
      if (count) this.planning.set(projectId, count);
      else this.planning.delete(projectId);
    }
  }

  async exclusive<T>(projectId: string, work: () => Promise<T>): Promise<T> {
    this.assertOpen(projectId);
    if (this.planning.has(projectId)) {
      throw conflict("A session is being prepared", "project_busy");
    }
    this.exclusiveProjects.add(projectId);
    try {
      return await work();
    } finally {
      this.exclusiveProjects.delete(projectId);
    }
  }
}
