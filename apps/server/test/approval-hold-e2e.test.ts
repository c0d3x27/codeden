import { join } from "node:path";
import { AutomationRun, type InboxItem, RunAutomationResponse } from "@codeden/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type RunningServer, startServer } from "../src";
import { HOLD_INBOX_PREFIX, ON_HOLD_DENIAL } from "../src/services/sessions/unwatched-approvals";
import { type Harness, startHarness, TOKEN, waitUntil } from "./support/harness";

/**
 * Unattended approval holds against a real server and runner (Fake provider): an automation's
 * session asks, nobody answers, it goes on hold; retries are refused at once; other work runs;
 * the hold survives a server restart and lifts when the user resolves it. Nothing is approved.
 */
const WAIT_MS = 1_500;

describe("approval hold, real server and runner", () => {
  let h: Harness;
  let server: RunningServer;
  const api = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${server.url}/api${path}`, {
      method,
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as unknown };
  };
  const inbox = async () =>
    (
      await Promise.all(
        ["open", "resolved", "dismissed"].map(
          async (s) => (await api("GET", `/inbox?status=${s}`)).body as InboxItem[],
        ),
      )
    ).flat();
  const approvalsOf = async (sessionId: string) =>
    (await inbox()).filter((i) => i.kind === "approval" && i.sessionId === sessionId);
  const status = async (id: string) =>
    ((await api("GET", `/sessions/${id}`)).body as { session: { status: string } }).session.status;
  const say = (id: string, text: string) =>
    api("POST", `/sessions/${id}/messages`, { input: { text } });

  let held = "";

  beforeAll(async () => {
    h = await startHarness({
      unwatchedApprovals: { waitMs: WAIT_MS },
      github: { sync: false },
      automations: { rescanMs: 0 },
    });
    server = h.server;
  });
  afterAll(async () => {
    await h?.close();
  });

  it("puts an automation's session on hold when nobody answers, visibly, without approving", async () => {
    const created = await api("POST", "/automations", {
      projectId: h.projectId,
      name: "Unattended worker",
      trigger: { type: "manual" },
      action: { type: "start_session", prompt: "[approval] synthetic step", provider: "fake" },
      workKey: "automation:hold-e2e",
      enabled: true,
    });
    expect(created.status).toBe(201);
    const automationId = (created.body as { automation: { id: string } }).automation.id;
    const run = RunAutomationResponse.parse(
      (await api("POST", `/automations/${automationId}/run`, { projectId: h.projectId })).body,
    );
    expect(run.status).toBe("started");
    const runs = AutomationRun.array().parse(
      (await api("GET", `/automations/runs?automationId=${automationId}`)).body,
    );
    held = runs[0]?.sessionId ?? "";
    expect(held).not.toBe("");

    // Waits for the user first, then is denied by policy and the session goes on hold.
    await waitUntil(async () => ((await approvalsOf(held)).length ? true : undefined));
    const notice = await waitUntil(async () =>
      (await inbox()).find((i) => i.id === `${HOLD_INBOX_PREFIX}${held}` && i.status === "open"),
    );
    expect(notice).toMatchObject({ priority: "high", notify: "needs_you", sessionId: held });
    const [first] = await approvalsOf(held);
    expect(first?.status).toBe("resolved");
    expect(JSON.stringify(first?.resolution)).not.toMatch(/allow_once|allow_session/);
    await waitUntil(async () => ((await status(held)) === "idle" ? true : undefined));

    // One worker for the run: no duplicate session was started.
    const sessions = (await api("GET", `/sessions?projectId=${h.projectId}`)).body as {
      automationRunId: string | null;
    }[];
    expect(sessions.filter((s) => s.automationRunId === runs[0]?.id)).toHaveLength(1);
  });

  it("refuses the held session's retry at once instead of waiting again", async () => {
    const started = Date.now();
    await say(held, "[approval] retry the same step");
    await waitUntil(async () =>
      (await approvalsOf(held)).length === 2 && (await status(held)) === "idle" ? true : undefined,
    );
    expect(Date.now() - started).toBeLessThan(WAIT_MS * 4);
    const items = (
      (await api("GET", `/sessions/${held}`)).body as { items?: { kind: string; data?: unknown }[] }
    ).items;
    expect(JSON.stringify(items ?? [])).not.toContain('"decision":"allow');
    const all = await approvalsOf(held);
    expect(all.every((i) => i.status === "resolved")).toBe(true);
  });

  it("lets independent work carry on while one session is held", async () => {
    const other = await h.startFakeSession("independent work, no approval needed");
    expect(await status(other)).toBe("idle");
  });

  it("keeps the hold across a server restart, then lifts it when the user resolves it", async () => {
    await server.close();
    server = await startServer({
      port: 0,
      dataDir: join(h.home, "data"),
      token: TOKEN,
      enableFakeProvider: true,
      waitForRunner: true,
      secrets: "memory",
      checkSetupOnStart: false,
      userHome: h.home,
      unwatchedApprovals: { waitMs: WAIT_MS },
      github: { sync: false },
      automations: { rescanMs: 0 },
      runnerRequestTimeoutFloorMs: 90_000,
    });
    h.server = server;
    expect(server.services.unwatchedApprovals.isHeld(held)).toBe(true);
    await say(held, "[approval] after restart");
    await waitUntil(async () => ((await approvalsOf(held)).length === 3 ? true : undefined));
    await waitUntil(async () =>
      (await approvalsOf(held)).every((i) => i.status === "resolved") ? true : undefined,
    );
    // Refused at once by the restored hold, not after another wait.
    const latest = (await approvalsOf(held)).sort((a, b) =>
      b.createdAt.localeCompare(a.createdAt),
    )[0];
    expect(latest?.resolution).toMatchObject({ decision: "deny", decidedBy: "policy" });
    expect(Date.parse(latest?.resolvedAt ?? "") - Date.parse(latest?.createdAt ?? "")).toBeLessThan(
      WAIT_MS,
    );
    expect(ON_HOLD_DENIAL).toContain("on hold");

    // The user releases the hold: the next approval waits for them again.
    await waitUntil(async () => ((await status(held)) === "idle" ? true : undefined));
    const released = await api("POST", `/inbox/${HOLD_INBOX_PREFIX}${held}/resolve`, {
      status: "resolved",
    });
    expect(released.status).toBe(200);
    expect(server.services.unwatchedApprovals.isHeld(held)).toBe(false);
    await say(held, "[approval] after release");
    const fourth = await waitUntil(async () =>
      (await approvalsOf(held)).find((i) => i.status === "open"),
    );
    expect(fourth.status).toBe("open");
    // Nobody answers this one either: denied after the wait, and the session is held again.
    await waitUntil(
      async () =>
        (await inbox()).find((i) => i.id === `${HOLD_INBOX_PREFIX}${held}` && i.status === "open"),
      WAIT_MS * 20,
    );
    expect(
      (await approvalsOf(held)).every((i) => !JSON.stringify(i.resolution).includes("allow")),
    ).toBe(true);
  });
});
