import type { FollowupSuggestion, Item, ItemOf, ToolCallItem, ToolKind } from "@codeden/contracts";
import type { TranscriptState, TurnState } from "./reducer";
import { threadItems } from "./reducer";

/** One work entry inside a work group: a tool call or a reasoning block. */
export type WorkEntry = ToolCallItem | ItemOf<"reasoning">;

/** A hook from the user's settings that ran (§12.4). */
export type HookRun = ItemOf<"hook_run">;

/** A step of a work group: a work entry, or a hook run that didn't fail or block. */
export type WorkStep = WorkEntry | HookRun;

/** A row in the rendered transcript. Pure data so it can be virtualised and tested. */
export type TimelineRow =
  | { key: string; type: "user"; item: ItemOf<"user_message"> }
  | { key: string; type: "assistant"; item: ItemOf<"assistant_message">; streaming: boolean }
  | { key: string; type: "work"; turnId: string; entries: WorkStep[]; live: boolean }
  /** A hook run that failed or blocked, on a row of its own so it stands out. */
  | { key: string; type: "hook"; item: HookRun }
  | { key: string; type: "card"; item: Item }
  | {
      key: string;
      type: "turn-end";
      turn: TurnState;
      filesChanged: number;
      durationMs: number | null;
      /** The thread's latest turn (forking from it copies the whole conversation, §9). */
      latest: boolean;
    }
  | { key: string; type: "working"; turn: TurnState };

const CARD_KINDS = new Set<Item["kind"]>([
  "plan",
  "todo_list",
  "approval_request",
  "user_question",
  "subagent",
  "notice",
  "error",
]);

/** True for a hook run that failed or blocked something: it gets a row of its own. */
export function hookStandsOut(run: HookRun): boolean {
  return run.outcome === "failed" || run.outcome === "blocked";
}

/** A step of a work group, once standing-out hook runs are taken out (`hookStandsOut`). */
function isWork(item: Item): item is WorkStep {
  return item.kind === "tool_call" || item.kind === "reasoning" || item.kind === "hook_run";
}

/**
 * Turn an ordered list of items into display rows:
 * - consecutive tool calls and reasoning in the same turn collapse into one work group, with
 *   the hook runs between them (so a hook around every tool call doesn't split the group);
 * - a hook run that failed or blocked gets a row of its own;
 * - plans, todos, approvals, questions, subagents, notices and errors become cards;
 * - follow-ups are not rows (they render as chips above the composer);
 * - a finished turn gets a slim footer, the running turn a "working" row.
 */
export function buildTimeline(state: TranscriptState, threadId: string): TimelineRow[] {
  const entries = threadItems(state, threadId);
  const rows: TimelineRow[] = [];
  let group: { turnId: string; entries: WorkStep[]; firstId: string } | null = null;
  const filesByTurn = new Map<string, Set<string>>();

  const flush = () => {
    if (!group) return;
    const live = group.entries.some((e) => e.status === "in_progress");
    rows.push({
      key: `work:${group.firstId}`,
      type: "work",
      turnId: group.turnId,
      entries: group.entries,
      live,
    });
    group = null;
  };

  const lastTurnRows = (turnId: string | null) => {
    if (!turnId) return;
    const turn = state.turns[turnId];
    if (!turn) return;
    if (turn.status === "running") {
      rows.push({ key: `working:${turnId}`, type: "working", turn });
      return;
    }
    const duration =
      turn.completedAt && turn.startedAt
        ? Date.parse(turn.completedAt) - Date.parse(turn.startedAt)
        : null;
    rows.push({
      key: `end:${turnId}`,
      type: "turn-end",
      turn,
      filesChanged: filesByTurn.get(turnId)?.size ?? 0,
      durationMs: duration,
      latest: state.threads[threadId]?.turnIds.at(-1) === turnId,
    });
  };

  let currentTurn: string | null = null;
  for (const entry of entries) {
    const { item, turnId } = entry;
    // Follow-ups are no rows, and the server's own suggestions for a turn can arrive after the
    // next turn began, so they must not split that turn in two.
    if (item.kind === "followups") continue;
    if (currentTurn !== null && turnId !== currentTurn) {
      flush();
      lastTurnRows(currentTurn);
    }
    currentTurn = turnId;
    if (item.kind === "tool_call" && item.toolKind === "file_edit") {
      const set = filesByTurn.get(turnId) ?? new Set<string>();
      for (const c of item.changes) set.add(c.path);
      filesByTurn.set(turnId, set);
    }
    if (item.kind === "hook_run" && hookStandsOut(item)) {
      flush();
      rows.push({ key: item.id, type: "hook", item });
      continue;
    }
    if (isWork(item)) {
      if (group && group.turnId === turnId) group.entries.push(item);
      else {
        flush();
        group = { turnId, entries: [item], firstId: item.id };
      }
      continue;
    }
    flush();
    if (item.kind === "user_message") rows.push({ key: item.id, type: "user", item });
    else if (item.kind === "assistant_message")
      rows.push({
        key: item.id,
        type: "assistant",
        item,
        streaming: item.status === "in_progress",
      });
    else if (CARD_KINDS.has(item.kind)) rows.push({ key: item.id, type: "card", item });
  }
  flush();
  lastTurnRows(currentTurn);
  return rows;
}

/**
 * True when two rows render the same: the same items (the reducer keeps an unchanged item's
 * object), streaming state and turn facts. `buildTimeline` makes new row objects on every
 * transcript change, so the transcript compares rows with this to re-render only the rows that
 * changed while an agent streams.
 */
export function sameRow(a: TimelineRow, b: TimelineRow): boolean {
  if (a === b) return true;
  if (a.type !== b.type || a.key !== b.key) return false;
  switch (a.type) {
    case "user":
    case "hook":
    case "card":
      return a.item === (b as typeof a).item;
    case "assistant": {
      const o = b as typeof a;
      return a.item === o.item && a.streaming === o.streaming;
    }
    case "work": {
      const o = b as typeof a;
      return (
        a.live === o.live &&
        a.turnId === o.turnId &&
        a.entries.length === o.entries.length &&
        a.entries.every((e, i) => e === o.entries[i])
      );
    }
    case "working":
      return a.turn.startedAt === (b as typeof a).turn.startedAt;
    case "turn-end": {
      const o = b as typeof a;
      return (
        a.turn === o.turn &&
        a.filesChanged === o.filesChanged &&
        a.durationMs === o.durationMs &&
        a.latest === o.latest
      );
    }
  }
}

/** Index of the row showing `itemId` (a work group shows several items), or -1. */
export function rowIndexOfItem(rows: TimelineRow[], itemId: string): number {
  return rows.findIndex((row) => {
    switch (row.type) {
      case "user":
      case "assistant":
      case "hook":
      case "card":
        return row.item.id === itemId;
      case "work":
        return row.entries.some((e) => e.id === itemId);
      default:
        return false;
    }
  });
}

/** A follow-up suggestion still on offer, keyed by its item and position (`<itemId>:<index>`). */
export interface OpenFollowup {
  key: string;
  suggestion: FollowupSuggestion;
}

/** How many of the latest turns with suggestions still offer theirs, and how many chips at most. */
const FOLLOWUP_TURNS = 3;
const MAX_OPEN_FOLLOWUPS = 6;

/**
 * The follow-up suggestions still on offer (§7.5): those of the latest completed turns that
 * suggested some (the last three), newest first, without the ones used or dismissed (`done`),
 * each prompt once, at most six. A suggestion stays until it is used or dismissed, so picking one
 * never drops the others.
 */
export function openFollowups(
  state: TranscriptState,
  threadId: string,
  done: ReadonlySet<string>,
): OpenFollowup[] {
  const thread = state.threads[threadId];
  if (!thread) return [];
  // Each turn's last suggestions.
  const byTurn = new Map<string, ItemOf<"followups">>();
  for (const { item, turnId } of threadItems(state, threadId)) {
    if (item.kind === "followups") byTurn.set(turnId, item);
  }
  const open: OpenFollowup[] = [];
  const prompts = new Set<string>();
  let turns = 0;
  for (const turnId of [...thread.turnIds].reverse()) {
    const item = byTurn.get(turnId);
    if (!item || state.turns[turnId]?.status !== "completed") continue;
    if (++turns > FOLLOWUP_TURNS) break;
    item.suggestions.forEach((suggestion, index) => {
      const key = `${item.id}:${index}`;
      if (open.length >= MAX_OPEN_FOLLOWUPS || done.has(key) || prompts.has(suggestion.prompt)) {
        return;
      }
      prompts.add(suggestion.prompt);
      open.push({ key, suggestion });
    });
  }
  return open;
}

/** Final assistant message of a turn (for read-aloud). */
export function finalAssistantText(state: TranscriptState, turnId: string): string | null {
  const turn = state.turns[turnId];
  if (!turn) return null;
  const items = threadItems(state, turn.threadId).filter((e) => e.turnId === turnId);
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]?.item;
    if (item?.kind === "assistant_message") return item.text;
  }
  return null;
}

const KIND_VERBS: Record<ToolKind, [string, string, string]> = {
  command: ["Ran", "command", "commands"],
  file_edit: ["Edited", "file", "files"],
  file_read: ["Read", "file", "files"],
  search: ["Searched", "time", "times"],
  web: ["Fetched", "page", "pages"],
  mcp: ["Called", "tool", "tools"],
  browser: ["Used the browser", "time", "times"],
  other: ["Ran", "action", "actions"],
};

const KIND_PRIORITY: ToolKind[] = [
  "file_edit",
  "command",
  "browser",
  "mcp",
  "search",
  "file_read",
  "web",
  "other",
];

/**
 * One-sentence summary of a work group, e.g. "Edited 2 files, ran 3 commands and 2 more". Hook
 * runs only name the group when it has nothing else ("3 hooks ran"); the group counts them aside.
 */
export function summarizeWork(steps: WorkStep[]): string {
  const counts = new Map<ToolKind, number>();
  let thoughts = 0;
  const entries = steps.filter((s): s is WorkEntry => s.kind !== "hook_run");
  if (entries.length === 0) return hooksRan(steps.length);
  for (const e of entries) {
    if (e.kind === "reasoning") thoughts++;
    else if (e.toolKind === "file_edit") {
      counts.set("file_edit", (counts.get("file_edit") ?? 0) + Math.max(1, e.changes.length));
    } else counts.set(e.toolKind, (counts.get(e.toolKind) ?? 0) + 1);
  }
  if (counts.size === 0) return thoughts > 1 ? `Thought ${thoughts} times` : "Thought";
  const kinds = KIND_PRIORITY.filter((k) => counts.has(k));
  const parts = kinds.slice(0, 2).map((k, i) => {
    const n = counts.get(k) ?? 0;
    const [verb, one, many] = KIND_VERBS[k];
    const v = i === 0 ? verb : verb.toLowerCase();
    return k === "browser"
      ? `${v} ${n > 1 ? `${n} ${many}` : ""}`.trim()
      : `${v} ${n} ${n === 1 ? one : many}`;
  });
  const rest = kinds.slice(2).reduce((sum, k) => sum + (counts.get(k) ?? 0), 0);
  if (rest > 0) return `${parts.join(", ")} and ${rest} more`;
  return parts.join(" and ").replace(/^(\w)/, (m) => m.toUpperCase());
}

/** "1 hook ran", "3 hooks ran". */
export function hooksRan(n: number): string {
  return `${n} ${n === 1 ? "hook" : "hooks"} ran`;
}

/** What a work group shows, in order: a step, or a run of hooks that succeeded one after another. */
export type WorkSegment =
  | { type: "step"; step: WorkStep }
  | { type: "hooks"; key: string; runs: HookRun[] };

/**
 * The rows of an open work group: consecutive succeeded hook runs collapse into one "3 hooks ran"
 * segment (busy hooks waste no space); every other step, a lone succeeded run included, is its
 * own. Pure.
 */
export function workSegments(steps: WorkStep[]): WorkSegment[] {
  const out: WorkSegment[] = [];
  let batch: HookRun[] = [];
  const flush = () => {
    const [first] = batch;
    if (batch.length === 1 && first) out.push({ type: "step", step: first });
    else if (first) out.push({ type: "hooks", key: `hooks:${first.id}`, runs: batch });
    batch = [];
  };
  for (const step of steps) {
    if (step.kind === "hook_run" && step.outcome === "succeeded") {
      batch.push(step);
      continue;
    }
    flush();
    out.push({ type: "step", step });
  }
  flush();
  return out;
}
