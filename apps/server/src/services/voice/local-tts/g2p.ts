import { normalizeForSpeech } from "./normalize";

/**
 * Kokoro's text frontend for English (§11.3): text to the phonemes Kokoro v1.0 was trained on,
 * so the model is handed phonemes rather than text. Words come from the pronunciation lexicon
 * Kokoro ships (one per accent); words it lacks are built from it where that is safe (plural,
 * past tense, -ing and -ly forms, compounds and camelCase names), and anything else is spelled
 * out letter by letter, so no word is silently dropped.
 */

/** Word -> phonemes (no spaces), from a `word p h o n e s` lexicon file. */
export type Lexicon = Map<string, string>;

export function parseLexicon(text: string): Lexicon {
  const map: Lexicon = new Map();
  for (const line of text.split("\n")) {
    const space = line.indexOf(" ");
    if (space <= 0) continue;
    const word = line.slice(0, space);
    // The first entry for a word wins (it is the most common pronunciation).
    if (!map.has(word)) map.set(word, line.slice(space + 1).replace(/\s+/g, ""));
  }
  return map;
}

/** Kokoro's token symbols, from `tokens.txt` (`<symbol> <id>` per line). */
export function parseTokens(text: string): Set<string> {
  const symbols = new Set<string>();
  for (const line of text.split("\n")) {
    const trimmed = line.replace(/\r$/, "");
    const space = trimmed.lastIndexOf(" ");
    if (space < 0) continue;
    const symbol = trimmed.slice(0, space);
    if (symbol.length > 0) symbols.add(symbol);
  }
  return symbols;
}

/** Words whose lexicon entry is missing or wrong for technical text. */
const EXCEPTIONS: Record<string, string> = {
  a: "ɐ",
  json: "ʤˈAsən",
  yaml: "jˈæməl",
  todo: "tˈudu",
  todos: "tˈuduz",
  readme: "ɹˈidmi",
  repo: "ɹˈɛpO",
  repos: "ɹˈɛpOz",
  config: "kˈɑnfɪɡ",
  configs: "kˈɑnfɪɡz",
  regex: "ɹˈɛʤɛks",
  async: "ˈAsɪŋk",
  boolean: "bˈuliən",
};

/** All-caps words of two or three letters read as words, not spelled. */
const CAPS_WORDS = new Set(
  "OK ON IN IS IT AT AS OF OR TO BY NO UP GO DO WE AN BE HE ME MY SO US AND THE FOR NOT ALL ARE BUT CAN NEW NOW OFF OUT USE YES YOU ADD FIX RUN SET GET PUT HAS HAD WAS ONE TWO".split(
    " ",
  ),
);

const VOICELESS = new Set([..."ptkfθ"]);
const SIBILANT = new Set([..."szʃʒʧʤ"]);
const STRESS = /[ˈˌ]/g;
const lastPhone = (phones: string) => phones.replace(STRESS, "").slice(-1);
const VOWEL_LETTERS = new Set([..."aeiou"]);

export interface FrontendOptions {
  lexicon: Lexicon;
  tokens: Set<string>;
  /** British voices take the British lexicon and its suffix vowels. */
  british?: boolean;
}

/** Turns English text into Kokoro phonemes, sentence by sentence. */
export class KokoroFrontend {
  private readonly lexicon: Lexicon;
  private readonly tokens: Set<string>;
  private readonly british: boolean;
  private readonly letters = new Map<string, string>();

  constructor(opts: FrontendOptions) {
    this.lexicon = opts.lexicon;
    this.tokens = opts.tokens;
    this.british = opts.british === true;
    for (const letter of "abcdefghijklmnopqrstuvwxyz") {
      const phones = letter === "a" ? "ˈA" : opts.lexicon.get(letter);
      this.letters.set(letter, phones ?? "");
    }
  }

  /** Phonemes for one piece of text (already normalised or not), words separated by spaces. */
  phonemize(text: string): string {
    const out: string[] = [];
    const re = /([A-Za-z]+(?:'[A-Za-z]+)*)|([.,!?;:—…()"])/g;
    for (const match of text.matchAll(re)) {
      const [, word, punct] = match;
      if (word) {
        const phones = this.word(word);
        if (phones) out.push(phones);
        continue;
      }
      const mark = punct === "(" || punct === ")" ? "," : punct === '"' ? "" : (punct ?? "");
      if (!mark || out.length === 0) continue;
      const prev = out[out.length - 1] ?? "";
      // One mark per gap; a later full stop or question mark wins over a comma.
      if (/[.,!?;:—…]$/.test(prev)) {
        if (mark !== ",") out[out.length - 1] = prev.slice(0, -1) + mark;
      } else out[out.length - 1] = prev + mark;
    }
    return this.keepKnown(out.join(" "));
  }

  /** Phonemes for one word, or "" when it has nothing to say. */
  word(raw: string): string {
    const lower = raw.toLowerCase();
    if (raw.length === 1) {
      if (lower === "a") return "ɐ";
      if (lower === "i") return this.lexicon.get("i") ?? "ˈI";
      return this.spell(lower);
    }
    if (raw === raw.toUpperCase() && /[A-Z]/.test(raw)) {
      const acronym = raw.replace(/'S$/, "");
      if (acronym.length <= 3 && !CAPS_WORDS.has(acronym)) {
        return this.withPossessive(this.spell(acronym.toLowerCase()), raw !== acronym);
      }
      if (acronym.length <= 5 && !this.known(acronym.toLowerCase())) {
        return this.withPossessive(this.spell(acronym.toLowerCase()), raw !== acronym);
      }
    }
    const direct = EXCEPTIONS[lower] ?? this.lexicon.get(lower) ?? this.inflected(lower);
    if (direct) return direct;
    // camelCase and PascalCase names: CodeDen -> Code Den.
    const parts = raw.split(/(?<=[a-z])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/);
    if (parts.length > 1) return parts.map((p) => this.word(p)).join(" ");
    return this.compound(lower) ?? this.spell(lower.replace(/'/g, ""));
  }

  private known(word: string): boolean {
    return Boolean(EXCEPTIONS[word] ?? this.lexicon.get(word) ?? this.inflected(word));
  }

  private lookup(word: string): string | undefined {
    return EXCEPTIONS[word] ?? this.lexicon.get(word);
  }

  private withPossessive(phones: string, possessive: boolean): string {
    return possessive ? this.addS(phones) : phones;
  }

  /** Inflections the lexicon leaves out, built from their stem. */
  private inflected(word: string): string | undefined {
    const stem = (candidates: string[]) => {
      for (const c of candidates) {
        if (c.length < 2) continue;
        const phones = this.lookup(c);
        if (phones) return phones;
      }
      return undefined;
    };
    const doubled = (w: string) =>
      w.length > 2 && w.at(-1) === w.at(-2) && !VOWEL_LETTERS.has(w.at(-1) ?? "")
        ? w.slice(0, -1)
        : null;
    if (word.endsWith("'s")) {
      const base = this.lookup(word.slice(0, -2)) ?? this.inflected(word.slice(0, -2));
      return base ? this.addS(base) : undefined;
    }
    if (word.endsWith("s'")) return this.lookup(word.slice(0, -1));
    if (word.endsWith("ies")) {
      const base = stem([`${word.slice(0, -3)}y`]);
      if (base) return `${base}z`;
    }
    if (word.endsWith("es")) {
      const base = stem([word.slice(0, -2)]);
      if (base && SIBILANT.has(lastPhone(base))) return this.addS(base);
    }
    if (word.endsWith("s") && !word.endsWith("ss")) {
      const base = stem([word.slice(0, -1)]);
      if (base) return this.addS(base);
    }
    if (word.endsWith("ied")) {
      const base = stem([`${word.slice(0, -3)}y`]);
      if (base) return `${base}d`;
    }
    if (word.endsWith("ed")) {
      const bare = word.slice(0, -2);
      const base = stem([word.slice(0, -1), bare, doubled(bare) ?? ""]);
      if (base) return this.addEd(base);
    }
    if (word.endsWith("ing")) {
      const bare = word.slice(0, -3);
      const base = stem([bare, `${bare}e`, doubled(bare) ?? ""]);
      if (base) return `${base}ɪŋ`;
    }
    if (word.endsWith("ly")) {
      const base = stem([word.slice(0, -2)]);
      if (base) return `${base}li`;
    }
    if (word.endsWith("er")) {
      const bare = word.slice(0, -2);
      const base = stem([bare, `${bare}e`, doubled(bare) ?? ""]);
      if (base) return `${base}${this.british ? "ə" : "ɚ"}`;
    }
    return undefined;
  }

  private addS(base: string): string {
    const last = lastPhone(base);
    if (SIBILANT.has(last)) return `${base}${this.british ? "ɪ" : "ᵻ"}z`;
    return `${base}${VOICELESS.has(last) ? "s" : "z"}`;
  }

  private addEd(base: string): string {
    const last = lastPhone(base);
    if (last === "t" || last === "d") return `${base}${this.british ? "ɪ" : "ᵻ"}d`;
    return `${base}${VOICELESS.has(last) || "ʃsʧ".includes(last) ? "t" : "d"}`;
  }

  /** A word made of up to three known words, each at least three letters: typecheck. */
  private compound(word: string): string | undefined {
    if (word.length < 6 || word.length > 30 || word.includes("'")) return undefined;
    const best: Array<string[] | null> = new Array(word.length + 1).fill(null);
    best[0] = [];
    for (let end = 3; end <= word.length; end++) {
      for (let start = Math.max(0, end - 20); start <= end - 3; start++) {
        const prefix = best[start];
        if (!prefix || prefix.length >= 3) continue;
        const phones =
          this.lookup(word.slice(start, end)) ?? this.inflected(word.slice(start, end));
        if (!phones) continue;
        const current = best[end];
        if (!current || current.length > prefix.length + 1) best[end] = [...prefix, phones];
      }
    }
    const parts = best[word.length];
    return parts && parts.length > 1 ? parts.join(" ") : undefined;
  }

  /** Letter names, for acronyms and words nothing else can read (at most 12 letters). */
  private spell(word: string): string {
    return [...word.replace(/[^a-z]/g, "").slice(0, 12)]
      .map((l) => this.letters.get(l) ?? "")
      .filter(Boolean)
      .join(" ");
  }

  /** Drop any symbol Kokoro has no token for. */
  private keepKnown(phones: string): string {
    let out = "";
    for (const ch of phones) if (ch === " " || this.tokens.has(ch)) out += ch;
    return out.replace(/ {2,}/g, " ").trim();
  }
}

/** Longest piece of text synthesised in one go (Kokoro takes at most 510 tokens). */
export const MAX_SEGMENT_CHARS = 300;
/** A quick start keeps the first piece at most this long, so the first audio comes fast. */
export const QUICK_SEGMENT_CHARS = 60;

function splitAt(text: string, max: number, min: number): [string, string] {
  const window = text.slice(0, max + 1);
  const clause = Math.max(
    window.lastIndexOf(", "),
    window.lastIndexOf("; "),
    window.lastIndexOf(": "),
    window.lastIndexOf(" — "),
  );
  if (clause >= min) return [text.slice(0, clause + 1), text.slice(clause + 1)];
  const space = window.lastIndexOf(" ", Math.min(max, text.length));
  const at = space > min / 2 ? space : max;
  return [text.slice(0, at), text.slice(at)];
}

/**
 * Split text into the pieces synthesised one after another: sentences, with long ones cut at
 * a clause or a word. With `quickStart`, a long first sentence is cut early (at a clause when
 * there is one), so the first audio of a reading is short and ready quickly.
 */
export function segmentText(text: string, opts: { quickStart?: boolean } = {}): string[] {
  const normalized = normalizeForSpeech(text);
  const sentences = normalized
    .split(/(?<=[.!?…])["')\]]*\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => /[A-Za-z]/.test(s));
  const out: string[] = [];
  for (let sentence of sentences) {
    while (sentence.length > 0) {
      const quick = opts.quickStart && out.length === 0;
      const max = quick ? QUICK_SEGMENT_CHARS : MAX_SEGMENT_CHARS;
      if (sentence.length <= max) {
        out.push(sentence);
        break;
      }
      const [head, tail] = splitAt(sentence, max, quick ? 20 : 80);
      out.push(head.trim());
      sentence = tail.trim();
    }
  }
  return out.filter((s) => /[A-Za-z]/.test(s));
}
