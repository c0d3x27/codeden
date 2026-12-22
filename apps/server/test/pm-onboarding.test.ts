import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  type CreateProjectResponse,
  type ProjectOnboarding,
  ThreadItemsPage,
} from "@codeden/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Harness, startHarness, waitUntil } from "./support/harness";

const TOOLS = [
  "inspect_project_setup",
  "save_project_vision",
  "save_project_config",
  "commit_project_setup",
  "apply_factory_defaults",
  "request_factory_activation",
];

describe("the project manager's onboarding tools", () => {
  let h: Harness;
  let projectId: string;
  let pmId: string;
  const call = async (name: string, args: unknown = {}) => {
    const result = await h.server.services.tools.call(name, args, {
      role: "pm",
      sessionId: pmId,
      projectId,
      caller: "mcp",
      signal: new AbortController().signal,
    });
    return { isError: result.isError, text: result.text };
  };

  beforeAll(async () => {
    h = await startHarness({ factory: { autoTick: false } });
    const path = join(h.home, "empty-app");
    mkdirSync(path);
    const git = (...args: string[]) => execFileSync("git", ["-C", path, ...args]);
    git("init", "-q", "-b", "main");
    git("config", "user.email", "test@example.com");
    git("config", "user.name", "Test");
    await h.api("PATCH", "/settings", {
      factory: { defaults: { mode: "dark_factory", dailyBudgetUsd: 10 } },
    });
    const created = await h.api("POST", "/projects", { source: { type: "local", path } });
    projectId = (created.body as CreateProjectResponse).project.id;
    const sent = await h.api("POST", `/orchestration/projects/${projectId}/pm/messages`, {
      input: { text: "Build a command line unit converter." },
    });
    pmId = (sent.body as { sessionId: string }).sessionId;
    // A new session is idle before its first turn too: wait for the user's message to land first.
    await waitUntil(async () => {
      const { session } = await h.detail(pmId);
      if (session.status !== "idle" || !session.rootThreadId) return undefined;
      const page = await h.api("GET", `/sessions/${pmId}/threads/${session.rootThreadId}/items`);
      const { items } = ThreadItemsPage.parse(page.body);
      return items.some((i) => i.item.kind === "user_message") ? true : undefined;
    });
  });

  afterAll(async () => {
    await h?.close();
  });

  it("are registered for a local Git project's PM and for nobody else", () => {
    const names = (role: "pm" | "agent" | "orchestrator") =>
      h.server.services.tools.list(role, { projectId, sessionId: pmId }).map((t) => t.name);
    expect(names("pm")).toEqual(expect.arrayContaining(TOOLS));
    for (const tool of TOOLS) {
      expect(names("agent")).not.toContain(tool);
      expect(names("orchestrator")).not.toContain(tool);
    }
  });

  it("prepare the project, report what is missing and can't activate it", async () => {
    expect(
      (await call("save_project_vision", { contents: "## Goals\n- Convert units" })).isError,
    ).toBe(false);
    expect((await call("save_project_config", { checks: ["npm test"] })).isError).toBe(false);
    expect((await call("commit_project_setup")).isError).toBe(false);
    // No local model is configured here, so the request names what is missing.
    const asked = JSON.parse((await call("request_factory_activation", { summary: "Go" })).text);
    expect(asked.requested).toBe(false);
    expect(asked.missing.length).toBeGreaterThan(0);
    const state = (await h.api("GET", `/projects/${projectId}/onboarding`))
      .body as ProjectOnboarding;
    expect(state).toMatchObject({
      targetMode: "dark_factory",
      ready: false,
      vision: { state: "committed" },
      config: { state: "committed" },
    });
    const refused = await h.api("POST", `/projects/${projectId}/onboarding/activate`, {
      fingerprint: state.fingerprint,
      confirmed: true,
    });
    expect(refused.status).toBe(409);
    expect(h.server.services.projects.get(projectId).autonomyMode).toBe("assisted");
  });

  it("change nothing in a turn the user didn't start", async () => {
    await h.server.services.orchestration.sendToRole(
      "pm",
      projectId,
      { text: "Automated notice", attachments: [] },
      "queue",
      "automation",
    );
    for (const [tool, args] of [
      ["save_project_vision", { contents: "## Goals\n- Something else" }],
      ["save_project_config", { checks: ["npm test"] }],
      ["commit_project_setup", {}],
      ["apply_factory_defaults", {}],
      ["request_factory_activation", { summary: "Go" }],
    ] as const) {
      expect((await call(tool, args)).isError, tool).toBe(true);
    }
    expect((await call("inspect_project_setup")).isError).toBe(false);
  });
});
