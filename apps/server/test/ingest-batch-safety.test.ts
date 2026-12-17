import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentEvent, RunnerEvent, RunnerEventMessage } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Database, openDatabase } from "../src/db/client";
import { runnerState } from "../src/db/schema";
import { ingestRunnerEvent, lastAckedSeq, runnerEventToNewEvents } from "../src/events/ingest";
import { ingestRunnerEvents } from "../src/events/ingest-batch";
import type { ProjectionReader } from "../src/events/reducer/types";
import { EventStore } from "../src/events/store";
import { waitUntil } from "./support/harness";
import { removeTree } from "./support/remove-tree";
import { safetyDb, snapshot } from "./support/safety-db";

/**
 * Data safety of storing runner events together (#599), on a real SQLite database: a batch is
 * stored whole, in arrival order, with the projections storing each event on its own gives;
 * a batch that fails anywhere leaves no event, no projection and no ack position behind; and
 * the journal's replay from the stored ack position then stores each event exactly once.
 * Failures are real SQLite errors, raised by a trigger while the batch's transaction runs.
 * `runner-client-safety.test.ts` covers the client: its acks, its fallback and a runner let go.
 */

let dir: string;
const open: Database[] = [];

function fresh() {
  const db = safetyDb(join(dir, `codeden-${open.length}.db`));
  open.push(db.database);
  return db;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "codeden-ingest-safety-"));
});

afterEach(async () => {
  for (const database of open.splice(0)) database.close();
  await removeTree(dir);
});

const TS = "2026-11-07T10:00:00.000Z";
const RUNNER = "r1";
const msg = (seq: number, event: RunnerEvent): RunnerEventMessage => ({
  type: "event",
  seq,
  ts: TS,
  event,
});
const agent = (sessionId: string, event: AgentEvent): RunnerEvent => ({
  kind: "agent",
  sessionId,
  event,
});
const scoped = { threadId: "t", turnId: "u" };
const started = (s: string, id: string) =>
  agent(s, {
    type: "item.started",
    ...scoped,
    item: { id, kind: "assistant_message", status: "in_progress", text: "" },
  });
const delta = (s: string, id: string, text: string) =>
  agent(s, { type: "item.delta", ...scoped, itemId: id, delta: { type: "text", text } });
const completed = (s: string, id: string, text: string) =>
  agent(s, {
    type: "item.completed",
    ...scoped,
    item: { id, kind: "assistant_message", status: "completed", text },
  });

/** Two sessions streaming at once, with every other kind of event among the deltas. */
function burst(): RunnerEventMessage[] {
  const events: RunnerEvent[] = [
    agent("s1", { type: "thread.started", thread: { id: "t" } }),
    agent("s2", { type: "thread.started", thread: { id: "t" } }),
    agent("s1", { type: "turn.started", ...scoped }),
    started("s1", "a"),
    started("s2", "b"),
    delta("s1", "a", "one "),
    delta("s2", "b", "uno "),
    delta("s1", "a", "two "),
    { kind: "workspace.setup", sessionId: "s2", command: "pnpm i", status: "running" },
    delta("s2", "b", "dos "),
    { kind: "pty.exited", ptyId: "p1", exitCode: 0 },
    delta("s1", "a", "POISON "),
    delta("s1", "a", "three"),
    completed("s1", "a", "one two POISON three"),
    {
      kind: "checkpoint.created",
      sessionId: "s1",
      index: 1,
      ref: "refs/codeden/s1/1",
      commit: "c0ffee",
      turnId: "u",
    },
    agent("s1", { type: "turn.completed", ...scoped }),
    delta("s2", "b", "tres"),
    { kind: "runner.draining", reason: "upgrade" },
    completed("s2", "b", "uno dos tres"),
  ];
  return events.map((event, i) => msg(i + 1, event));
}

/** The stored server events, as `type@session` (deltas with their text), oldest first. */
const log = (store: EventStore) =>
  store
    .listAfter(0, 10_000)
    .filter((e) => e.type !== "session.created")
    .map((e) => {
      const text = (e.payload as { delta?: { text?: string } }).delta?.text;
      return `${e.type}@${e.sessionId ?? "-"}${text === undefined ? "" : `:${text}`}`;
    });

/** The SQLite error behind what `fn` threw (the query builder wraps it). */
function failure(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    const cause = (error as { cause?: unknown }).cause;
    return cause instanceof Error ? cause.message : String(error);
  }
  return "no error";
}

/** Projections only: the log differs by design (deltas that arrive together are merged). */
const PROJECTIONS_ONLY = ["events", "sqlite_sequence"];

describe("storing runner events together", () => {
  it("stores a mixed batch whole, in arrival order, with the projections of one at a time", () => {
    const one = fresh();
    for (const m of burst()) ingestRunnerEvent(one.database.db, one.store, RUNNER, m);
    const batch = fresh();
    const result = ingestRunnerEvents(batch.database.db, batch.store, RUNNER, burst());

    expect(result.ackSeq).toBe(19);
    expect(lastAckedSeq(batch.database.db, RUNNER)).toBe(19);
    expect(snapshot(batch.database, PROJECTIONS_ONLY)).toEqual(
      snapshot(one.database, PROJECTIONS_ONLY),
    );
    // The log: every event in arrival order; a session's deltas for one item are merged (at the
    // first one's place) until another event of that session, or of no session, comes between.
    expect(log(batch.store)).toEqual([
      "agent.thread.started@s1",
      "session.updated@s1",
      "agent.thread.started@s2",
      "session.updated@s2",
      "agent.turn.started@s1",
      "agent.item.started@s1",
      "agent.item.started@s2",
      "agent.item.delta@s1:one two ",
      "agent.item.delta@s2:uno ",
      "session.setup@s2",
      "agent.item.delta@s2:dos ",
      "pty.exited@-",
      "agent.item.delta@s1:POISON three",
      "agent.item.completed@s1",
      "checkpoint.created@s1",
      "agent.turn.completed@s1",
      "session.updated@s1",
      "agent.item.delta@s2:tres",
      "runner.draining@-",
      "agent.item.completed@s2",
    ]);
    // Without the merging, the same log as one at a time.
    const unmerged = log(one.store).filter((e) => !e.startsWith("agent.item.delta"));
    expect(log(batch.store).filter((e) => !e.startsWith("agent.item.delta"))).toEqual(unmerged);
  });

  // The batch's sixth stored event fails, after five others and their projections were
  // written; or the ack position's write fails, after every event of the batch was written.
  for (const [table, marker] of [
    ["events", "POISON"],
    ["items", "POISON"],
    ["runner_state", RUNNER],
  ] as const) {
    it(`leaves no event, projection or ack position of a batch that fails partway (${table})`, () => {
      const { database, store, failOn } = fresh();
      const events = burst();
      ingestRunnerEvents(database.db, store, RUNNER, events.slice(0, 5));
      const before = snapshot(database);
      failOn(table, marker);
      expect(failure(() => ingestRunnerEvents(database.db, store, RUNNER, events.slice(5)))).toBe(
        "injected failure",
      );
      expect(snapshot(database)).toEqual(before);
      expect(lastAckedSeq(database.db, RUNNER)).toBe(5);
    });
  }

  it("rolls back every earlier build and the ack position when a later build throws", () => {
    const { database, store } = fresh();
    const events = burst();
    ingestRunnerEvents(database.db, store, RUNNER, events.slice(0, 5));
    const before = snapshot(database);
    // appendSteps itself, as ingestRunnerEvents calls it: builds that each project an event,
    // the third throwing (not a SQLite error), and the ack position written last.
    const project = (m: RunnerEventMessage) => (reader: ProjectionReader) =>
      runnerEventToNewEvents(reader, m, RUNNER);
    let acked = false;
    expect(() =>
      store.appendSteps(
        [
          project(events[5] as RunnerEventMessage),
          project(events[6] as RunnerEventMessage),
          () => {
            throw new Error("build failed");
          },
          project(events[7] as RunnerEventMessage),
        ],
        (tx) => {
          acked = true;
          tx.insert(runnerState)
            .values({ runnerId: RUNNER, lastAckedSeq: 8, updatedAt: TS })
            .onConflictDoUpdate({ target: runnerState.runnerId, set: { lastAckedSeq: 8 } })
            .run();
        },
      ),
    ).toThrow("build failed");
    expect(acked).toBe(false);
    expect(snapshot(database)).toEqual(before);
    // The same with the ack position's write the one that throws, after every build.
    expect(() =>
      store.appendSteps([project(events[5] as RunnerEventMessage)], (tx) => {
        tx.insert(runnerState)
          .values({ runnerId: RUNNER, lastAckedSeq: 6, updatedAt: TS })
          .onConflictDoUpdate({ target: runnerState.runnerId, set: { lastAckedSeq: 6 } })
          .run();
        throw new Error("ack failed");
      }),
    ).toThrow("ack failed");
    expect(snapshot(database)).toEqual(before);
    expect(lastAckedSeq(database.db, RUNNER)).toBe(5);
  });

  it("stores the journal's replay after a failed batch exactly once, in order", () => {
    const clean = fresh();
    ingestRunnerEvents(clean.database.db, clean.store, RUNNER, burst().slice(0, 5));
    ingestRunnerEvents(clean.database.db, clean.store, RUNNER, burst().slice(5));

    const { database, store, failOn } = fresh();
    const events = burst();
    ingestRunnerEvents(database.db, store, RUNNER, events.slice(0, 5));
    failOn("items", "POISON");
    expect(failure(() => ingestRunnerEvents(database.db, store, RUNNER, events.slice(5)))).toBe(
      "injected failure",
    );
    // The runner replays everything after the stored position; a replay that also carries
    // events stored before (a reconnect racing an ack) stores those no second time.
    const acked = lastAckedSeq(database.db, RUNNER);
    ingestRunnerEvents(
      database.db,
      store,
      RUNNER,
      events.filter((m) => m.seq > acked),
    );
    ingestRunnerEvents(database.db, store, RUNNER, events);
    expect(lastAckedSeq(database.db, RUNNER)).toBe(19);
    expect(log(store)).toEqual(log(clean.store));
    expect(snapshot(database)).toEqual(snapshot(clean.database));
  });

  it("loses nothing acked when the process dies in the middle of a batch", async () => {
    const clean = fresh();
    ingestRunnerEvents(clean.database.db, clean.store, RUNNER, burst().slice(0, 5));
    ingestRunnerEvents(clean.database.db, clean.store, RUNNER, burst().slice(5));

    const crashed = fresh();
    const dbFile = join(dir, `codeden-${open.length - 1}.db`);
    ingestRunnerEvents(crashed.database.db, crashed.store, RUNNER, burst().slice(0, 5));
    const before = snapshot(crashed.database);
    crashed.database.close();

    // A server process stores the rest as one batch and is killed inside its transaction,
    // with five events and their projections written.
    const ready = join(dir, "ready");
    const eventsFile = join(dir, "events.json");
    writeFileSync(eventsFile, JSON.stringify(burst().slice(5)));
    const writer = join(import.meta.dirname, "fixtures", "batch-crash-writer.ts");
    const child = spawn(
      process.execPath,
      ["--import", "tsx", writer, dbFile, ready, eventsFile, "POISON"],
      { stdio: ["ignore", "ignore", "inherit"], windowsHide: true },
    );
    const exited = new Promise((resolve) => child.once("exit", resolve));
    try {
      await waitUntil(() => existsSync(ready), 30_000);
    } finally {
      child.kill("SIGKILL");
      await exited;
    }

    // Reopened: SQLite dropped the uncommitted batch, ack position and all.
    const database = openDatabase(dbFile);
    open.push(database);
    expect(database.client.prepare("PRAGMA integrity_check").get()).toEqual({
      integrity_check: "ok",
    });
    expect(snapshot(database)).toEqual(before);
    // The journal replays everything after the stored position: each event stored once.
    const store = new EventStore(database.db);
    const acked = lastAckedSeq(database.db, RUNNER);
    expect(acked).toBe(5);
    ingestRunnerEvents(
      database.db,
      store,
      RUNNER,
      burst().filter((m) => m.seq > acked),
    );
    expect(log(store)).toEqual(log(clean.store));
    expect(snapshot(database)).toEqual(snapshot(clean.database));
  }, 60_000); // a process with the TypeScript loader starts slowly on a busy machine
});
