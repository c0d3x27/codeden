// Scripted ACP v1 stand-in for agy. No network or model calls.
// FAKE_ANTIGRAVITY_SCRIPT: a JSON file of steps each `session/prompt` runs in order:
//   { "update": {...} }                   a session/update notification
//   { "request": "<method>", "params" }   an agent request, waiting for the client's answer
//   { "hang": true }                      wait for session/cancel (the prompt then ends cancelled)
//   { "stopReason": "...", "usage": {} }  how the prompt ends (default end_turn)
import { appendFileSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";

const args = process.argv.slice(2);
const env = process.env;
const record = (entry) => {
  if (env.FAKE_ANTIGRAVITY_LOG) appendFileSync(env.FAKE_ANTIGRAVITY_LOG, `${JSON.stringify(entry)}\n`);
};

if (args[0] === "--version") {
  console.log(env.FAKE_ANTIGRAVITY_VERSION ?? "1.5.30");
  process.exit(0);
}
if (args[0] === "login" && args[1] === "--status") {
  process.exit(env.FAKE_ANTIGRAVITY_AUTH === "missing" ? 1 : 0);
}
if (args.join(" ") !== "acp --process-per-session") process.exit(1);

const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
const script = env.FAKE_ANTIGRAVITY_SCRIPT
  ? JSON.parse(readFileSync(env.FAKE_ANTIGRAVITY_SCRIPT, "utf8"))
  : [{ update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done." } } }];
const waiting = new Map();
let nextId = 1000;
let session = "agy-1";
let cancel = () => {};

let model = "gemini-3-pro";
let level = "medium";
let mode = env.FAKE_ANTIGRAVITY_MODE ?? "default";
const setup = () => ({
  modes: {
    currentModeId: mode,
    availableModes: [
      { id: "default", name: "Default" },
      { id: "auto", name: "Auto" },
      ...(env.FAKE_ANTIGRAVITY_NO_PLAN === "1" ? [] : [{ id: "plan", name: "Plan" }]),
    ],
  },
  configOptions: [
    { id: "model", type: "select", category: "model", currentValue: model, options: [
      { value: "gemini-3-pro", name: "Gemini 3 Pro" },
      { value: "gemini-2.5-flash", name: "Gemini 2.5 Flash" },
    ]},
    { id: "thought_level", type: "select", currentValue: level,
      options: (model === "gemini-3-pro" ? ["low","medium","high","xhigh"] : ["low","medium"]).map(value=>({value,name:value})) },
  ],
});

/** Send an agent request and wait for the answer. */
function ask(method, params) {
  const id = nextId++;
  return new Promise((resolve) => {
    waiting.set(id, (answer) => {
      record({ method: `answer:${method}`, params: answer });
      resolve(answer);
    });
    send({ id, method, params: { sessionId: session, ...params } });
  });
}

const update = (u) => send({ method: "session/update", params: { sessionId: session, update: u } });

async function prompt(msg) {
  let cancelled = false;
  const hang = new Promise((resolve) => {
    cancel = () => {
      cancelled = true;
      resolve();
    };
  });
  let end = { stopReason: "end_turn" };
  for (const step of script) {
    if (cancelled) break;
    if (step.update) update(step.update);
    else if (step.request) await ask(step.request, step.params ?? {});
    else if (step.hang) await hang;
    else if (step.stopReason) end = { stopReason: step.stopReason, ...(step.usage ? { usage: step.usage } : {}) };
  }
  send({ id: msg.id, result: cancelled ? { stopReason: "cancelled" } : end });
}

createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.id !== undefined && !msg.method) {
    const resolve = waiting.get(msg.id);
    waiting.delete(msg.id);
    return resolve?.(msg.result ?? { error: msg.error });
  }
  record({ method: msg.method, params: msg.params });
  switch (msg.method) {
    case "initialize":
      return send({
        id: msg.id,
        result: {
          protocolVersion: 1,
          agentInfo: { name: "Antigravity ACP Server", version: "1.5.30" },
          agentCapabilities: {
            loadSession: true,
            promptCapabilities: { image: true, audio: true, embeddedContext: true },
            mcpCapabilities: { http: true },
          },
          authMethods: [
            { id: "oauth-personal", name: "Continue with Google" },
            { id: "gemini-api-key", name: "Gemini API key" },
            { id: "agent-platform", name: "Gemini Enterprise Agent Platform" },
          ],
        },
      });
    case "session/new":
      if (env.FAKE_ANTIGRAVITY_AUTH === "missing") {
        return send({ id: msg.id, error: { code: -32000, message: "Authentication required." } });
      }
      return send({ id: msg.id, result: { sessionId: session, ...setup() } });
    case "session/load":
      session = msg.params.sessionId;
      // Session history arrives before the reply.
      update({ sessionUpdate: "user_message_chunk", content: { type: "text", text: "old question" } });
      update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "old answer" } });
      return send({ id: msg.id, result: setup() });
    case "session/set_mode":
      mode = msg.params.modeId;
      return send({ id: msg.id, result: {} });
    case "session/set_config_option":
      if (msg.params.configId === "model") {
        model = msg.params.value;
        level = "medium";
      } else if (msg.params.configId === "thought_level") {
        level = msg.params.value;
      }
      return send({ id: msg.id, result: {configOptions: setup().configOptions} });
    case "session/prompt":
      return void prompt(msg);
    case "session/cancel":
      return cancel();
    default:
      if (msg.id !== undefined) send({ id: msg.id, error: { code: -32601, message: "Method not found" } });
  }
});
