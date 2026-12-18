import "./support/offline-box";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CODEDEN_VERSION,
  defaultSettings,
  FACTORY_STARTER,
  type FactoryItem,
  HOME_RUNNER_ID,
  type Project,
  type RunnerPool,
  type RunnerRecord,
} from "@codeden/contracts";
import type { WSContext } from "hono/ws";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Database, openDatabase } from "../src/db/client";
import { factoryItems } from "../src/db/schema-factory";
import { listRunnerRecords } from "../src/events/runner-projection";
import { EventStore } from "../src/events/store";
import { BoxTransfer } from "../src/execution/box-transfer";
import { RunnerLimits } from "../src/execution/limits";
import { chooseSlot } from "../src/execution/runner-pools";
import { type SandboxHub, SandboxService } from "../src/execution/sandboxes";
import { UpstashBackend } from "../src/execution/upstash";
import { TerminalBridge } from "../src/realtime/terminals";
import { RunnerHub } from "../src/runner/hub";
import { BrowserService } from "../src/services/browser/browser-service";
import { type RunnerPort, type RunnerRouter, runnerUnavailable } from "../src/services/runner-port";
import { SessionRepo } from "../src/services/sessions/repo";
import { sampleSession } from "./helpers";
import { removeTree } from "./support/remove-tree";

let dir: string;
let database: Database;
let store: EventStore;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "codeden-runners-"));
  database = openDatabase(join(dir, "codeden.db"));
  store = new EventStore(database.db);
});

afterEach(async () => {
  database.close();
  await removeTree(dir);
});

const ts = "2026-11-13T10:00:00.000Z";
const record = (over: Partial<RunnerRecord>): RunnerRecord => ({
  id: HOME_RUNNER_ID,
  backend: "local",
  home: true,
  runnerId: null,
  sandboxRef: null,
  projectId: null,
  sessionId: null,
  state: "starting",
  version: null,
  imageVersion: null,
  createdAt: ts,
  lastSeenAt: null,
  lastError: null,
  ...over,
});

const connected = (id: string | undefined, runnerId: string) =>
  store.append([
    {
      type: "runner.connected",
      sessionId: null,
      payload: { ...(id ? { id } : {}), runnerId, version: "1.0.0", protocolVersion: 1 },
    },
  ]);

const createSession = (id: string, runnerId: string | null) =>
  store.append([
    {
      type: "session.created",
      sessionId: id,
      payload: { session: { ...sampleSession, id, runnerId } },
    },
  ]);

it("keeps a changed Box and reconciles a lost delete acknowledgement from a verified backup", async () => {
  const repo = new SessionRepo(database.db, store);
  const box = new UpstashBackend(dir, "dummy");
  vi.spyOn(box, "list").mockResolvedValue([]);
  const runner = record({
    id: "box",
    backend: "upstash-box",
    home: false,
    sandboxRef: "source",
    runnerId: "runner",
    sessionId: "task",
    state: "connected",
  });
  store.append([{ type: "runner.registered", sessionId: null, payload: { runner } }]);
  createSession("task", "runner");
  repo.update("task", (s) => ({ ...s, status: "stopped", workspace: { backend: "upstash-box" } }));
  const saved = {
    backup: { digest: "3".repeat(64), refs: "4".repeat(64), bytes: 128 },
    recovery: { branch: "task", head: "a".repeat(40), tree: "b".repeat(40), index: "c".repeat(40) },
  };
  vi.spyOn(box.recovery, "save").mockResolvedValue(saved);
  vi.spyOn(box.recovery, "check")
    .mockRejectedValueOnce(new Error("changed"))
    .mockResolvedValue(undefined);
  const verify = vi.spyOn(box.recovery, "verify").mockResolvedValue(undefined);
  const remove = vi.spyOn(box, "remove").mockImplementation(async () => {
    expect(repo.get("task").workspace).toMatchObject({ ...saved, releasing: true });
    throw new Error("lost reply");
  });
  vi.spyOn(box, "state").mockResolvedValueOnce("running").mockResolvedValue(null);
  const hub = {
    forRunnerId: () => ({ isConnected: () => true, request: async () => ({ busy: false }) }),
    remove: async () => {},
  } as unknown as SandboxHub;
  const transfer = new BoxTransfer({ db: database.db, hub, box, fake: true }, new RunnerLimits());
  const release = () =>
    repo.exclusive(["task"], () =>
      transfer.release(
        repo,
        repo.get("task"),
        () => false,
        async () => {},
      ),
    );
  await expect(release()).rejects.toThrow("changed");
  expect(remove).not.toHaveBeenCalled();
  await transfer.reconcile(repo, repo.get("task"));
  expect(repo.get("task").runnerId).toBe("runner");
  await expect(release()).rejects.toThrow("lost reply");
  await transfer.reconcile(repo, repo.get("task"));
  expect(verify).toHaveBeenCalledOnce();
  expect(remove).toHaveBeenCalledOnce();
  expect(repo.get("task")).toMatchObject({
    runnerId: null,
    worktreeRemovedAt: expect.any(String),
    workspace: { ...saved, releasing: false },
  });
});

it("returns a verified checkout once, fences stale owners and keeps subscription billing across reload", async () => {
  const repo = new SessionRepo(database.db, store);
  const box = new UpstashBackend(dir, "unused");
  const scope: RunnerPool = {
    provider: sampleSession.provider,
    repository: "org/site",
    since: ts,
    purpose: "personal",
    identity: "subscription",
    phase: "leased",
  };
  const runner = record({
    id: "slot",
    home: false,
    projectId: "project",
    backend: "upstash-box",
    imageVersion: CODEDEN_VERSION,
    runnerId: "journal",
    sessionId: "task",
    pool: scope,
    state: "connected",
    sandboxRef: "source",
  });
  store.append([{ type: "runner.registered", sessionId: null, payload: { runner } }]);
  createSession("task", "journal");
  repo.update("task", (s) => ({
    ...s,
    status: "stopped",
    projectId: "project",
    boxIdentity: "subscription",
    workspace: { backend: "upstash-box" },
  }));
  const saved = {
    backup: { digest: "1".repeat(64), refs: "2".repeat(64), bytes: 10 },
    recovery: { branch: "task", head: "1".repeat(40), tree: "2".repeat(40), index: "3".repeat(40) },
  };
  vi.spyOn(box, "list").mockResolvedValue([]);
  vi.spyOn(box.recovery, "save").mockResolvedValue(saved);
  vi.spyOn(box.recovery, "check").mockResolvedValue();
  const park = vi.spyOn(box.recovery, "park").mockImplementation(async () => {
    expect(repo.get("task").workspace).toMatchObject({
      ...saved,
      releasing: true,
      returning: true,
    });
  });
  const remove = vi.spyOn(box, "remove");
  vi.spyOn(box, "stop").mockResolvedValue();
  const hub = {
    forRunnerId: () => ({ isConnected: () => true, request: async () => ({ busy: false }) }),
    remove: async () => {},
    client: () => undefined,
  } as unknown as SandboxHub;
  const service = new SandboxService({
    store,
    db: database.db,
    hub,
    box,
    fake: false,
    settings: () => ({ ...defaultSettings().worktrees, poolSize: 1 }),
  });
  const old = repo.get("task");
  const release = () =>
    repo.exclusive(["task"], () =>
      service.transfer.release(
        repo,
        old,
        () => false,
        async () => {},
        true,
        true,
      ),
    );
  await release();
  await expect(release()).rejects.toThrow(/owned/);
  expect(park).toHaveBeenCalledOnce();
  expect(remove).not.toHaveBeenCalled();
  expect(repo.get("task")).toMatchObject({
    runnerId: null,
    boxIdentity: "subscription",
    workspace: { ...saved, returning: false, releasing: false },
  });
  const records = listRunnerRecords(database.db);
  const pick = (group: RunnerPool) => chooseSlot(records, "project", group, new Set());
  expect(pick(scope)?.sessionId).toBeNull();
  expect(pick({ ...scope, purpose: "factory" })).toBeUndefined();
  expect(pick({ ...scope, provider: "other" })).toBeUndefined();
  expect(pick({ ...scope, repository: "org/other" })).toBeUndefined();
  expect(pick({ ...scope, identity: "delegated" })).toBeUndefined();
  expect(chooseSlot(records, "project", scope, new Set(["slot"]))).toBeUndefined();
  expect(chooseSlot(records, "other", scope, new Set())).toBeUndefined();
  await expect(
    service.accounts.act(repo, { action: "disconnect", recordId: "slot", sessionId: "task" }),
  ).rejects.toThrow(/unavailable/);
  // A failed resume never starts a replacement or hands a questionable disk to the next task.
  vi.spyOn(box, "state").mockResolvedValue("exited");
  vi.spyOn(box, "start").mockRejectedValue(new Error("offline"));
  const provision = vi.fn();
  await expect(
    service.pools.allocate(old, { id: "project" } as Project, scope, provision),
  ).rejects.toThrow(/held/);
  expect(listRunnerRecords(database.db)[0]?.pool?.phase).toBe("held");
  await expect(
    service.pools.allocate(old, { id: "project" } as Project, scope, provision),
  ).rejects.toThrow(/in use or held/);
  expect(provision).not.toHaveBeenCalled();
});
it("isolates factory credentials and checks issue trust before reusing any disk", () => {
  const project = { id: "site", kind: "github", github: { owner: "Org", repo: "Site" } } as Project;
  const policy = {
    ...defaultSettings().worktrees,
    personalBoxProjects: ["site"],
    factoryBoxProjects: ["site"],
    poolSize: 1,
    maxRetained: 1,
  };
  const service = new SandboxService({
    store,
    db: database.db,
    hub: {} as SandboxHub,
    box: new UpstashBackend(dir, "unused"),
    fake: false,
    settings: () => policy,
  });
  const manual = { ...sampleSession, provider: "codex", projectId: project.id };
  const issue = { number: 17, url: "https://github.com/Org/Site/issues/17" };
  const builder = { ...manual, startedBy: FACTORY_STARTER, workKey: "issue:17", issue };
  const pool = service.pools;
  expect(pool.scope(manual, project, true)).toMatchObject({
    purpose: "personal",
    identity: "subscription",
  });
  expect(pool.scope({ ...manual, issue }, project, true)).toBeUndefined();
  expect(pool.scope(builder, project, true)).toBeUndefined();
  const row = {
    id: "work",
    projectId: project.id,
    workKey: builder.workKey,
    stage: "building",
    createdAt: ts,
    updatedAt: ts,
  };
  for (const trust of ["untrusted", "admitted", "trusted"] as const) {
    const item = { ...row, issue, trust } as FactoryItem;
    database.db
      .insert(factoryItems)
      .values({ ...row, item })
      .onConflictDoUpdate({ target: factoryItems.id, set: { item } })
      .run();
    if (trust !== "trusted") expect(pool.scope(builder, project, true)).toBeUndefined();
  }
  for (const workKey of [
    "factory:scout",
    "factory:lens:ui",
    "factory:review:17",
    "factory:integrate:17",
  ])
    expect(pool.scope({ ...builder, workKey }, project, true)).toBeUndefined();
  const scope = pool.scope(builder, project, true);
  expect(scope).toMatchObject({
    purpose: "factory",
    identity: "delegated",
    repository: "org/site",
  });
  if (!scope) throw new Error("missing pool");
  const runner = record({
    id: "build",
    home: false,
    projectId: "site",
    backend: "upstash-box",
    imageVersion: CODEDEN_VERSION,
    runnerId: "journal",
    pool: { ...scope, phase: "ready" },
    state: "paused",
    sandboxRef: "source",
  });
  store.append([{ type: "runner.registered", sessionId: null, payload: { runner } }]);
  service.limits.record(runner.id, runner.backend, false);
  expect(pool.capacity(project, runner.backend, "codex", true)).toEqual({ warm: true });
  expect(pool.capacity(project, runner.backend, "codex", false).reason).toMatch(/Retained/);
  expect(pool.capacity(project, runner.backend, "other", true).reason).toMatch(/Retained/);
});
describe("runners projection", () => {
  it("follows a runner through registered, connected, disconnected and deleted", () => {
    const sandbox = record({ id: "rn-1", backend: "docker", home: false, sandboxRef: "c1" });
    store.append([{ type: "runner.registered", sessionId: null, payload: { runner: sandbox } }]);
    connected("rn-1", "r-1");
    let [row] = listRunnerRecords(database.db);
    expect(row).toMatchObject({
      id: "rn-1",
      state: "connected",
      runnerId: "r-1",
      version: "1.0.0",
    });
    expect(row?.lastSeenAt).not.toBeNull();

    store.append([
      {
        type: "runner.disconnected",
        sessionId: null,
        payload: { id: "rn-1", runnerId: "r-1", reason: "connection closed" },
      },
    ]);
    [row] = listRunnerRecords(database.db);
    expect(row).toMatchObject({ state: "disconnected", lastError: "connection closed" });

    store.append([{ type: "runner.deleted", sessionId: null, payload: { id: "rn-1" } }]);
    [row] = listRunnerRecords(database.db);
    expect(row).toMatchObject({ state: "deleted", sandboxRef: "c1", runnerId: "r-1" });
  });

  it("applies runner events without a record id (older logs) to the home runner", () => {
    store.append([{ type: "runner.registered", sessionId: null, payload: { runner: record({}) } }]);
    connected(undefined, "r-home");
    expect(listRunnerRecords(database.db)).toMatchObject([
      { id: HOME_RUNNER_ID, home: true, state: "connected", runnerId: "r-home" },
    ]);
  });

  it("registers a runner only when it is new, deleted or changed (not on every restart)", async () => {
    const spec = {
      id: "rn-1",
      backend: "docker",
      dir,
      lockFile: join(dir, "none.json"),
      launch: null,
    } as const;
    const registered = () =>
      store.listAfter(0, 1_000).filter((e) => e.type === "runner.registered").length;
    const first = new RunnerHub({ db: database.db, store });
    first.add(spec);
    expect(registered()).toBe(1);
    // A server restart adds the same runner again.
    new RunnerHub({ db: database.db, store }).add(spec);
    expect(registered()).toBe(1);
    new RunnerHub({ db: database.db, store }).add({ ...spec, sandboxRef: "c2" });
    expect(registered()).toBe(2);
    await first.remove("rn-1", { deleted: true });
    new RunnerHub({ db: database.db, store }).add({ ...spec, sandboxRef: "c2" });
    expect(registered()).toBe(3);
    expect(listRunnerRecords(database.db)[0]).toMatchObject({
      state: "starting",
      sandboxRef: "c2",
    });
  });
});

describe("RunnerHub routing", () => {
  function hub() {
    const runners = new RunnerHub({ db: database.db, store });
    const lock = join(dir, "none.json");
    runners.add({
      id: HOME_RUNNER_ID,
      backend: "local",
      home: true,
      dir,
      lockFile: lock,
      launch: null,
    });
    runners.add({ id: "rn-1", backend: "docker", dir, lockFile: lock, launch: null });
    connected(HOME_RUNNER_ID, "r-home");
    connected("rn-1", "r-1");
    return runners;
  }

  it("routes by sessions.runnerId, and to the home runner when there is none or no record has it", () => {
    const runners = hub();
    createSession("unplaced", null);
    createSession("legacy", "r-from-a-reset-journal");
    createSession("at-home", "r-home");
    createSession("on-1", "r-1");
    for (const id of ["unplaced", "legacy", "at-home", "missing-session"]) {
      expect(runners.forSession(id)).toBe(runners.home());
    }
    const port = runners.forSession("on-1");
    expect(port).not.toBe(runners.home());
    expect(port.describe?.()).toBe("Runner rn-1 (docker, runner r-1)");
    expect(runners.forRunnerId("r-1")).toBe(port);
    expect(runners.list().map((r) => r.id)).toEqual([HOME_RUNNER_ID, "rn-1"]);
  });

  it("fails commands for a session whose runner is not connected, naming that runner", async () => {
    const runners = hub();
    createSession("on-1", "r-1");
    const live = runners.forSession("on-1");
    // The live client's errors name the runner's journal id, as the record's do.
    await expect(live.request({ name: "runner.status" })).rejects.toMatchObject({
      code: "runner_unavailable",
      message: "Runner rn-1 (docker, runner r-1) is not connected",
    });
    expect(runnerUnavailable(live).message).toBe(
      "Runner rn-1 (docker, runner r-1) is not connected",
    );
    await runners.remove("rn-1", { deleted: true });
    const gone = runners.forSession("on-1");
    expect(gone).not.toBe(runners.home());
    await expect(gone.request({ name: "runner.status" })).rejects.toMatchObject({
      code: "runner_unavailable",
      message: "Runner rn-1 (docker, runner r-1) is not available (deleted)",
    });
  });
});

/** A runner port that records the command names it was sent. */
function recording(tag: string, calls: string[]): RunnerPort {
  return {
    isConnected: () => true,
    runnerId: () => tag,
    providers: () => [],
    mcpProxyUrl: () => null,
    waitForConnection: async () => true,
    request: (async (command: { name: string }) => {
      calls.push(`${tag}:${command.name}`);
      if (command.name === "pty.open") return { pid: 1 };
      if (command.name === "browser.tabs.list") return { tabs: [], engine: "runner" };
      return {};
    }) as RunnerPort["request"],
  };
}

describe("terminal and browser routing", () => {
  const calls: string[] = [];
  const home = recording("home", calls);
  const remote = recording("rn-1", calls);
  const runners: RunnerRouter = {
    home: () => home,
    forSession: (id) => (id === "on-1" ? remote : home),
    forRunnerId: () => home,
  };
  const tick = () => new Promise((r) => setTimeout(r, 0));

  beforeEach(() => {
    calls.length = 0;
  });

  it("opens a session's terminal on its runner and keeps talking to that runner", async () => {
    const bridge = new TerminalBridge({ runner: home, runners, cwdFor: () => dir });
    const sent: string[] = [];
    const ws = { send: (d: string) => sent.push(d), close: () => {} } as unknown as WSContext;
    const events = bridge.handlers({ sessionId: "on-1", cols: 80, rows: 24 });
    events.onOpen?.(new Event("open"), ws);
    await tick();
    events.onMessage?.(
      new MessageEvent("message", { data: JSON.stringify({ type: "input", data: "ls\r" }) }),
      ws,
    );
    await tick();
    const plain = bridge.handlers({ cols: 80, rows: 24 });
    plain.onOpen?.(new Event("open"), ws);
    await tick();
    expect(calls).toEqual(["rn-1:pty.open", "rn-1:pty.input", "home:pty.open"]);
  });

  it("sends a session's browser commands to its runner", async () => {
    const repo = { get: () => sampleSession, find: () => ({ session: sampleSession }) };
    const browser = new BrowserService({
      runner: home,
      runners,
      repo: repo as unknown as SessionRepo,
    });
    await browser.tabs("on-1");
    await browser.tabs("other");
    expect(calls).toEqual(["rn-1:browser.tabs.list", "home:browser.tabs.list"]);
  });
});
