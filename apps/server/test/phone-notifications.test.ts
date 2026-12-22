import { join } from "node:path";
import type { InboxItem, InboxItemKind, SettingsPatch } from "@codeden/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PHONE_NOTIFY_DELAY_MS, PhoneNotifications } from "../src/services/phone-notifications";
import { ProjectService } from "../src/services/projects/project-service";
import { SettingsStore } from "../src/settings-store";
import { createGithubEnv, type GithubEnv } from "./support/github-env";

const TOKEN = "tk_very_secret";
const GOTIFY_TOKEN = "A_very_secret";
const PRIVATE = "rm -rf /srv/customer-data";
type Phone = NonNullable<NonNullable<SettingsPatch["notifications"]>["phone"]>;

let env: GithubEnv;
let settings: SettingsStore;
let service: PhoneNotifications;
let respond: () => Promise<Response>;
let requests: Array<{ url: string; headers: Headers; body: string; redirect: unknown }>;
let logs: string[];

const configure = (phone: Phone) => settings.update({ notifications: { phone } });

function open(id: string, kind: InboxItemKind, over: Partial<InboxItem> = {}): InboxItem {
  const at = new Date().toISOString();
  return env.inbox.put({
    id,
    kind,
    status: "open",
    priority: "high",
    notify: "needs_you",
    title: PRIVATE,
    body: PRIVATE,
    projectId: env.githubProject.id,
    sessionId: null,
    threadId: null,
    itemId: null,
    requestId: null,
    issue: null,
    pr: null,
    automationRunId: null,
    createdAt: at,
    updatedAt: at,
    resolvedAt: null,
    resolution: null,
    ...over,
  });
}

const title = (headers: Headers) =>
  Buffer.from(
    headers.get("title")?.match(/^=\?UTF-8\?B\?(.+)\?=$/)?.[1] ?? "",
    "base64",
  ).toString();

beforeEach(async () => {
  env = createGithubEnv();
  settings = new SettingsStore(join(env.dir, "settings.json"));
  requests = [];
  logs = [];
  respond = async () => new Response("{}");
  await env.secrets.set("ntfy.token", TOKEN);
  service = new PhoneNotifications({
    store: env.store,
    settings,
    secrets: env.secrets,
    inbox: env.inbox,
    projects: new ProjectService({
      db: env.db.db,
      store: env.store,
      exec: async () => {
        throw new Error("not used");
      },
      projectsDir: env.dir,
    }),
    fetch: (async (url: string, init: RequestInit) => {
      requests.push({
        url,
        headers: new Headers(init.headers),
        body: String(init.body),
        redirect: init.redirect,
      });
      return respond();
    }) as typeof fetch,
    log: (m) => logs.push(m),
  });
  vi.useFakeTimers();
  service.start();
  configure({
    enabled: true,
    server: "https://ntfy.example.com",
    topic: "codeden-test",
    openUrl: "https://box.example:8445",
  });
});

afterEach(async () => {
  service.stop();
  vi.useRealTimers();
  await env.close();
});

it("sends one private message per opened item of each enabled kind", async () => {
  const approval = open("inbox:a", "approval");
  open("inbox:q", "question");
  open("inbox:p", "pr_review");
  open("inbox:f", "run_failed", { notify: "failure" });
  // The factory's own activity, and a request answered before the message left, stay quiet.
  open("inbox:own", "pr_review", { notify: "factory" });
  env.inbox.close(open("inbox:answered", "question"), "resolved", null);
  expect(requests).toEqual([]);
  await vi.advanceTimersByTimeAsync(PHONE_NOTIFY_DELAY_MS);

  expect(requests.map((r) => [r.body, r.headers.get("priority"), r.headers.get("click")])).toEqual([
    ["Approval needed", "high", "https://box.example:8445/inbox?item=inbox%3Aa"],
    ["Question", "high", "https://box.example:8445/inbox?item=inbox%3Aq"],
    ["PR ready", null, "https://box.example:8445/inbox?item=inbox%3Ap"],
    ["Session failed", null, "https://box.example:8445/inbox?item=inbox%3Af"],
  ]);
  for (const r of requests) {
    expect(r.url).toBe("https://ntfy.example.com/codeden-test");
    expect(title(r.headers)).toBe("CodeDen · widgets");
    expect(r.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(r.redirect).toBe("manual");
    const { authorization: _, ...visible } = Object.fromEntries(r.headers);
    expect(JSON.stringify([r.url, r.body, title(r.headers), visible])).not.toMatch(
      /tk_very_secret|customer-data/,
    );
  }

  // An update of an item that already notified (another attempt) doesn't notify again.
  env.inbox.put({ ...approval, attempts: 2 });
  await vi.advanceTimersByTimeAsync(PHONE_NOTIFY_DELAY_MS);
  expect(requests).toHaveLength(4);

  // A burst of one kind in one project is one message.
  open("inbox:b1", "approval");
  open("inbox:b2", "approval");
  await vi.advanceTimersByTimeAsync(PHONE_NOTIFY_DELAY_MS);
  expect(requests.slice(4).map((r) => r.body)).toEqual(["Approval needed (2)"]);

  // A closed item raised again (a revised spec) asks anew; undoing a dismissal doesn't.
  env.inbox.close(approval, "resolved", null);
  env.inbox.put(approval);
  env.inbox.restoreMany(env.inbox.dismissMany({ ids: ["inbox:p"], picked: true }).ids);
  await vi.advanceTimersByTimeAsync(PHONE_NOTIFY_DELAY_MS);
  expect(requests.slice(5).map((r) => r.body)).toEqual(["Approval needed"]);
});

it("sends the same private messages through Gotify, with its token only in the header", async () => {
  configure({ service: "gotify", gotifyServer: "https://push.example.com" });
  expect((await service.test()).lastFailure?.reason).toBe("Gotify: no application token is saved");
  expect(requests).toEqual([]);

  await env.secrets.set("gotify.token", GOTIFY_TOKEN);
  open("inbox:a", "approval");
  open("inbox:q", "question");
  open("inbox:p", "pr_review");
  open("inbox:f", "run_failed", { notify: "failure" });
  await vi.advanceTimersByTimeAsync(PHONE_NOTIFY_DELAY_MS);

  const sent = (message: string, priority: number, id: string) => ({
    title: "CodeDen · widgets",
    message,
    priority,
    extras: {
      "client::notification": {
        click: { url: `https://box.example:8445/inbox?item=${encodeURIComponent(id)}` },
      },
    },
  });
  // The whole body: nothing of the item's title or text, and no token, can hide in it.
  expect(requests.map((r) => JSON.parse(r.body))).toEqual([
    sent("Approval needed", 8, "inbox:a"),
    sent("Question", 8, "inbox:q"),
    sent("PR ready", 5, "inbox:p"),
    sent("Session failed", 5, "inbox:f"),
  ]);
  for (const r of requests) {
    expect(r.url).toBe("https://push.example.com/message");
    expect(Object.fromEntries(r.headers)).toEqual({
      "content-type": "application/json",
      "x-gotify-key": GOTIFY_TOKEN,
    });
    expect(r.redirect).toBe("manual");
  }
  expect(service.status()).toEqual({ lastFailure: null });
});

it("sends nothing for kinds that are off, or while phone notifications are off", async () => {
  configure({ events: { approval: false, question: false, pr_review: false, run_failed: false } });
  open("inbox:a", "approval");
  open("inbox:q", "question");
  open("inbox:p", "pr_review");
  open("inbox:f", "run_failed");
  await vi.advanceTimersByTimeAsync(PHONE_NOTIFY_DELAY_MS);
  configure({ enabled: false, events: { approval: true } });
  open("inbox:a2", "approval");
  await vi.advanceTimersByTimeAsync(PHONE_NOTIFY_DELAY_MS);
  expect(requests).toEqual([]);
});

it("sends nothing through ntfy until the user's own server is entered", async () => {
  configure({ server: null });
  open("inbox:a", "approval");
  await vi.advanceTimersByTimeAsync(PHONE_NOTIFY_DELAY_MS);
  await expect(service.test()).rejects.toThrow("Set a server first");
  expect(requests).toEqual([]);
});

it("reports a failure once, without the token or the topic", async () => {
  respond = async () => {
    throw new TypeError(`"Bearer ${TOKEN}" is an invalid header value for codeden-test`);
  };
  await service.test();
  const { lastFailure } = await service.test();
  expect(lastFailure?.reason).toBe("ntfy: could not send the message");
  expect(logs).toEqual(["phone notifications: delivery failed: ntfy: could not send the message"]);

  respond = async () => new Response("{}");
  expect(await service.test()).toEqual({ lastFailure: null });
});
