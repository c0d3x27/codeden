import type { ToolCallItem } from "@codeden/contracts";
import { toJson } from "./text";

/** A tool call a model wrote into its reply as text instead of making it. */
export interface TextToolCall {
  name: string;
  input: Record<string, unknown>;
  /** The block as the model wrote it. */
  raw: string;
}

const BLOCK = /<tool_call>([\s\S]*?)<\/tool_call>/g;
const FUNCTION = /^\s*<function=([^>\s]+)>([\s\S]*?)<\/function>\s*$/;
const PARAMETER = /<parameter=([^>\s]+)>([\s\S]*?)<\/parameter>/g;

/** A parameter's value: JSON when it reads as an array or object, else the text. */
function paramValue(text: string): unknown {
  const value = text.replace(/^\r?\n/, "").replace(/\r?\n$/, "");
  const trimmed = value.trim();
  if (/^[[{]/.test(trimmed)) {
    try {
      return JSON.parse(trimmed);
    } catch {
      // Not JSON after all: keep the text.
    }
  }
  return value;
}

function parseBody(body: string): Omit<TextToolCall, "raw"> | undefined {
  const fn = FUNCTION.exec(body);
  if (fn?.[1]) {
    const input: Record<string, unknown> = {};
    for (const m of (fn[2] ?? "").matchAll(PARAMETER)) {
      if (m[1]) input[m[1]] = paramValue(m[2] ?? "");
    }
    return { name: fn[1], input };
  }
  try {
    const json = JSON.parse(body.trim()) as { name?: unknown; arguments?: unknown };
    if (typeof json.name !== "string" || !json.name) return undefined;
    const args = json.arguments;
    const input =
      args && typeof args === "object" && !Array.isArray(args)
        ? (args as Record<string, unknown>)
        : {};
    return { name: json.name, input };
  } catch {
    return undefined;
  }
}

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const INLINE_CODE = /(`+)[^`]*?\1/g;

/** [start, end) ranges of Markdown code: fenced blocks (an unclosed one runs to the end) and inline spans. */
function codeRanges(text: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  let open: { start: number; fence: string } | undefined;
  let pos = 0;
  for (const line of text.split("\n")) {
    const end = pos + line.length + 1;
    const fence = FENCE.exec(line)?.[1];
    if (!open && fence) open = { start: pos, fence };
    else if (open && fence && fence[0] === open.fence[0] && fence.length >= open.fence.length) {
      if (!line.trim().slice(fence.length)) {
        ranges.push([open.start, end]);
        open = undefined;
      }
    } else if (!open) {
      for (const m of line.matchAll(INLINE_CODE)) {
        ranges.push([pos + m.index, pos + m.index + m[0].length]);
      }
    }
    pos = end;
  }
  if (open) ranges.push([open.start, text.length]);
  return ranges;
}

/**
 * Whether the block at `[start, end)` stands on its own lines, as a model writes a call it meant
 * to make: at most three spaces before it on its line and nothing after it. One mentioned in a
 * sentence, quoted (`> `) or in an indented code block is an example, not a call.
 */
function ownLines(text: string, start: number, end: number): boolean {
  const lineStart = text.lastIndexOf("\n", start - 1) + 1;
  const lineEnd = text.indexOf("\n", end);
  const before = text.slice(lineStart, start);
  const after = text.slice(end, lineEnd === -1 ? text.length : lineEnd);
  return /^ {0,3}$/.test(before) && after.trim() === "";
}

/**
 * Split a reply into its prose and the complete `<tool_call>` blocks written in it (the
 * `<function=…><parameter=…>` form and the `{"name", "arguments"}` form). A model whose tool
 * calls its server failed to parse writes them this way; they were never run. A block that
 * parses as neither form, is cut off, sits in Markdown code or a quote, or shares its line with
 * other text (an example or a mention) stays in the prose.
 */
export function splitTextToolCalls(text: string): { prose: string; calls: TextToolCall[] } {
  if (!text.includes("<tool_call>")) return { prose: text, calls: [] };
  const code = codeRanges(text);
  const calls: TextToolCall[] = [];
  const prose = text.replace(BLOCK, (raw, body: string, offset: number) => {
    if (code.some(([start, end]) => offset >= start && offset < end)) return raw;
    if (!ownLines(text, offset, offset + raw.length)) return raw;
    const call = parseBody(body);
    if (!call) return raw;
    calls.push({ ...call, raw });
    return "";
  });
  return calls.length ? { prose: prose.trim(), calls } : { prose: text, calls: [] };
}

/** What tells the model that calls it wrote as text never ran, so it makes them for real. */
export function textCallCorrection(names: readonly string[]): string {
  const listed = [...new Set(names)].map((name) => `\`${name}\``).join(", ");
  return `Your last reply wrote a tool call as text (${listed}), so it did not run. Make that call now as a real tool call, with the same arguments and the tool's exact name from your tool list (CodeDen's tools start with \`codeden_\`). Do not repeat calls that already ran. If no tool in your list fits, say so in plain words.`;
}

/**
 * A text tool call as a failed `tool_call` item: shown with its arguments, marked as not run,
 * with the block exactly as the model wrote it as its output, so nothing of the reply is lost.
 */
export function textCallItem(id: string, call: TextToolCall): ToolCallItem {
  return {
    id,
    kind: "tool_call",
    toolKind: "other",
    status: "failed",
    toolName: call.name,
    title: `${call.name} (written as text, not run)`,
    input: toJson(call.input),
    output: { text: call.raw, truncated: false },
    error: {
      code: "tool_call_as_text",
      message: `The model wrote this ${call.name} call into its reply as text, so it never ran.`,
    },
  };
}
