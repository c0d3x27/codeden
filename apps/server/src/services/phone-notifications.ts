import type {
  InboxItem,
  InboxItemKind,
  PhoneNotificationEvent,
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
 * Phone notifications through ntfy (§11.1): when an inbox item opens, its project's name and kind
 * are posted to the user's topic, and nothing else about it. Items the factory handles itself are
 * left out, and so are items closed while the burst gathered. Nothing waits for a delivery, and a
 * failed one isn't retried: its reason is logged once and shown in the settings.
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
    if (!this.deps.settings.get().notifications.phone.topic) {
      throw badRequest("Set a topic first", "phone_notifications_no_topic");
    }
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
    const { server, topic, openUrl } = this.deps.settings.get().notifications.phone;
    if (!topic) return;
    let reason: string | null = null;
    let step = "read the access token from the keychain";
    try {
      const token = (await this.deps.secrets.get("ntfy.token"))?.trim();
      step = "send the message";
      const res = await (this.deps.fetch ?? fetch)(`${server}/${topic}`, {
        method: "POST",
        // Headers are Latin-1 at best; ntfy reads RFC 2047 encoded words for everything else.
        headers: {
          Title: `=?UTF-8?B?${Buffer.from(message.title).toString("base64")}?=`,
          ...(message.urgent ? { Priority: "high" } : {}),
          ...(openUrl ? { Click: `${openUrl}${message.path}` } : {}),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: message.body,
        // A redirect could lead the request somewhere the user never named.
        redirect: "manual",
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      });
      void res.body?.cancel().catch(() => {});
      if (!res.ok) reason = statusReason(res.status);
    } catch (error) {
      reason = errorReason(error) ?? `could not ${step}`;
    }
    if (reason && reason !== this.lastFailure?.reason) {
      this.deps.log?.(`phone notifications: delivery failed: ${reason}`);
    }
    this.lastFailure = reason ? { at: new Date().toISOString(), reason } : null;
  }
}

function statusReason(status: number): string {
  if (status === 401 || status === 403) {
    return `the server refused access to the topic (HTTP ${status}); check the access token`;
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
