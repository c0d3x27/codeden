import type { ProjectPurgeScope } from "@codeden/contracts";
import { type Column, eq, inArray, or } from "drizzle-orm";
import * as schema from "../../db/schema";
import type { Tx } from "../../events/projection-db";
import { filterPurgedEvent } from "../../events/purge-scope";

/** Deliberately erase owned projections and their source events in one SQLite transaction. */
export function eraseProjectData(tx: Tx, scope: ProjectPurgeScope) {
  const project = (column: Column) => eq(column, scope.projectId);
  const session = (column: Column) => inArray(column, scope.sessionIds);
  const automation = (column: Column) => inArray(column, scope.automationIds);
  const owned = (p: Column, s: Column) => or(project(p), session(s));
  // Search triggers remove the corresponding FTS rows.
  tx.delete(schema.itemSearch).where(session(schema.itemSearch.sessionId)).run();
  tx.delete(schema.items).where(session(schema.items.sessionId)).run();
  tx.delete(schema.turns).where(session(schema.turns.sessionId)).run();
  tx.delete(schema.threads).where(session(schema.threads.sessionId)).run();
  tx.delete(schema.checkpoints).where(session(schema.checkpoints.sessionId)).run();
  tx.delete(schema.queuedMessages).where(session(schema.queuedMessages.sessionId)).run();
  tx.delete(schema.mcpTokens)
    .where(owned(schema.mcpTokens.projectId, schema.mcpTokens.sessionId))
    .run();
  tx.delete(schema.rateLimitWindows).where(session(schema.rateLimitWindows.sessionId)).run();
  tx.delete(schema.usageLedger)
    .where(owned(schema.usageLedger.projectId, schema.usageLedger.sessionId))
    .run();
  tx.delete(schema.artifacts)
    .where(owned(schema.artifacts.projectId, schema.artifacts.sessionId))
    .run();
  tx.delete(schema.inboxItems)
    .where(owned(schema.inboxItems.projectId, schema.inboxItems.sessionId))
    .run();
  tx.delete(schema.notices).where(owned(schema.notices.projectId, schema.notices.sessionId)).run();
  tx.delete(schema.conflicts).where(project(schema.conflicts.projectId)).run();
  tx.delete(schema.automationRuns)
    .where(
      or(
        owned(schema.automationRuns.projectId, schema.automationRuns.sessionId),
        automation(schema.automationRuns.automationId),
      ),
    )
    .run();
  tx.delete(schema.automationSchedules)
    .where(
      or(
        project(schema.automationSchedules.projectId),
        automation(schema.automationSchedules.automationId),
      ),
    )
    .run();
  tx.delete(schema.automationProjects).where(project(schema.automationProjects.projectId)).run();
  tx.delete(schema.automations).where(automation(schema.automations.id)).run();
  tx.delete(schema.githubIssues).where(project(schema.githubIssues.projectId)).run();
  tx.delete(schema.githubPrs).where(project(schema.githubPrs.projectId)).run();
  tx.delete(schema.githubSyncState).where(project(schema.githubSyncState.projectId)).run();
  tx.delete(schema.factoryLoops).where(project(schema.factoryLoops.projectId)).run();
  tx.delete(schema.factoryItems).where(project(schema.factoryItems.projectId)).run();
  tx.delete(schema.factoryDigests).where(project(schema.factoryDigests.projectId)).run();
  tx.delete(schema.factoryItemSteps).where(project(schema.factoryItemSteps.projectId)).run();
  tx.delete(schema.factoryLessons).where(project(schema.factoryLessons.projectId)).run();
  tx.delete(schema.sessions).where(project(schema.sessions.projectId)).run();
  tx.delete(schema.projects).where(project(schema.projects.id)).run();

  const rows = tx.select().from(schema.events).all();
  const removed: number[] = [];
  for (const row of rows) {
    if (row.type === "project.purge.updated") {
      const purge = (row.payload as { purge?: ProjectPurgeScope & { state?: string } }).purge;
      if (purge?.projectId === scope.projectId && purge.state === "pending") {
        removed.push(row.seq);
        continue;
      }
    }
    const kept = filterPurgedEvent(row, scope);
    if (!kept) removed.push(row.seq);
    else if (kept !== row) {
      tx.update(schema.events)
        .set({ payload: kept.payload })
        .where(eq(schema.events.seq, row.seq))
        .run();
    }
  }
  for (let i = 0; i < removed.length; i += 500) {
    tx.delete(schema.events)
      .where(inArray(schema.events.seq, removed.slice(i, i + 500)))
      .run();
  }
}
