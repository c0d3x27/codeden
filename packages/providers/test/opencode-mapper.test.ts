import type { AgentEvent } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import { OpenCodeEventMapper } from "../src/opencode/mapper";
import type { OcEvent } from "../src/opencode/protocol";

const SID = "ses_1";

function mapper() {
  const events: AgentEvent[] = [];
  const m = new OpenCodeEventMapper({
    sessionId: "s1",
    emit: (e) => events.push(e),
    tools: { cwd: "/repo", mcpServers: [] },
  });
  m.rootSession = SID;
  return { m, events };
}

/** One execution of the root session that says `text`. */
function execution(m: OpenCodeEventMapper, msg: string, text: string): void {
  const step = { sessionID: SID, assistantMessageID: msg, ordinal: 0 };
  const events: OcEvent[] = [
    { type: "session.execution.started", data: { sessionID: SID } },
    { type: "session.text.started", data: step },
    { type: "session.text.delta", data: { ...step, delta: text } },
    { type: "session.text.ended", data: { ...step, text } },
    { type: "session.execution.succeeded", data: { sessionID: SID } },
  ];
  for (const event of events) m.handle(event);
}

const turnIds = (events: AgentEvent[]) =>
  events.flatMap((e) => (e.type === "turn.started" ? [e.turnId] : []));
const replies = (events: AgentEvent[]) =>
  events.flatMap((e) =>
    e.type === "item.completed" && e.item.kind === "assistant_message"
      ? [{ turnId: e.turnId, text: e.item.text }]
      : [],
  );

describe("OpenCode event mapper", () => {
  // send() sets pendingTurnId before the prompt POST and calls beginTurn once it returns;
  // OpenCode's execution event can come before or after that.
  for (const order of ["prompt answered first", "execution event first"] as const) {
    it(`opens a new turn for an execution started without a send (${order})`, () => {
      const { m, events } = mapper();
      m.pendingTurnId = "turn-a";
      if (order === "prompt answered first") m.beginTurn("turn-a");
      execution(m, "msg-1", "First reply.");
      if (order === "execution event first") m.beginTurn("turn-a");
      expect(m.pendingTurnId).toBeUndefined();

      // A late steer or a queued prompt: OpenCode runs it with no send() from CodeDen.
      execution(m, "msg-2", "Late reply.");
      const [first, late] = turnIds(events);
      expect(first).toBe("turn-a");
      expect(late).toBeDefined();
      expect(late).not.toBe("turn-a");
      expect(replies(events)).toEqual([
        { turnId: "turn-a", text: "First reply." },
        { turnId: late, text: "Late reply." },
      ]);
      expect(events.filter((e) => e.type === "turn.completed")).toHaveLength(2);
    });
  }

  it("shows a tool call written as text as a failed call, never as the reply", () => {
    const { m, events } = mapper();
    m.beginTurn("turn-a");
    const call =
      "<tool_call>\n<function=finish>\n<parameter=outcome>\nsuccess\n</parameter>\n</function>\n</tool_call>";
    execution(m, "msg-1", call);
    execution(m, "msg-2", `Here is the report.\n${call}`);

    expect(replies(events).map((r) => r.text)).toEqual(["Here is the report."]);
    expect(JSON.stringify(replies(events))).not.toContain("<tool_call>");
    const calls = events.flatMap((e) =>
      e.type === "item.completed" && e.item.kind === "tool_call" ? [e.item] : [],
    );
    // The reply that was only a call is replaced by it (same id); the other keeps its prose.
    expect(calls.map((c) => [c.id, c.toolName, c.status, c.input])).toEqual([
      ["msg-1-text-0", "finish", "failed", { outcome: "success" }],
      ["msg-2-text-0-text-call-0", "finish", "failed", { outcome: "success" }],
    ]);
    expect(calls[0]?.error?.code).toBe("tool_call_as_text");
  });

  it("still runs real tool calls, and catches a text call streamed in chunks", () => {
    const call =
      "<tool_call>\n<function=finish>\n<parameter=outcome>\nsuccess\n</parameter>\n</function>\n</tool_call>";
    const text = `Tests pass.\n${call}`;
    for (const ended of [text, ""]) {
      const { m, events } = mapper();
      m.beginTurn("turn-a");
      const step = { sessionID: SID, assistantMessageID: "msg-1", ordinal: 0 };
      m.handle({ type: "session.execution.started", data: { sessionID: SID } });
      // A real call, made through OpenCode's tool events.
      m.handle({ type: "session.tool.input.started", data: { ...step, id: "t1", name: "shell" } });
      m.handle({
        type: "session.tool.called",
        data: { ...step, id: "t1", input: { command: "pnpm test" } },
      });
      m.handle({
        type: "session.tool.success",
        data: { ...step, id: "t1", content: [{ type: "text", text: "ok" }] },
      });
      m.handle({ type: "session.text.started", data: step });
      for (let i = 0; i < text.length; i += 5) {
        m.handle({ type: "session.text.delta", data: { ...step, delta: text.slice(i, i + 5) } });
      }
      // An empty end text (a cut-off step) falls back to what streamed.
      m.handle({ type: "session.text.ended", data: { ...step, text: ended } });
      m.handle({ type: "session.execution.succeeded", data: { sessionID: SID } });

      expect(replies(events).map((r) => r.text)).toEqual(["Tests pass."]);
      const calls = events.flatMap((e) =>
        e.type === "item.completed" && e.item.kind === "tool_call" ? [e.item] : [],
      );
      expect(calls.map((c) => [c.toolName, c.status, c.error?.code])).toEqual([
        ["shell", "completed", undefined],
        ["finish", "failed", "tool_call_as_text"],
      ]);
      expect(events.filter((e) => e.type === "turn.completed")).toHaveLength(1);
    }
  });

  it("keeps a call quoted in a code block, however the reply was streamed", () => {
    const call =
      "<tool_call>\n<function=finish>\n<parameter=outcome>\nsuccess\n</parameter>\n</function>\n</tool_call>";
    const text = `An example, not a call:\n\n~~~xml\n${call}\n~~~\n\nDone.`;
    for (const ended of [text, ""]) {
      const { m, events } = mapper();
      m.beginTurn("turn-a");
      const step = { sessionID: SID, assistantMessageID: "msg-1", ordinal: 0 };
      m.handle({ type: "session.execution.started", data: { sessionID: SID } });
      m.handle({ type: "session.text.started", data: step });
      // Chunks that split the fence and the markup.
      for (let i = 0; i < text.length; i += 7) {
        m.handle({ type: "session.text.delta", data: { ...step, delta: text.slice(i, i + 7) } });
      }
      // An empty end text (a cut-off step) falls back to what streamed.
      m.handle({ type: "session.text.ended", data: { ...step, text: ended } });
      m.handle({ type: "session.execution.succeeded", data: { sessionID: SID } });
      expect(replies(events).map((r) => r.text)).toEqual([text]);
      expect(events.some((e) => e.type === "item.completed" && e.item.kind === "tool_call")).toBe(
        false,
      );
    }
  });

  it("never reopens an ended turn from a stale pending id", () => {
    const { m, events } = mapper();
    m.beginTurn("turn-a");
    m.endTurn({ type: "completed" });
    m.pendingTurnId = "turn-a";
    execution(m, "msg-1", "Reply.");
    const late = turnIds(events)[1];
    expect(late).toBeDefined();
    expect(late).not.toBe("turn-a");
    expect(replies(events)).toEqual([{ turnId: late, text: "Reply." }]);
  });
});
