import type {
  InboxItem,
  InboxItemKind,
  PhoneNotificationEvent,
  PhoneNotificationSettings,
  PhoneNotificationStatus,
} from "@codeden/contracts";
import type { EventStore } from "../events/store";
import type { SettingsStore } from "../settings-store";
import { badRequest } from "./errors";
import type { InboxService } from "./inbox-service";
import type { ProjectService } from "./projects/project-service";
import type { SecretStore } from "./secrets";

/** How long new items gather before they are sent, so a burst becomes one notification. */
export const PHONE_NOTIFY_DELAY_MS = 2_000;
const SEND_TIMEOUT_MS = 10_000;

const EVENT_OF: Partial<Record<InboxItemKind, PhoneNotificationEvent>> = {
  approval: "approval",
  spec_approval: "approval",
  setup_change: "approval",
  question: "question",
  pr_review: "pr_review",
  run_failed: "run_failed",
};

const LABEL: Record<PhoneNotificationEvent, string> = {
  approval: "Approval needed",
  question: "Question",
  pr_review: "PR ready",
  run_failed: "Session failed",
};

export interface PhoneNotificationsDeps {
  store: EventStore;
  settings: SettingsStore;
  secrets: SecretStore;
  inbox: InboxService;
  projects: ProjectService;
  /** HTTP transport (tests pass a fake one, so nothing reaches a real server). */
  fetch?: typeof fetch;
  log?: (message: string) => void;
}

interface Message {
  title: string;
  body: string;
  urgent: boolean;
  /** Where tapping it goes in the app (used only with `openUrl` set). */
  path: string;
}

/**
 * Phone notifications through ntfy or Gotify (§11.1): when an inbox item opens, its project's name
 * and kind are posted to the service the user chose, and nothing else about it. Items the factory
 * handles itself are left out, and so are items closed while the burst gathered. Nothing waits for
 * a delivery, and a failed one isn't retried: its reason is logged once and shown in the settings.
 */
export class PhoneNotifications {
  private unsubscribe: (() => void) | undefined;
  private readonly pending = new Set<string>();
  private timer: NodeJS.Timeout | undefined;
  private lastFailure: PhoneNotificationStatus["lastFailure"] = null;

  constructor(private readonly deps: PhoneNotificationsDeps) {}

  start(): void {
    this.unsubscribe ??= this.deps.store.subscribe((events) => {
      for (const e of events) {
        if (e.type === "inbox.created") this.opened((e.payload as { item: InboxItem }).item);
      }
    });
    this.deps.inbox.onReopened = (item) => this.opened(item);
  }

  stop(): void {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.deps.inbox.onReopened = undefined;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.pending.clear();
  }

  status(): PhoneNotificationStatus {
    return { lastFailure: this.lastFailure };
  }

  /** Send a test message now; the answer says whether it went through. */
  async test(): Promise<PhoneNotificationStatus> {
    const missing = missingSetting(this.deps.settings.get().notifications.phone);
    if (missing) throw badRequest(`Set a ${missing} first`, "phone_notifications_incomplete");
    await this.send({
      title: "CodeDen",
      body: "Test notification",
      urgent: false,
      path: "/inbox",
    });
    return this.status();
  }

  private opened(item: InboxItem): void {
    if (!this.deps.settings.get().notifications.phone.enabled) return;
    this.pending.add(item.id);
    if (this.timer) return;
    this.timer = setTimeout(() => this.flush(), PHONE_NOTIFY_DELAY_MS);
    this.timer.unref?.();
  }

  /** Send what gathered and is still open: one message per project and kind. */
  private flush(): void {
    this.timer = undefined;
    const ids = [...this.pending];
    this.pending.clear();
    const { enabled, events } = this.deps.settings.get().notifications.phone;
    if (!enabled) return;
    const groups = new Map<string, { event: PhoneNotificationEvent; items: InboxItem[] }>();
    for (const id of ids) {
      const item = this.deps.inbox.find(id);
      if (item?.status !== "open" || item.notify === "factory") continue;
      const event = EVENT_OF[item.kind];
      if (!event || !events[event]) continue;
      const key = `${event}:${item.projectId}`;
      const group = groups.get(key) ?? { event, items: [] };
      group.items.push(item);
      groups.set(key, group);
    }
    for (const { event, items } of groups.values()) {
      const [first] = items;
      if (!first) continue;
      const project = this.projectName(first.projectId);
      const single = items.length === 1;
      void this.send({
        title: project ? `CodeDen · ${project}` : "CodeDen",
        body: single ? LABEL[event] : `${LABEL[event]} (${items.length})`,
        urgent: event === "approval" || event === "question",
        // Some ids end in one an agent CLI chose: link only to those that can't hold text.
        path:
          single && /^[\w:.#-]{1,200}$/.test(first.id)
            ? `/inbox?item=${encodeURIComponent(first.id)}`
            : "/inbox",
      });
    }
  }

  private projectName(projectId: string | null): string | null {
    if (!projectId) return null;
    try {
      return this.deps.projects.get(projectId).name.slice(0, 100);
    } catch {
      return null;
    }
  }

  /** Post one message. Never throws: a failure is kept as the last one. */
  private async send(message: Message): Promise<void> {
    const phone = this.deps.settings.get().notifications.phone;
    if (missingSetting(phone)) return;
    let reason: string | null = null;
    let step = "read the token from the keychain";
    try {
      const token = (await this.deps.secrets.get(`${phone.service}.token`))?.trim();
      step = "send the message";
      if (phone.service === "gotify" && !token) {
        reason = "no application token is saved";
      } else {
        const request = phone.service === "gotify" ? gotifyRequest : ntfyRequest;
        const { url, ...init } = request(phone, message, token);
        const res = await (this.deps.fetch ?? fetch)(url, {
          method: "POST",
          ...init,
          // A redirect could lead the request somewhere the user never named.
          redirect: "manual",
          signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
        });
        void res.body?.cancel().catch(() => {});
        if (!res.ok) reason = statusReason(res.status);
      }
    } catch (error) {
      reason = errorReason(error) ?? `could not ${step}`;
    }
    // Named, because the failure stays on screen after switching to the other service.
    if (reason) reason = `${phone.service === "gotify" ? "Gotify" : "ntfy"}: ${reason}`;
    if (reason && reason !== this.lastFailure?.reason) {
      this.deps.log?.(`phone notifications: delivery failed: ${reason}`);
    }
    this.lastFailure = reason ? { at: new Date().toISOString(), reason } : null;
  }
}

/** What the chosen service still needs before anything can be sent, or null. */
function missingSetting(phone: PhoneNotificationSettings): string | null {
  if (phone.service === "gotify") return phone.gotifyServer ? null : "server";
  if (!phone.server) return "server";
  return phone.topic ? null : "topic";
}

type RequestBuilder = (
  phone: PhoneNotificationSettings,
  message: Message,
  token: string | undefined,
) => { url: string; headers: Record<string, string>; body: string };

const ntfyRequest: RequestBuilder = ({ server, topic, openUrl }, message, token) => ({
  url: `${server}/${topic}`,
  // Headers are Latin-1 at best; ntfy reads RFC 2047 encoded words for everything else.
  headers: {
    Title: `=?UTF-8?B?${Buffer.from(message.title).toString("base64")}?=`,
    ...(message.urgent ? { Priority: "high" } : {}),
    ...(openUrl ? { Click: `${openUrl}${message.path}` } : {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  },
  body: message.body,
});

const gotifyRequest: RequestBuilder = ({ gotifyServer, openUrl }, message, token) => ({
  url: `${gotifyServer}/message`,
  // In a header, not the query: addresses end up in access logs.
  headers: { "Content-Type": "application/json", "X-Gotify-Key": token ?? "" },
  body: JSON.stringify({
    title: message.title,
    message: message.body,
    priority: message.urgent ? 8 : 5,
    ...(openUrl
      ? { extras: { "client::notification": { click: { url: `${openUrl}${message.path}` } } } }
      : {}),
  }),
});

function statusReason(status: number): string {
  if (status === 401 || status === 403) {
    return `the server refused access (HTTP ${status}); check the token`;
  }
  if (status >= 300 && status < 400) {
    return `the server redirects elsewhere (HTTP ${status}); enter its final address`;
  }
  if (status === 429) return "the server's message limit was reached (HTTP 429)";
  return `the server answered HTTP ${status}`;
}

/** Built from the error's name and code only: its message can quote the token or the topic. */
function errorReason(error: unknown): string | null {
  if (!(error instanceof Error)) return null;
  if (error.name === "TimeoutError") return `no answer within ${SEND_TIMEOUT_MS / 1000} seconds`;
  const code = (error.cause as { code?: unknown } | undefined)?.code;
  return typeof code === "string" && /^[A-Z0-9_]+$/.test(code)
    ? `could not reach the server (${code})`
    : null;
}
