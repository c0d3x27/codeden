import {
  type EventEnvelope,
  type NewEvent,
  ProjectPurgeRecord,
  type RawEventEnvelope,
} from "@codeden/contracts";
import { and, asc, eq, gt, inArray, isNull, max, or } from "drizzle-orm";
import type { Db } from "../db/client";
import { events } from "../db/schema";
import { DbProjectionReader, type Tx } from "./projection-db";
import { applyProjection } from "./projector";
import { filterPurgedEvent } from "./purge-scope";
import type { ProjectionReader } from "./reducer/types";

type Listener = (events: RawEventEnvelope[]) => void;

/**
 * Append-only event log (§6). `append` writes events, their projections and any derived
 * domain events in one transaction, then notifies subscribers (the UI WebSocket hub) after
 * commit. Listeners must not append synchronously (defer with `queueMicrotask`), so every
 * listener sees batches in seq order.
 */
export class EventStore {
  private readonly listeners = new Set<Listener>();

  constructor(private readonly db: Db) {}

  /** The only retained purge metadata is an opaque identity fence. */
  purgeRecord(projectId: string): ProjectPurgeRecord | undefined {
    return this.purgeRecords().find((record) => record.projectId === projectId);
  }

  sessionPurged(sessionId: string): boolean {
    return this.purgeRecords().some((record) => record.sessionIds.includes(sessionId));
  }

  private purgeRecords(): ProjectPurgeRecord[] {
    const records = new Map<string, ProjectPurgeRecord>();
    const rows = this.db
      .select({ payload: events.payload })
      .from(events)
      .where(eq(events.type, "project.purge.updated"))
      .orderBy(asc(events.seq))
      .all();
    for (const row of rows) {
      const record = ProjectPurgeRecord.parse((row.payload as { purge: unknown }).purge);
      records.set(record.projectId, record);
    }
    return [...records.values()];
  }

  /** Highest seq in the log (0 when empty). */
  headSeq(): number {
    const row = this.db
      .select({ seq: max(events.seq) })
      .from(events)
      .get();
    return row?.seq ?? 0;
  }

  /**
   * Append events atomically. `extra` runs inside the same transaction (e.g. to advance a
   * runner's acked seq), so either everything is stored or nothing is.
   */
  append(newEvents: NewEvent[], extra?: (tx: Tx) => void): RawEventEnvelope[] {
    if (newEvents.length === 0 && !extra) return [];
    return this.transact(() => newEvents, extra);
  }

  /**
   * Like `append`, but the events are computed inside the transaction from the current
   * projections (for changes that depend on state, e.g. provider process lifecycle).
   */
  appendFrom(
    build: (reader: ProjectionReader) => NewEvent[],
    extra?: (tx: Tx) => void,
  ): RawEventEnvelope[] {
    return this.appendSteps([build], extra);
  }

  /**
   * Several `appendFrom` builds in one transaction (and one commit), in order: each build sees
   * the projections as the builds before it left them.
   */
  appendSteps(
    builds: ((reader: ProjectionReader) => NewEvent[])[],
    extra?: (tx: Tx) => void,
  ): RawEventEnvelope[] {
    if (builds.length === 0 && !extra) return [];
    const ts = new Date().toISOString();
    const stored = this.db.transaction((tx) => {
      const out: RawEventEnvelope[] = [];
      const reader = new DbProjectionReader(tx);
      for (const build of builds) {
        const filter = this.purgeFilter();
        for (const event of build(reader)) insertAndProject(tx, event, ts, out, filter);
      }
      extra?.(tx);
      return out;
    });
    this.notify(stored);
    return stored;
  }

  /** Events with `seq > afterSeq`, oldest first. Session filter keeps global events too. */
  listAfter(afterSeq: number, limit = 1000, sessionIds?: string[]): RawEventEnvelope[] {
    const sessionFilter =
      sessionIds && sessionIds.length > 0
        ? or(isNull(events.sessionId), inArray(events.sessionId, sessionIds))
        : undefined;
    return this.db
      .select()
      .from(events)
      .where(and(gt(events.seq, afterSeq), sessionFilter))
      .orderBy(asc(events.seq))
      .limit(limit)
      .all();
  }

  /** Subscribe to committed events; returns an unsubscribe function. */
  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private transact(build: (tx: Tx) => NewEvent[], extra?: (tx: Tx) => void): RawEventEnvelope[] {
    const ts = new Date().toISOString();
    const stored = this.db.transaction((tx) => {
      const out: RawEventEnvelope[] = [];
      const filter = this.purgeFilter();
      for (const event of build(tx)) insertAndProject(tx, event, ts, out, filter);
      extra?.(tx);
      return out;
    });
    this.notify(stored);
    return stored;
  }

  private purgeFilter(): (event: NewEvent) => NewEvent | null {
    const fences = this.purgeRecords();
    return (event: NewEvent) => {
      let current: NewEvent | null = event;
      for (const fence of fences) {
        if (!current) break;
        current = filterPurgedEvent(current, fence);
      }
      return current;
    };
  }

  private notify(stored: RawEventEnvelope[]): void {
    if (stored.length > 0) for (const listener of this.listeners) listener(stored);
  }
}

function insertAndProject(
  tx: Tx,
  candidate: NewEvent,
  ts: string,
  out: RawEventEnvelope[],
  filter: (event: NewEvent) => NewEvent | null,
): void {
  const event = filter(candidate);
  if (!event) return;
  const row = tx
    .insert(events)
    .values({ sessionId: event.sessionId, type: event.type, payload: event.payload, ts })
    .returning({ seq: events.seq })
    .get();
  const envelope = { ...event, seq: row.seq, ts } as EventEnvelope;
  out.push(envelope);
  for (const derived of applyProjection(tx, envelope)) {
    insertAndProject(tx, derived, ts, out, filter);
  }
}
