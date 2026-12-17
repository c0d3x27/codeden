import { existsSync } from "node:fs";
import { type Project, type Session, STT_CONTEXT_MAX_CHARS } from "@codeden/contracts";
import { and, desc, eq, inArray } from "drizzle-orm";
import type { Db } from "../../../db/client";
import { items } from "../../../db/schema";
import { CODING_TERMS } from "./coding-terms";
import { projectVocabulary } from "./project-vocabulary";

/**
 * What local Whisper is told before each dictated clip (§11.3), so project words come out
 * spelled right: a glossary (the project's well-known packages and scripts, common coding
 * terms, identifiers and file names from the session's recent messages, the project's name),
 * then the end of the text written before the clip. Whisper reads the prompt as the
 * text that came before and keeps its last 224 tokens, so the most useful words go last.
 */

export interface DictationHintsDeps {
  db: Db;
  findSession: (id: string) => Session | undefined;
  findProject: (id: string) => Project | undefined;
}

export interface DictationHintsQuery {
  sessionId?: string;
  projectId?: string;
  /** Text written before the clip (the composer's draft so far). */
  context?: string;
}

/**
 * Glossary length, in characters (about 150 Whisper tokens of identifier-heavy text). Longer
 * glossaries scored worse on recorded coding phrases: a few dozen well-chosen words help most.
 */
const GLOSSARY_MAX_CHARS = 450;
/** How much of the text before the clip goes after the glossary. */
const CONTEXT_CHARS = 240;
/** Recent messages read for identifiers. */
const RECENT_MESSAGES = 40;
const MAX_SESSION_TERMS = 24;
/** A glossary is reused for this long: one dictation sends a clip every few seconds. */
const CACHE_MS = 30_000;

const FILE_NAME =
  /\b[\w.-]+\.(?:tsx?|jsx?|mjs|cjs|json|md|css|scss|html|py|rs|go|java|kt|swift|rb|php|cs|cpp|h|ya?ml|toml|sql|sh)\b/g;
const CAMEL_CASE = /\b[a-z]+(?:[A-Z][a-z0-9]*)+\b|\b[A-Z][a-z0-9]+(?:[A-Z][a-z0-9]*)+\b/g;
const SNAKE_CASE = /\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/g;
const CODE_SPAN = /`([^`\n]{2,60})`/g;

/** Identifiers and file names in messages, most frequent (then most recent) last. */
export function sessionTerms(messages: readonly string[]): string[] {
  const scores = new Map<string, number>();
  messages.forEach((text, i) => {
    // Newer messages (first in the list) weigh more.
    const weight = 1 + (messages.length - i) / messages.length;
    const found = new Set<string>();
    for (const m of text.matchAll(CODE_SPAN)) {
      const span = (m[1] ?? "").trim().replace(/\(\)$/, "");
      // A path is said by its file name; a span with spaces is code, not a word.
      const word = span.split(/[\\/]/).pop() ?? span;
      if (word && !/\s/.test(word) && word.length <= 40) found.add(word);
    }
    for (const re of [FILE_NAME, CAMEL_CASE, SNAKE_CASE]) {
      for (const m of text.matchAll(re)) found.add(m[0]);
    }
    for (const term of found) scores.set(term, (scores.get(term) ?? 0) + weight);
  });
  return [...scores.entries()]
    .sort((a, b) => a[1] - b[1])
    .slice(-MAX_SESSION_TERMS)
    .map(([term]) => term);
}

/** Join terms, least important first, keeping the most important ones that fit. */
export function glossary(terms: readonly string[], maxChars = GLOSSARY_MAX_CHARS): string {
  const seen = new Set<string>();
  const kept: string[] = [];
  let length = 0;
  for (let i = terms.length - 1; i >= 0; i--) {
    const term = terms[i]?.trim() ?? "";
    const key = term.toLowerCase();
    if (!term || seen.has(key) || /[\n<>]/.test(term)) continue;
    if (length + term.length + 2 > maxChars) break;
    seen.add(key);
    kept.unshift(term);
    length += term.length + 2;
  }
  return kept.join(", ");
}

/** The end of the text before the clip, from a word boundary. */
export function contextTail(text: string, maxChars = CONTEXT_CHARS): string {
  const clean = text.slice(-STT_CONTEXT_MAX_CHARS).replace(/\s+/g, " ").trim();
  if (clean.length <= maxChars) return clean;
  const tail = clean.slice(-maxChars);
  const space = tail.indexOf(" ");
  return space > 0 ? tail.slice(space + 1) : tail;
}

export class DictationHints {
  private readonly cache = new Map<string, { at: number; glossary: string }>();

  constructor(private readonly deps: DictationHintsDeps) {}

  /** Whisper's prompt for one clip; empty when there is nothing to say. */
  prompt(query: DictationHintsQuery): string {
    const words = this.glossaryFor(query);
    const before = query.context ? contextTail(query.context) : "";
    return [words && `${words}.`, before].filter(Boolean).join(" ");
  }

  private glossaryFor({ sessionId, projectId }: DictationHintsQuery): string {
    const key = sessionId ? `s:${sessionId}` : projectId ? `p:${projectId}` : "-";
    const cached = this.cache.get(key);
    if (cached && Date.now() - cached.at < CACHE_MS) return cached.glossary;
    const words = glossary(this.terms(sessionId, projectId));
    this.cache.set(key, { at: Date.now(), glossary: words });
    if (this.cache.size > 50) this.cache.delete(this.cache.keys().next().value ?? key);
    return words;
  }

  /** Every term, least important first. */
  private terms(sessionId?: string, projectId?: string): string[] {
    const session = sessionId ? this.deps.findSession(sessionId) : undefined;
    const id = session?.projectId ?? projectId;
    const project = id ? this.deps.findProject(id) : undefined;
    const dir = session?.cwd ?? project?.path;
    const local = dir && existsSync(dir) ? projectVocabulary(dir) : null;
    const recent = session ? sessionTerms(this.recentMessages(session.id)) : [];
    const names = [
      project?.kind === "github" ? project.github.repo : null,
      project?.name ?? null,
    ].filter((n): n is string => Boolean(n));
    return [
      ...(local?.packages ?? []).reverse(),
      ...(local?.scripts ?? []),
      ...CODING_TERMS,
      ...recent,
      ...names,
    ];
  }

  /** The text of the session's latest messages, newest first. */
  private recentMessages(sessionId: string): string[] {
    const rows = this.deps.db
      .select()
      .from(items)
      .where(
        and(
          eq(items.sessionId, sessionId),
          inArray(items.kind, ["user_message", "assistant_message"]),
        ),
      )
      .orderBy(desc(items.position))
      .limit(RECENT_MESSAGES)
      .all();
    return rows.flatMap((row) =>
      row.data.kind === "user_message"
        ? [row.data.input.text]
        : row.data.kind === "assistant_message"
          ? [row.data.text]
          : [],
    );
  }
}
