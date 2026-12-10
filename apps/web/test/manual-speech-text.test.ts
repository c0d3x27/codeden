import { READ_ALOUD_FULL_MAX_CHARS } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import {
  CODE_SKIPPED,
  chunkSpeech,
  hasSpeakableText,
  MANUAL_CHUNK_MAX_CHARS,
  manualSpeechParagraphs,
} from "@/lib/voice/manual-speech-text";

const speak = (md: string, skipCode = true) => manualSpeechParagraphs(md, { skipCode });

/** A long report with numbered, unique sentences, so loss or repetition is detectable. */
function report(sentences: number): string {
  const parts: string[] = ["# Long report", ""];
  for (let i = 0; i < sentences; i++) {
    parts.push(`Sentence number ${i} explains step ${i} of the migration in plain words.`);
    if (i % 7 === 6) parts.push("");
  }
  return parts.join("\n");
}

describe("manualSpeechParagraphs", () => {
  it("reads headings, list items and paragraphs as separate pauses", () => {
    expect(
      speak(
        "## Summary\n\nI fixed the bug\nand added a test.\n\n- First item\n- Second item!\n1. Numbered",
      ),
    ).toEqual([
      "Summary.",
      "I fixed the bug and added a test.",
      "First item.",
      "Second item!",
      "Numbered.",
    ]);
  });

  it("reads table cells row by row and drops the separator", () => {
    expect(speak("| Name | Status |\n| --- | :---: |\n| api | **green** |\n| web | red |")).toEqual(
      ["Name, Status.", "api, green.", "web, red."],
    );
  });

  it("keeps link text, drops destinations and reads bare addresses as their host", () => {
    expect(
      speak(
        "See [the docs](https://example.com/a/b?c=1) and https://www.github.com/x/y/pull/3. ![logo](x.png) Also <https://foo.dev/z>.",
      ),
    ).toEqual(["See the docs and github.com. Also foo.dev."]);
  });

  it("skips fenced code by default and reads it when asked", () => {
    const md = "Run this:\n\n```bash\npnpm test\n```\n\nThen check.\n\n~~~\nmore code\n~~~";
    expect(speak(md)).toEqual(["Run this:", CODE_SKIPPED, "Then check.", CODE_SKIPPED]);
    expect(speak(md, false)).toEqual(["Run this:", "pnpm test", "Then check.", "more code"]);
    // An unclosed fence (a cut-off message) runs to the end and still counts as code.
    expect(speak("Intro.\n```ts\nconst a = 1;")).toEqual(["Intro.", CODE_SKIPPED]);
  });

  it("keeps inline technical terms intact while removing emphasis", () => {
    expect(
      speak(
        "Set `max_file_mb` in **settings.json**; the *new* __flag__ and snake_case_name stay. ~~old~~",
      ),
    ).toEqual(["Set max_file_mb in settings.json; the new flag and snake_case_name stay. old"]);
    expect(speak("Use `a*b*c` and 2 * 3 * 4.")).toEqual(["Use a*b*c and 2 * 3 * 4."]);
  });

  it("drops quotes markers, rules, html and reference definitions", () => {
    expect(
      speak(
        "> Quoted line\n\n---\n\n<details><summary>More</summary>\n\n[ref]: https://x.y\n\nEnd.",
      ),
    ).toEqual(["Quoted line", "More", "End."]);
  });

  it("knows when there is nothing worth reading", () => {
    expect(hasSpeakableText("```ts\nconst a = 1;\n```", true)).toBe(false);
    expect(hasSpeakableText("```ts\nconst a = 1;\n```", false)).toBe(true);
    expect(hasSpeakableText("   ", true)).toBe(false);
    expect(hasSpeakableText("Done.", true)).toBe(true);
  });
});

describe("chunkSpeech", () => {
  const joined = (parts: string[]) => parts.join(" ").replace(/\s+/g, " ").trim();

  it("reads a message over the finished-turn cap in full, in order, without loss", () => {
    const md = report(120);
    const paragraphs = speak(md);
    const chunks = chunkSpeech(paragraphs);
    const text = joined(chunks);
    expect(text.length).toBeGreaterThan(READ_ALOUD_FULL_MAX_CHARS);
    expect(text).toBe(joined(paragraphs));
    for (const chunk of chunks) expect(chunk.length).toBeLessThanOrEqual(MANUAL_CHUNK_MAX_CHARS);
    // Every sentence appears exactly once, in order.
    let at = -1;
    for (let i = 0; i < 120; i++) {
      const needle = `Sentence number ${i} explains`;
      const found = text.indexOf(needle);
      expect(found).toBeGreaterThan(at);
      expect(text.indexOf(needle, found + 1)).toBe(-1);
      at = found;
    }
  });

  it("handles a synthetic response over 30,000 characters", () => {
    const md = report(500);
    expect(md.length).toBeGreaterThan(30_000);
    const paragraphs = speak(md);
    const chunks = chunkSpeech(paragraphs);
    expect(joined(chunks)).toBe(joined(paragraphs));
    expect(joined(chunks)).toContain("Sentence number 499 explains step 499");
    expect(chunks.every((c) => c.length > 0 && c.length <= MANUAL_CHUNK_MAX_CHARS)).toBe(true);
  });

  it("splits a sentence with no stops at clauses, then words, then cuts a giant word", () => {
    const long = `${"alpha beta gamma, ".repeat(40)}end`;
    const giant = "x".repeat(700);
    const chunks = chunkSpeech([long, giant], 100);
    const squash = (s: string) => s.replace(/\s/g, "");
    expect(squash(chunks.join(" "))).toBe(squash(long + giant));
    expect(joined(chunks.slice(0, -7))).toBe(long);
    expect(chunks.every((c) => c.length <= 100)).toBe(true);
    expect(chunks.slice(-7).join("")).toBe(giant);
  });

  it("starts each paragraph in a new chunk and ignores empty ones", () => {
    expect(chunkSpeech(["One.", "", "  Two.  "])).toEqual(["One.", "Two."]);
  });
});
