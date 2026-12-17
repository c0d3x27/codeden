import type { BrowserAgentAction } from "@codeden/contracts";

/** How long the "Agent is acting" signal lingers after the last agent browser command. */
export const AGENT_ACTIVITY_DECAY_MS = 2_500;

type Listener = (sessionId: string, acting: boolean, action?: BrowserAgentAction) => void;

interface SessionActivity {
  inFlight: number;
  action?: BrowserAgentAction;
  acting: boolean;
  timer?: NodeJS.Timeout;
}

/**
 * Tracks when agents drive a session's browser (§12.2): a session is "acting" while an agent
 * `browser.*` command runs and for `decayMs` after the last one ends, so a burst of tool calls
 * reads as one stretch of activity. Only viewers of the panel need individual actions.
 */
export class AgentActivity {
  private readonly sessions = new Map<string, SessionActivity>();
  private readonly listeners = new Set<Listener>();
  private readonly viewers = new Set<Listener>();

  constructor(private readonly decayMs = AGENT_ACTIVITY_DECAY_MS) {}

  onChange(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  onAction(listener: Listener): () => void {
    this.viewers.add(listener);
    return () => this.viewers.delete(listener);
  }

  action(sessionId: string) {
    return this.sessions.get(sessionId)?.action;
  }

  isActing(sessionId: string): boolean {
    return this.sessions.get(sessionId)?.acting ?? false;
  }

  /** Run an agent command, marking the session acting around it. */
  async track<T>(
    sessionId: string,
    action: BrowserAgentAction | undefined,
    run: () => Promise<T>,
  ): Promise<T> {
    this.begin(sessionId, action);
    try {
      return await run();
    } finally {
      this.end(sessionId);
    }
  }

  private begin(sessionId: string, action?: BrowserAgentAction): void {
    const s = this.sessions.get(sessionId) ?? { inFlight: 0, acting: false };
    this.sessions.set(sessionId, s);
    s.inFlight += 1;
    clearTimeout(s.timer);
    s.timer = undefined;
    const changed = !s.acting || s.action !== action;
    s.action = action;
    this.set(sessionId, s, true);
    if (changed) for (const l of this.viewers) l(sessionId, true, action);
  }

  private end(sessionId: string): void {
    const s = this.sessions.get(sessionId);
    if (!s) return;
    s.inFlight = Math.max(0, s.inFlight - 1);
    if (s.inFlight > 0) return;
    clearTimeout(s.timer);
    s.timer = setTimeout(() => {
      s.timer = undefined;
      this.set(sessionId, s, false);
      for (const l of this.viewers) l(sessionId, false);
      this.sessions.delete(sessionId);
    }, this.decayMs);
    s.timer.unref?.();
  }

  private set(sessionId: string, s: SessionActivity, acting: boolean): void {
    if (s.acting === acting) return;
    s.acting = acting;
    for (const l of this.listeners) l(sessionId, acting);
  }
}
