import type { Usage } from "@codeden/contracts";
import { compact } from "./format";

/** `ok` below 60%, `warning` from 60%, `critical` from 85% of the context window. */
export type ContextLevel = "ok" | "warning" | "critical";

/**
 * No provider reports where its own automatic compaction starts, so the levels are fixed:
 * from 85% a long turn can fill what is left.
 */
export const CONTEXT_WARNING_PERCENT = 60;
export const CONTEXT_CRITICAL_PERCENT = 85;

export interface ContextReading {
  used: number;
  size: number;
  /** Whole percent of the window in use, clamped to 0-100. */
  percent: number;
  level: ContextLevel;
  /** "84K / 200K tokens". */
  label: string;
}

/**
 * How full the context window is, from the provider's last report: null until it has reported
 * both figures, so nothing is ever guessed. The header chip and Session details both read this.
 */
export function contextReading(
  usage: Pick<Usage, "contextTokens" | "contextWindow"> | null | undefined,
): ContextReading | null {
  const used = usage?.contextTokens;
  const size = usage?.contextWindow;
  if (used === undefined || !size) return null;
  const percent = Math.min(100, Math.round((used / size) * 100));
  const level: ContextLevel =
    percent >= CONTEXT_CRITICAL_PERCENT
      ? "critical"
      : percent >= CONTEXT_WARNING_PERCENT
        ? "warning"
        : "ok";
  return { used, size, percent, level, label: `${compact(used)} / ${compact(size)} tokens` };
}

/** Text colour per level, from the existing status tokens. */
export const CONTEXT_TEXT: Record<ContextLevel, string> = {
  ok: "text-muted-foreground",
  warning: "text-status-waiting",
  critical: "text-destructive",
};

/** Bar colour per level. */
export const CONTEXT_BAR: Record<ContextLevel, string> = {
  ok: "bg-primary",
  warning: "bg-status-waiting",
  critical: "bg-destructive",
};
