import type { InboxItem, RawEventEnvelope, RespondRequest, Session } from "@codeden/contracts";
import type { EventStore } from "../../events/store";
import { errorMessage } from "../errors";
import { UNATTENDED_APPROVAL, unattendedSession } from "../factory/unattended";
import type { InboxService } from "../inbox-service";
import type { ProjectService } from "../projects/project-service";
import type { SessionRepo } from "./repo";

/** How long an unwatched session's approval waits for the user before it is denied. */
export const UNWATCHED_APPROVAL_WAIT_MS = 30 * 60_000;

/** The denial an unwatched session gets when nobody answered in time. */
export function noAnswerDenial(waitMs: number): string {
  const minutes = Math.max(1, Math.round(waitMs / 60_000));
  return [
    `Not approved: nobody answered within ${minutes} minute${minutes === 1 ? "" : "s"}, and this session runs unattended (started by an automation, a project manager or the factory). Don't wait for it or try the same thing again.`,
    "- Find a way that stays inside your worktree, or skip this step. To publish your work, commit it and call `create_pull_request`.",
    "- If the task can't be finished without it, say what you needed and why in your final message, or call `finish` with outcome `blocked`, so the user sees it.",
  ].join("\n");
}

/** The denial a session on hold gets for every further approval, at once. */
export const ON_HOLD_DENIAL = [
  "Not approved: this session is on hold. An earlier step needs the user's approval and nobody answered, so further approvals are refused at once until the user releases the hold (it is in their inbox). Don't wait, and don't retry the same step or a variant of it.",
  "- Finish whatever doesn't need the approval, inside your worktree.",
  "- Then call `finish` with outcome `blocked` (or say so in your final message), naming what you needed and why.",
].join("\n");

/** Prefix of the inbox item that shows a session is on hold (one per session). */
export const HOLD_INBOX_PREFIX = "inbox:hold:";

/**
 * True for sessions the user is unlikely to be watching: started by an automation, a PM or the
 * factory rather than by the user or the orchestrator they talk to, or running at Full
 * autonomy, which the user picks for work they leave to run on its own.
 */
export function isUnwatched(session: Session): boolean {
  return (
    session.automationRunId !== null ||
    session.startedBy.kind === "automation" ||
    session.startedBy.kind === "pm" ||
    session.autonomy === "full"
  );
}

export interface UnwatchedApprovalsDeps {
  store: EventStore;
  repo: SessionRepo;
  projects: ProjectService;
  inbox: InboxService;
  /** Sends the decision to the agent (the session service's `respond`). */
  respond: (sessionId: string, req: RespondRequest) => Promise<void>;
  /** Default {@link UNWATCHED_APPROVAL_WAIT_MS}. */
  waitMs?: number;
  now?: () => number;
  log?: (message: string) => void;
}

/**
 * Approvals, and MCP servers' forms, nobody is there to answer (§10.1, §11.2). Nothing here ever
 * approves or fills in a form: an approval is denied, with guidance, and a form is withdrawn
 * (`cancel`, no data sent), so the agent carries on instead of waiting forever (fail closed).
 * - The PM and the factory's sessions in a dark factory are answered at once, as their questions
 *   are answered at once.
 * - Sessions started by an automation, a PM or the factory otherwise wait
 *   {@link UNWATCHED_APPROVAL_WAIT_MS} for the user. A scheduled run then finishes instead of
 *   blocking the next ones.
 * - An unanswered approval puts the session on hold (`hold`): its later approvals are denied at
 *   once, not after another full wait, and an inbox notice shows it until the user releases it.
 * Sessions the user started wait for the user, however long, unless they run at Full autonomy. The agent's own questions are left
 * to the factory's rules (`answerProviderQuestion`).
 */
export class UnwatchedApprovals {
  private unsubscribe: (() => void) | undefined;
  private readonly timers = new Map<string, NodeJS.Timeout>();
  /**
   * Sessions on hold: an approval went unanswered, so the next ones are denied at once instead
   * of each waiting the full time again. Kept as an open inbox item, so it survives a restart.
   */
  private readonly held = new Set<string>();
  /** Inbox items this service closed itself (a user's answer releases a hold; these don't). */
  private readonly closedByPolicy = new Set<string>();

  constructor(private readonly deps: UnwatchedApprovalsDeps) {}

  /** Watch new requests, and pick up the ones already open (a restart keeps their age and holds). */
  start(): void {
    this.unsubscribe ??= this.deps.store.subscribe((events) => this.onEvents(events));
    const open = this.deps.inbox.list();
    for (const item of open) {
      if (item.id.startsWith(HOLD_INBOX_PREFIX) && item.sessionId) this.held.add(item.sessionId);
    }
    for (const item of open) {
      if (item.kind === "approval" || item.kind === "question") this.track(item);
    }
  }

  /** True while `sessionId` is on hold. */
  isHeld(sessionId: string): boolean {
    return this.held.has(sessionId);
  }

  stop(): void {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }

  private onEvents(events: RawEventEnvelope[]): void {
    for (const e of events) {
      if (e.type !== "inbox.created" && e.type !== "inbox.updated") continue;
      const { item } = e.payload as { item: InboxItem };
      // The user closed the hold notice: release the session.
      if (item.id.startsWith(HOLD_INBOX_PREFIX) && item.status !== "open" && item.sessionId) {
        this.held.delete(item.sessionId);
        continue;
      }
      if (item.kind !== "approval" && item.kind !== "question") continue;
      if (item.status !== "open") {
        clearTimeout(this.timers.get(item.id));
        this.timers.delete(item.id);
        // The user answered one of the session's approvals: they are back, release the hold.
        if (item.sessionId && !this.closedByPolicy.delete(item.id)) this.release(item.sessionId);
      } else if (e.type === "inbox.created") {
        // After the current append: answering appends events of its own.
        setImmediate(() => this.track(item));
      }
    }
  }

  private track(item: InboxItem): void {
    const { sessionId, requestId } = item;
    if (item.status !== "open" || !sessionId || !requestId || this.timers.has(item.id)) return;
    if (item.kind === "question" && !this.isMcpForm(item)) return;
    const session = this.deps.repo.find(sessionId)?.session;
    if (!session) return;
    if (unattendedSession(this.deps, sessionId)) {
      void this.close(item, UNATTENDED_APPROVAL);
      return;
    }
    if (!isUnwatched(session)) return;
    if (this.held.has(sessionId)) {
      void this.close(item, ON_HOLD_DENIAL);
      return;
    }
    const waitMs = this.deps.waitMs ?? UNWATCHED_APPROVAL_WAIT_MS;
    const age = (this.deps.now?.() ?? Date.now()) - Date.parse(item.createdAt);
    const timer = setTimeout(
      () => {
        this.timers.delete(item.id);
        void this.close(item, noAnswerDenial(waitMs)).then((closed) => {
          if (closed && item.kind === "approval") this.hold(session, item);
        });
      },
      Math.max(0, waitMs - (Number.isFinite(age) ? age : 0)),
    );
    timer.unref?.();
    this.timers.set(item.id, timer);
  }

  /** A question that is an MCP server's form (its transcript item names the server). */
  private isMcpForm(item: InboxItem): boolean {
    if (!item.sessionId || !item.itemId) return false;
    const mirrored = this.deps.repo.item(item.sessionId, item.itemId)?.item;
    return mirrored?.kind === "user_question" && mirrored.mcpServer !== undefined;
  }

  /**
   * Put the session on hold and say so in the inbox, where it stays until the user acts on it:
   * what was asked, and why it was refused. The approval itself is closed (denied), so the
   * agent's turn goes on; the context is the session's transcript, which the hold links to.
   */
  private hold(session: Session, item: InboxItem): void {
    this.held.add(session.id);
    const now = new Date(this.deps.now?.() ?? Date.now()).toISOString();
    try {
      this.deps.inbox.put({
        id: `${HOLD_INBOX_PREFIX}${session.id}`,
        kind: "message",
        status: "open",
        priority: "high",
        notify: "needs_you",
        title: `On hold: ${session.title ?? session.purpose} needs approval`,
        body: [
          `Nobody answered this approval, so it was denied and the session is on hold: ${item.title}`,
          "Further approvals in this session are refused at once until you resolve or dismiss this notice. Other work goes on.",
          "To let it go ahead: resolve this notice, then tell the agent in the session to retry the step.",
        ].join("\n\n"),
        projectId: session.projectId,
        sessionId: session.id,
        threadId: item.threadId,
        itemId: item.itemId,
        requestId: null,
        issue: session.issue,
        pr: session.pr,
        automationRunId: session.automationRunId,
        attempts: 1,
        createdAt: now,
        updatedAt: now,
        resolvedAt: null,
        resolution: null,
      });
    } catch (error) {
      this.deps.log?.(`approvals: hold ${session.id}: ${errorMessage(error)}`);
    }
  }

  /** Release a hold the user dealt with, and close its notice. */
  private release(sessionId: string): void {
    if (!this.held.delete(sessionId)) return;
    const notice = this.deps.inbox.find(`${HOLD_INBOX_PREFIX}${sessionId}`);
    if (notice?.status === "open") {
      this.deps.inbox.close(notice, "resolved", { by: "user", note: "Approval answered" });
    }
  }

  /**
   * Deny an approval with `message`, or withdraw a form: never approve, never invent data.
   * True when this call closed it.
   */
  private async close(item: InboxItem, message: string): Promise<boolean> {
    if (this.deps.inbox.find(item.id)?.status !== "open") return false;
    if (!item.sessionId || !item.requestId) return false;
    this.closedByPolicy.add(item.id);
    try {
      await this.deps.respond(item.sessionId, {
        requestId: item.requestId,
        response:
          item.kind === "approval"
            ? { kind: "approval", decision: "deny", message, decidedBy: "policy" }
            : { kind: "cancel" },
      });
      return true;
    } catch (error) {
      // The user answered first, or the session is gone.
      this.closedByPolicy.delete(item.id);
      this.deps.log?.(`approvals: close ${item.id}: ${errorMessage(error)}`);
      return false;
    }
  }
}
