import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Harness, startHarness, waitUntil } from "./support/harness";

describe("native PM issue tools", () => {
  let h: Harness;
  let pmId: string;
  const call = (name: string, args: unknown, projectId = h.projectId) =>
    h.server.services.tools.call(name, args, {
      role: "pm",
      sessionId: pmId,
      projectId,
      caller: "mcp",
      signal: new AbortController().signal,
    });

  beforeAll(async () => {
    h = await startHarness({ factory: { autoTick: false } });
  });

  afterAll(async () => {
    await h?.close();
  });

  it("files user-requested issues once with session provenance and no cross-project access", async () => {
    const sent = await h.api("POST", `/orchestration/projects/${h.projectId}/pm/messages`, {
      input: { text: "Create a native issue for the greeting helper." },
    });
    pmId = (sent.body as { sessionId: string }).sessionId;
    await waitUntil(async () =>
      (await h.detail(pmId)).session.status === "idle" ? true : undefined,
    );

    const services = h.server.services;
    const names = services.tools
      .list("pm", { projectId: h.projectId, sessionId: pmId })
      .map((tool) => tool.name);
    expect(names).toContain("create_local_issue");
    expect(names).toContain("list_local_issues");
    expect(names).toContain("get_local_issue");
    expect(names).not.toContain("create_issue");
    expect(
      services.tools.list("agent", { projectId: h.projectId, sessionId: pmId }).map((t) => t.name),
    ).not.toContain("create_local_issue");

    const draft = { title: "Greeting helper", body: "Return Hello; add tests." };
    const created = await call("create_local_issue", draft);
    expect(created.isError).toBe(false);
    expect(JSON.parse(created.text)).toMatchObject({
      created: true,
      issue: {
        ref: { backend: "local", projectId: h.projectId, number: 1 },
        author: { kind: "session", sessionId: pmId },
        ownerRequested: true,
        state: "open",
      },
    });
    expect(JSON.parse((await call("create_local_issue", draft)).text)).toMatchObject({
      created: false,
      issue: { ref: { number: 1 } },
    });
    expect(JSON.parse((await call("list_local_issues", {})).text)).toMatchObject({ count: 1 });
    expect(JSON.parse((await call("get_local_issue", { number: 1 })).text)).toMatchObject({
      issue: { title: draft.title, body: draft.body, ownerRequested: true },
      comments: [],
    });
    expect((await call("create_local_issue", draft, "other-project")).isError).toBe(true);
    expect((await call("get_local_issue", { number: 1 }, "other-project")).isError).toBe(true);

    const automated = "Automated notice: inspect the issue queue.";
    await services.orchestration.sendToRole(
      "pm",
      h.projectId,
      { text: automated, attachments: [] },
      "queue",
      "automation",
    );
    expect(services.orchestration.loops.humanLed({ caller: "mcp", sessionId: pmId })).toBe(false);
    expect(
      (await call("create_local_issue", { title: "Unrequested", body: "Do more work." })).isError,
    ).toBe(true);
    expect(services.factory.localForge.issues.list(h.projectId)).toHaveLength(1);
  });
});
