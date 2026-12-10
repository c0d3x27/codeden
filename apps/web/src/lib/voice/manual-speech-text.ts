/**
 * Text for reading one assistant message aloud on demand (§11.3). Unlike the finished-turn
 * read-aloud, the whole message is read: nothing is summarised or capped. Markdown becomes
 * speakable paragraphs (headings, list items and table rows each their own), and long
 * paragraphs are cut into chunks at sentence boundaries so the browser speaks them one by one.
 * The stored message is never changed.
 */

/** Said in place of a fenced code block that is skipped. */
export const CODE_SKIPPED = "Code block skipped.";

/** Longest chunk handed to the speech engine in one utterance. */
export const MANUAL_CHUNK_MAX_CHARS = 280;

const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const HEADING = /^ {0,3}#{1,6}\s+(.*?)\s*#*\s*$/;
const LIST_ITEM = /^\s*(?:[-*+]|\d{1,9}[.)])\s+(?:\[[ xX]\]\s+)?(.*)$/;
const RULE = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
const TABLE_SEPARATOR = /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/;
const REFERENCE_DEFINITION = /^ {0,3}\[[^\]]+\]:\s+\S+/;

/** A URL's host, for reading a raw link without its whole address. */
function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "link";
  }
}

/** Ends `text` with punctuation so the voice pauses after a heading, item or row. */
function closed(text: string): string {
  return /[.!?:;,…]$/.test(text) ? text : `${text}.`;
}

/** Placeholder around protected inline code (a private-use character, never in real text). */
const MARK = String.fromCharCode(0xe000);
const MARKED = new RegExp(`${MARK}(\\d+)${MARK}`, "g");

/** Inline markdown to plain words: links keep their text, raw addresses become their host. */
export function inlineToSpeech(line: string): string {
  const code: string[] = [];
  let text = line.replace(/(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g, (_m, _ticks, body: string) => {
    code.push(body.trim());
    return `${MARK}${code.length - 1}${MARK}`;
  });
  text = text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\((?:[^()]|\([^)]*\))*\)/g, "$1")
    .replace(/\[([^\]]+)\]\[[^\]]*\]/g, "$1")
    .replace(/\[\^[^\]]+\]/g, "")
    .replace(/<(https?:\/\/[^>\s]+)>/g, (_m, url: string) => hostOf(url))
    .replace(/\bhttps?:\/\/[^\s<>()]+[^\s<>().,;:!?'"]/g, (url) => hostOf(url))
    .replace(/<\/?[a-zA-Z][^>]*>/g, " ")
    .replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, "$2")
    .replace(/(^|[^\w*])\*(?=\S)([^*\n]*?\S)\*(?![\w*])/g, "$1$2")
    .replace(/(^|[^\w])_(?=\S)([^_\n]*?\S)_(?!\w)/g, "$1$2")
    .replace(/~~(?=\S)([\s\S]*?\S)~~/g, "$1")
    .replace(/\\([\\`*_{}[\]()#+\-.!|~>])/g, "$1");
  text = text.replace(MARKED, (_m, i: string) => code[Number(i)] ?? "");
  return text.replace(/\s+/g, " ").trim();
}

function tableCells(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split(/(?<!\\)\|/)
    .map((cell) => inlineToSpeech(cell.replace(/\\\|/g, "|")))
    .filter(Boolean);
}

/**
 * The message as paragraphs to speak, in order. Fenced code is left out (one short note in its
 * place) unless `skipCode` is false, when its lines are read as written.
 */
export function manualSpeechParagraphs(
  markdown: string,
  opts: { skipCode: boolean } = { skipCode: true },
): string[] {
  const out: string[] = [];
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  let prose: string[] = [];
  const flush = () => {
    const text = inlineToSpeech(prose.join(" "));
    if (text) out.push(text);
    prose = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const fence = FENCE.exec(line);
    if (fence?.[1]) {
      flush();
      const marker = fence[1];
      const body: string[] = [];
      for (i++; i < lines.length; i++) {
        const next = lines[i] ?? "";
        if (next.trim().startsWith(marker)) break;
        body.push(next);
      }
      if (opts.skipCode) {
        if (out.at(-1) !== CODE_SKIPPED) out.push(CODE_SKIPPED);
      } else {
        const code = body.map((l) => l.trim()).filter(Boolean);
        if (code.length > 0) out.push(code.join(" "));
      }
      continue;
    }
    const unquoted = line.replace(/^\s*(?:>\s?)+/, "");
    if (!unquoted.trim()) {
      flush();
      continue;
    }
    if (RULE.test(unquoted) || REFERENCE_DEFINITION.test(unquoted)) {
      flush();
      continue;
    }
    const heading = HEADING.exec(unquoted);
    if (heading) {
      flush();
      const text = inlineToSpeech(heading[1] ?? "");
      if (text) out.push(closed(text));
      continue;
    }
    if (unquoted.trim().startsWith("|") || (unquoted.includes("|") && isTableAt(lines, i))) {
      flush();
      if (TABLE_SEPARATOR.test(unquoted)) continue;
      const cells = tableCells(unquoted);
      if (cells.length > 0) out.push(closed(cells.join(", ")));
      continue;
    }
    if (TABLE_SEPARATOR.test(unquoted) && unquoted.includes("|")) continue;
    const item = LIST_ITEM.exec(unquoted);
    if (item) {
      flush();
      const text = inlineToSpeech(item[1] ?? "");
      if (text) out.push(closed(text));
      continue;
    }
    prose.push(unquoted.trim());
  }
  flush();
  return out;
}

/** A pipe row starts a table when the next line is its separator, or continues one above. */
function isTableAt(lines: string[], i: number): boolean {
  const next = lines[i + 1] ?? "";
  const prev = lines[i - 1] ?? "";
  return (
    (TABLE_SEPARATOR.test(next) && next.includes("|")) ||
    (TABLE_SEPARATOR.test(prev) && prev.includes("|"))
  );
}

/** Split one over-long piece at word boundaries (a single over-long word is cut). */
function splitWords(text: string, max: number): string[] {
  const out: string[] = [];
  let current = "";
  for (const word of text.split(" ")) {
    if (word.length > max) {
      if (current) out.push(current);
      current = "";
      for (let at = 0; at < word.length; at += max) out.push(word.slice(at, at + max));
      continue;
    }
    const next = current ? `${current} ${word}` : word;
    if (next.length > max && current) {
      out.push(current);
      current = word;
    } else current = next;
  }
  if (current) out.push(current);
  return out;
}

/** Pack `pieces` (in order) into chunks of at most `max` characters, joined by spaces. */
function pack(pieces: string[], max: number, fallback: (piece: string) => string[]): string[] {
  const out: string[] = [];
  let current = "";
  for (const piece of pieces) {
    if (piece.length > max) {
      if (current) out.push(current);
      current = "";
      out.push(...fallback(piece));
      continue;
    }
    const next = current ? `${current} ${piece}` : piece;
    if (next.length > max && current) {
      out.push(current);
      current = piece;
    } else current = next;
  }
  if (current) out.push(current);
  return out;
}

/**
 * Cut paragraphs into chunks of at most `max` characters, in order, at sentence boundaries,
 * then at clause boundaries, then between words. Each paragraph starts a new chunk. Joining the
 * chunks with spaces gives back the paragraphs joined with spaces: nothing is lost or repeated.
 */
export function chunkSpeech(paragraphs: string[], max = MANUAL_CHUNK_MAX_CHARS): string[] {
  const chunks: string[] = [];
  for (const raw of paragraphs) {
    const paragraph = raw.replace(/\s+/g, " ").trim();
    if (!paragraph) continue;
    if (paragraph.length <= max) {
      chunks.push(paragraph);
      continue;
    }
    const sentences = paragraph.split(/(?<=[.!?…])\s+/);
    chunks.push(
      ...pack(sentences, max, (sentence) =>
        pack(sentence.split(/(?<=[,;:])\s+/), max, (clause) => splitWords(clause, max)),
      ),
    );
  }
  return chunks;
}

/** Whether a message has anything worth reading (more than skipped code). */
export function hasSpeakableText(markdown: string, skipCode: boolean): boolean {
  return manualSpeechParagraphs(markdown, { skipCode }).some((p) => p !== CODE_SKIPPED);
}
