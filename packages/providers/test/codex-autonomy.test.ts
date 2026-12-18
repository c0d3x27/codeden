import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentEvent, SessionOptions } from "@codeden/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { CodexSession } from "../src/codex/session";
import { FakeProvider } from "../src/fake/adapter";
import type { FakeSession } from "../src/fake/session";
import { osTempRoots } from "../src/policy/paths";

const base: SessionOptions = {
  sessionId: "s1",
  role: "agent",
  cwd: tmpdir(),
  autonomy: "auto",
  mcpServers: [],
  additionalDirectories: [],
  planMode: false,
};

const fakeCodex = {
  kind: "node-script" as const,
  path: process.execPath,
  script: join(import.meta.dirname, "fixtures", "fake-codex", "app-server.mjs"),
};

type Logged = { method: string; params: Record<string, unknown> };
const requests = (file: string): Logged[] =>
  existsSync(file)
    ? readFileSync(file, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
    : [];

const sessions: CodexSession[] = [];
afterEach(async () => {
  await Promise.all(sessions.splice(0).map((s) => s.close()));
  delete process.env.FAKE_CODEX_LOG;
});

/** A started Codex session on the fake app-server, its request log and a way to run a turn. */
async function loggedSession(opts: Partial<SessionOptions> = {}) {
  const log = join(mkdtempSync(join(tmpdir(), "codeden-codex-autonomy-")), "requests.log");
  process.env.FAKE_CODEX_LOG = log;
  const session = new CodexSession({ ...base, ...opts }, { executable: fakeCodex });
  sessions.push(session);
  let completed = 0;
  void (async () => {
    for await (const e of session.events as AsyncIterable<AgentEvent>) {
      if (e.type === "turn.completed") completed++;
    }
  })();
  const turn = async (text: string) => {
    const target = completed + 1;
    await session.send({ text, attachments: [] });
    const deadline = Date.now() + 5000;
    while (completed < target) {
      if (Date.now() > deadline) throw new Error(`turn "${text}" did not complete`);
      await new Promise((r) => setTimeout(r, 10));
    }
  };
  await session.start();
  const turnStarts = () => requests(log).filter((r) => r.method === "turn/start");
  return { session, log, turn, turnStarts };
}

const workspaceWrite = (networkAccess: boolean) => ({
  type: "workspaceWrite",
  writableRoots: [...osTempRoots()],
  networkAccess,
  excludeTmpdirEnvVar: false,
  excludeSlashTmp: false,
});

describe("Codex turn policy", () => {
  // Codex can open a thread with another sandbox than asked (#654): each turn sets it again.
  const cases: {
    level: string;
    opts: Partial<SessionOptions>;
    approvalPolicy: string;
    sandboxPolicy: object;
  }[] = [
    {
      level: "auto",
      opts: { autonomy: "auto" },
      approvalPolicy: "on-request",
      sandboxPolicy: workspaceWrite(false),
    },
    {
      level: "full",
      opts: { autonomy: "full" },
      approvalPolicy: "on-request",
      sandboxPolicy: workspaceWrite(true),
    },
    {
      level: "full on a read-only session",
      opts: { autonomy: "full", readOnly: true },
      approvalPolicy: "never",
      sandboxPolicy: { type: "readOnly", networkAccess: false },
    },
  ];
  it.each(cases)(
    "sets the policy for $level on every turn/start, not only after a change",
    async ({ opts, approvalPolicy, sandboxPolicy }) => {
      const { turn, turnStarts } = await loggedSession(opts);
      await turn("first");
      await turn("second");
      const turns = turnStarts();
      expect(turns).toHaveLength(2);
      for (const t of turns) expect(t.params).toMatchObject({ approvalPolicy, sandboxPolicy });
    },
  );
});

describe("Codex autonomy changes", () => {
  it("carries the new speed, approval and sandbox policy on the next turn/start", async () => {
    const { log, session, turn, turnStarts } = await loggedSession({ speed: "fast" });
    const start = requests(log).find((r) => r.method === "thread/start");
    expect(start?.params).toMatchObject({
      approvalPolicy: "on-request",
      sandbox: "workspace-write",
    });
    const config = (start?.params.config ?? {}) as Record<string, unknown>;
    expect(config["sandbox_workspace_write.writable_roots"]).toEqual([...osTempRoots()]);

    await turn("first");
    await session.setAutonomy("full");
    await session.configure({ speed: "standard" });
    await turn("second");
    await session.configure({ speed: null });
    await turn("third");
    await session.setAutonomy("supervised");
    await turn("fourth");

    const turns = turnStarts();
    expect(turns.map((t) => t.params.serviceTierForTurn)).toEqual([
      "priority",
      "default",
      undefined,
      undefined,
    ]);
    expect(turns.map((t) => t.params.approvalPolicy)).toEqual([
      "on-request",
      "on-request",
      "on-request",
      "untrusted",
    ]);
    expect(turns[0]?.params.sandboxPolicy).toEqual(workspaceWrite(false));
    expect(turns[1]?.params.sandboxPolicy).toEqual(workspaceWrite(true));
    expect(turns[3]?.params.sandboxPolicy).toMatchObject({
      type: "workspaceWrite",
      writableRoots: [],
      networkAccess: false,
    });
  });
});

describe("Fake autonomy changes", () => {
  it("skips the scripted command approval once the session is on full", async () => {
    const session = (await new FakeProvider().openSession(base)) as FakeSession;
    const events: AgentEvent[] = [];
    void (async () => {
      for await (const e of session.events) events.push(e);
    })();
    await session.setAutonomy("full");
    expect(session.autonomy).toBe("full");
    await session.send({ text: "go [approval]", attachments: [] });
    const deadline = Date.now() + 5000;
    while (!events.some((e) => e.type === "turn.completed")) {
      if (Date.now() > deadline) throw new Error("turn did not complete");
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(
      events.some((e) => e.type === "item.started" && e.item.kind === "approval_request"),
    ).toBe(false);
    await session.close();
  });
});
