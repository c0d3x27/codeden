import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isFactoryMode } from "@codeden/contracts";
import { and, desc, eq, sql } from "drizzle-orm";
import type { Db } from "../../db/client";
import { events } from "../../db/schema";
import { factoryLoops } from "../../db/schema-factory";
import type { EventStore } from "../../events/store";
import { ServiceError } from "../errors";
import type { ProjectService } from "../projects/project-service";

/** Relative path of a project's PM notes. */
export const NOTES_PATH = ".codeden/notes.md";
const MAX_BYTES = 200_000;

/**
 * Native factory notes live in the project-owned event ledger, outside Git, from the moment a
 * project is prepared for the factory: a notes file would leave the base checkout dirty.
 * Existing notes seed the first append without modifying the original file.
 * Once migrated, keep reading the ledger across mode changes. Other projects
 * retain their existing file-based behavior.
 */
export class ProjectNotes {
  constructor(
    private readonly projects: ProjectService,
    private readonly db: Db,
    private readonly store: EventStore,
  ) {}

  private saved(projectId: string): string | undefined {
    const row = this.db
      .select({ payload: events.payload })
      .from(events)
      .where(
        and(
          eq(events.type, "project.notes.updated"),
          sql`json_extract(${events.payload}, '$.projectId') = ${projectId}`,
        ),
      )
      .orderBy(desc(events.seq))
      .get();
    return (row?.payload as { content: string } | undefined)?.content;
  }

  private onboarding(projectId: string): boolean {
    const row = this.db
      .select({ loop: factoryLoops.loop })
      .from(factoryLoops)
      .where(eq(factoryLoops.projectId, projectId))
      .get();
    return isFactoryMode(row?.loop.onboarding?.targetMode ?? "assisted");
  }

  path(projectId: string): string {
    return join(this.projects.get(projectId).path, NOTES_PATH);
  }

  read(projectId: string): string {
    const file = this.path(projectId);
    return this.saved(projectId) ?? (existsSync(file) ? readFileSync(file, "utf8") : "");
  }

  /** Replace the notes or append a section; returns the new content. */
  write(projectId: string, content: string, mode: "replace" | "append"): string {
    this.projects.assertNotPurging(projectId);
    const project = this.projects.get(projectId);
    const saved = this.saved(projectId);
    const native =
      saved !== undefined ||
      (project.kind === "local" &&
        project.isGitRepo &&
        (isFactoryMode(project.autonomyMode) || this.onboarding(projectId)));
    const current = mode === "append" ? this.read(projectId) : "";
    const next =
      mode === "append" && current.trim()
        ? `${current.replace(/\s*$/, "")}\n\n${content.trim()}\n`
        : `${content.trim()}\n`;
    if (Buffer.byteLength(next, "utf8") > MAX_BYTES) {
      throw new ServiceError(413, "notes_too_large", "Project notes are limited to 200 KB");
    }
    if (native) {
      this.store.append([
        { type: "project.notes.updated", sessionId: null, payload: { projectId, content: next } },
      ]);
      return next;
    }
    const file = this.path(projectId);
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, next, "utf8");
    renameSync(tmp, file);
    return next;
  }
}
