import { once } from "node:events";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import {
  CODEDEN_VERSION,
  encodeLinkFrame,
  LinkFrameDecoder,
  RUNNER_PROTOCOL_VERSION,
  type RunnerEvent,
  type RunnerEventMessage,
  type RunnerWelcome,
} from "@codeden/contracts";
import { asc } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Database } from "../src/db/client";
import { items } from "../src/db/schema";
import { lastAckedSeq } from "../src/events/ingest";
import type { EventStore } from "../src/events/store";
import { RunnerClient } from "../src/runner/client";
import { INTAKE_MAX_BATCH } from "../src/runner/event-intake";
import type { LinkProcess } from "../src/runner/transport-exec";
import { waitUntil } from "./support/harness";
import { removeTree } from "./support/remove-tree";
import { safetyDb, snapshot } from "./support/safety-db";

/**
 * Data safety of `RunnerClient`'s batched event intake (#599) against a scripted runner that
 * keeps a journal the way the runner does: an ack covers every seq up to it, and `resume`
 * replays everything after the acked position. Every ack must cover only events already
 * committed, a batch that fails stores nothing and is not acked, and what was not stored
 * reaches the database exactly once through the replay, also when the connection is let go
 * for not answering (#703) while events wait to be stored.
 */

const TS = "2026-11-07T10:00:00.000Z";
const RUNNER_ID = "r-safety";

interface Link {
  /** Write messages in one chunk; resolves once the client has read it. */
  write: (messages: unknown[]) => Promise<void>;
  ended: () => boolean;
}

/** The scripted runner: its journal outlives connections, as the runner's file does. */
interface JournalRunner {
  /** Journal these events and send them over the newest link in one chunk. */
  emit: (events: RunnerEvent[], link?: Link) => Promise<void>;
  links: Link[];
  /** Every ack received: the link it came on, its seq and the stored position at the time. */
  acks: { link: number; seq: number; stored: number }[];
  /** Seqs still journaled (not acked). */
  unacked: () => number[];
}

let dir: string;
let database: Database;
let store: EventStore;
let failOn: ReturnType<typeof safetyDb>["failOn"];
let client: RunnerClient | undefined;
let runner: ReturnType<typeof journalRunner>;
let logLines: string[];
let onLog: ((line: string) => void) | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "codeden-client-safety-"));
  ({ database, store, failOn } = safetyDb(join(dir, "codeden.db")));
  runner = journalRunner();
  logLines = [];
  onLog = undefined;
});

afterEach(async () => {
  await client?.stop();
  client = undefined;
  database.close();
  await removeTree(dir);
});

function welcome(): RunnerWelcome {
  return {
    type: "welcome",
    protocolVersion: RUNNER_PROTOCOL_VERSION,
    runnerId: RUNNER_ID,
    runnerVersion: CODEDEN_VERSION,
    pid: process.pid,
    startedAt: TS,
    capabilities: { pty: true, browser: true, git: true, mcpProxy: false },
    providers: [],
    sessions: [],
    journal: { lastSeq: 0, unacked: 0 },
    draining: false,
  };
}

function journalRunner(): JournalRunner & { start: () => LinkProcess } {
  const journal: RunnerEventMessage[] = [];
  let lastSeq = 0;
  let ackedSeq = 0;
  const ack = (seq: number) => {
    ackedSeq = Math.max(ackedSeq, Math.min(seq, lastSeq));
    while (journal[0] && journal[0].seq <= ackedSeq) journal.shift();
  };
  const runner: JournalRunner & { start: () => LinkProcess } = {
    links: [],
    acks: [],
    unacked: () => journal.map((m) => m.seq),
    emit: async (events, link = runner.links.at(-1)) => {
      const msgs = events.map((event): RunnerEventMessage => {
        lastSeq += 1;
        return { type: "event", seq: lastSeq, ts: TS, event };
      });
      journal.push(...msgs);
      await link?.write(msgs);
    },
    start: () => {
      const index = runner.links.length;
      const stdin = new PassThrough();
      const stdout = new PassThrough();
      const decoder = new LinkFrameDecoder();
      const exitListeners: Array<(code: number | null) => void> = [];
      let exited = false;
      const exit = () => {
        if (exited) return;
        exited = true;
        for (const listener of exitListeners.splice(0)) listener(0);
      };
      const send = (messages: unknown[]) =>
        stdout.write(messages.map((m) => encodeLinkFrame(m)).join(""));
      runner.links.push({
        write: async (messages) => {
          if (exited) return;
          const read = once(stdout, "data");
          send(messages);
          await read; // the client's own `data` listener came first
        },
        ended: () => exited,
      });
      stdin.on("data", (chunk: Buffer) => {
        for (const msg of decoder.push(chunk) as {
          type: string;
          seq?: number;
          lastAckedSeq?: number;
        }[]) {
          if (msg.type === "hello") send([welcome()]);
          if (msg.type === "resume" && msg.lastAckedSeq !== undefined) {
            ack(msg.lastAckedSeq);
            if (journal.length > 0) send([...journal]);
          }
          if (msg.type === "ack" && msg.seq !== undefined) {
            runner.acks.push({
              link: index,
              seq: msg.seq,
              stored: lastAckedSeq(database.db, RUNNER_ID),
            });
            ack(msg.seq);
          }
        }
      });
      stdin.on("finish", exit);
      return {
        stdin,
        stdout,
        stderr: null,
        kill: exit,
        onExit: (listener) => {
          if (exited) listener(0);
          else exitListeners.push(listener);
        },
      };
    },
  };
  return runner;
}

async function connect(): Promise<RunnerClient> {
  const c = new RunnerClient({
    home: dir,
    lockFile: join(dir, "runner.json"),
    launch: null,
    db: database.db,
    store,
    link: { kind: "exec", start: () => runner.start() },
    log: (line) => {
      logLines.push(line);
      onLog?.(line);
    },
  });
  client = c;
  await c.start();
  return c;
}

const scoped = { threadId: "t", turnId: "u" };
const started = (sessionId: string, id: string): RunnerEvent => ({
  kind: "agent",
  sessionId,
  event: {
    type: "item.started",
    ...scoped,
    item: { id, kind: "assistant_message", status: "in_progress", text: "" },
  },
});
const delta = (sessionId: string, id: string, text: string): RunnerEvent => ({
  kind: "agent",
  sessionId,
  event: { type: "item.delta", ...scoped, itemId: id, delta: { type: "text", text } },
});

/** Each item's text, by session and position. */
const transcript = () =>
  database.db
    .select()
    .from(items)
    .orderBy(asc(items.sessionId), asc(items.position))
    .all()
    .map((row) => `${row.sessionId}/${row.id}: ${(row.data as { text?: string }).text}`);

/** The stored log of server events, as `type@session`. */
const types = () =>
  store
    .listAfter(0, 10_000)
    .map((e) => `${e.type}@${e.sessionId ?? "-"}`)
    .filter((t) => !t.startsWith("session.created"));

/** Every ack covered only committed events: the stored position had reached it already. */
function expectAcksAfterCommit(): void {
  expect(runner.acks.length).toBeGreaterThan(0);
  for (const ack of runner.acks) expect(ack.stored).toBeGreaterThanOrEqual(ack.seq);
}

describe("RunnerClient storing events together, when storing fails", () => {
  it("acks a batch only after its commit, and a failed batch not at all", async () => {
    await connect();
    await runner.emit([started("s1", "a"), started("s2", "b"), delta("s1", "a", "one ")]);
    await waitUntil(() => runner.acks.length === 1, 15_000);

    // The whole next batch fails: its first write already, so the one-at-a-time fallback
    // fails on its first event too.
    const before = snapshot(database);
    let atFailure: ReturnType<typeof snapshot> | undefined;
    onLog = (line) => {
      if (line.includes("together failed")) atFailure = snapshot(database);
    };
    failOn("events", "POISON", 2);
    await runner.emit([
      delta("s1", "a", "POISON "),
      delta("s2", "b", "uno "),
      delta("s1", "a", "two"),
    ]);
    await waitUntil(() => runner.unacked().length === 0, 15_000);

    // When the batch failed, nothing of it was left: no event, no projection, no ack position.
    expect(atFailure).toEqual(before);
    // Nothing of it was acked on the connection it came on: the runner replayed it all.
    expect(runner.acks.filter((a) => a.link === 0).map((a) => a.seq)).toEqual([3]);
    expect(runner.acks.filter((a) => a.link === 1).map((a) => a.seq)).toEqual([6]);
    expectAcksAfterCommit();
    expect(transcript()).toEqual(["s1/a: one POISON two", "s2/b: uno "]);
    expect(lastAckedSeq(database.db, RUNNER_ID)).toBe(6);
  });

  it("never acks past an event the one-at-a-time fallback could not store", async () => {
    await connect();
    await runner.emit([started("s1", "a")]);
    await waitUntil(() => runner.acks.length === 1, 15_000);

    // The batch fails, then its fourth event fails on its own too (a transient failure: it
    // stores on the replay). The three before it are stored and acked one at a time; the
    // fifth must not be: an ack covers every seq up to it, so the fourth would be lost.
    failOn("items", "POISON", 2);
    await runner.emit([
      delta("s1", "a", "one "),
      delta("s1", "a", "two "),
      started("s2", "b"),
      delta("s1", "a", "POISON "),
      delta("s1", "a", "three"),
    ]);
    await waitUntil(() => runner.unacked().length === 0, 15_000);

    expectAcksAfterCommit();
    expect(runner.acks.filter((a) => a.link === 0).map((a) => a.seq)).toEqual([1, 2, 3, 4]);
    expect(runner.acks.filter((a) => a.link === 1).map((a) => a.seq)).toEqual([6]);
    expect(transcript()).toEqual(["s1/a: one two POISON three", "s2/b: "]);
    // Each event stored once: two deltas alone, then the replayed two merged into one.
    expect(types().filter((t) => t.startsWith("agent.item.delta"))).toHaveLength(3);
    expect(logLines.some((l) => l.includes("failed to store event 5"))).toBe(true);
  });

  it("stores and acks none of the batches still queued behind an event that failed", async () => {
    await connect();
    await runner.emit([started("s1", "a")]);
    await waitUntil(() => runner.acks.length === 1, 15_000);

    // More than two batches' worth in one read. The first batch and then its tenth event
    // fail; the batches queued behind it must not be stored (that would move the stored ack
    // position past the failed event) nor acked: the runner replays them all.
    const count = INTAKE_MAX_BATCH * 2 + 10;
    const pieces = Array.from({ length: count }, (_, i) => (i === 9 ? "POISON " : `${i} `));
    failOn("items", "POISON", 2);
    await runner.emit(pieces.map((p) => delta("s1", "a", p)));
    await waitUntil(() => runner.unacked().length === 0, 15_000);

    expectAcksAfterCommit();
    // Nine deltas stored one at a time on the first connection, the rest from the replay.
    expect(runner.acks.filter((a) => a.link === 0).map((a) => a.seq)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10,
    ]);
    expect(runner.acks.filter((a) => a.link === 0 && a.seq > 10)).toEqual([]);
    expect(transcript()).toEqual([`s1/a: ${pieces.join("")}`]);
    expect(lastAckedSeq(database.db, RUNNER_ID)).toBe(count + 1);
  });

  it("stores what a connection let go for not answering brought before, and nothing after", async () => {
    const c = await connect();
    await runner.emit([started("s1", "a")]);
    await waitUntil(() => runner.acks.length === 1, 15_000);

    // A burst is read but still waits for its batch when the watchdog lets the connection go
    // (#703; called directly here, as its timer would).
    const old = runner.links[0];
    await runner.emit([delta("s1", "a", "one "), delta("s1", "a", "two ")]);
    expect(transcript()).toEqual(["s1/a: "]);
    const inner = c as unknown as {
      transport: unknown;
      unresponsive: (transport: unknown, why: "silent" | "stuck") => void;
    };
    inner.unresponsive(inner.transport, "silent");
    // The old connection still brings an event: too late, neither stored nor acked.
    const late = old && runner.emit([delta("s1", "a", "three")], old);

    // What came before was stored before the disconnect was recorded, the late event not.
    expect(transcript()).toEqual(["s1/a: one two "]);
    expect(types().slice(-2)).toEqual(["agent.item.delta@s1", "runner.disconnected@-"]);
    await late;
    expect(transcript()).toEqual(["s1/a: one two "]);

    // The runner that takes over the journal replays the late event to the new connection,
    // which stores it once. Every ack came after its commit.
    await waitUntil(() => runner.unacked().length === 0, 15_000);
    expectAcksAfterCommit();
    expect(runner.acks.map((a) => [a.link, a.seq])).toEqual([
      [0, 1],
      [0, 3],
      [1, 4],
    ]);
    expect(transcript()).toEqual(["s1/a: one two three"]);
    expect(types()).toEqual([
      "runner.connected@-",
      "agent.item.started@s1",
      "agent.item.delta@s1",
      "runner.disconnected@-",
      "runner.connected@-",
      "agent.item.delta@s1",
    ]);
  });
});
