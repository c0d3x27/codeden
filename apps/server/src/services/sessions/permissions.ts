import type {
  AutonomyLevel,
  MessageSender,
  ProviderInfo,
  Role,
  Session,
  StartedBy,
} from "@codeden/contracts";
import { workStarter } from "./origin";

/** What decides whether a session may run Unrestricted: a session, or a request to start one. */
export interface LevelSubject {
  role: Role;
  startedBy: StartedBy;
  forkedFrom?: Session["forkedFrom"];
  /** A new session's first message, when someone other than the user wrote it. */
  input?: { from?: MessageSender };
}

/**
 * Why a session can't run Unrestricted, or null when it can (§11.2, #695). Only an agent
 * session a person started may: sessions the factory, a PM, the orchestrator or an automation
 * starts carry text nobody reviewed (an issue, a brief), and so do a fork or handoff of their
 * work (`workStarter`) and a session a person starts on a brief an agent wrote (an accepted
 * triage decision). The orchestrator and PMs are read-only roles. None of them ever gets it,
 * whatever the project's or Settings' default.
 */
export function unrestrictedRefused(s: LevelSubject): string | null {
  if (s.role !== "agent") return "The orchestrator and PMs never run Unrestricted";
  const brief = s.input?.from;
  if (workStarter(s).kind !== "user" || (brief !== undefined && brief !== "user")) {
    return "Only a session you start yourself can run Unrestricted: sessions the factory, a PM, the orchestrator or an automation starts, or that carry on their work, stay at Full or lower";
  }
  return null;
}

/**
 * The level a session runs at: `level`, but Full where Unrestricted is refused. Applied when a
 * session is created and again whenever it is launched, so a row stored with it runs at Full.
 */
export function allowedLevel(level: AutonomyLevel, s: LevelSubject): AutonomyLevel {
  return level === "unrestricted" && unrestrictedRefused(s) ? "full" : level;
}

/**
 * Why a session cannot use a permission level on a provider, or null when it can. The
 * `read_only` level needs a provider that enforces it natively (`capabilities.readOnly`,
 * §11.2); read-only roles (orchestrator, PMs) are read-only on every provider. An unknown
 * provider (the runner is not connected yet) is let through: the provider refuses at start.
 */
export function readOnlyUnsupported(
  role: Role,
  level: AutonomyLevel,
  provider: ProviderInfo | undefined,
): string | null {
  if (level !== "read_only" || role !== "agent" || !provider) return null;
  if (provider.capabilities.readOnly) return null;
  return `${provider.displayName} cannot run sessions with read-only permissions`;
}

/**
 * Why a session cannot use plan mode, or null when it can: agent sessions only, on a provider
 * that reports `capabilities.planMode` (never decided by provider id). An unknown provider
 * (the runner is not connected yet) is let through, as for `read_only`.
 */
export function planModeUnsupported(role: Role, provider: ProviderInfo | undefined): string | null {
  if (role !== "agent") return "Only agent sessions have plan mode";
  if (!provider || provider.capabilities.planMode) return null;
  return `${provider.displayName} has no plan mode`;
}
