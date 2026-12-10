import { describe, expect, it } from "vitest";
import {
  KokoroFrontend,
  MAX_SEGMENT_CHARS,
  parseLexicon,
  parseTokens,
  QUICK_SEGMENT_CHARS,
  segmentText,
} from "../src/services/voice/local-tts/g2p";
import { normalizeForSpeech, numberToWords } from "../src/services/voice/local-tts/normalize";

const LEXICON = parseLexicon(
  [
    "review ɹ ə v j ˈ u",
    "deploy d ə p l ˈ Y",
    "commit k ə m ˈ ɪ t",
    "configure k ə n f ˈ ɪ ɡ j ə ɹ",
    "fix f ˈ ɪ k s",
    "test t ˈ ɛ s t",
    "type t ˈ I p",
    "check ʧ ˈ ɛ k",
    "code k ˈ O d",
    "den d ˈ ɛ n",
    "quick k w ˈ ɪ k",
    "agent ˈ A ʤ ə n t",
    "the ð ə",
    "is ɪ z",
    "ok ˌ O k ˈ A",
    "i ˈ I",
    ...[..."abcdefghijklmnopqrstuvwxyz"].map((l) => `${l} ${l === "a" ? "A" : `ˈ ${l}`}`),
  ].join("\n"),
);
const TOKENS = parseTokens(
  [..."ɹəvjˈudplYkmɪtnfɡsɛIʧOAzʤðˌ,.!?;:—…Ilɑbcehioqwxy"].map((c, i) => `${c} ${i}`).join("\n"),
);
const fe = new KokoroFrontend({ lexicon: LEXICON, tokens: TOKENS });

describe("speech normalisation", () => {
  it("writes numbers out the way people say them", () => {
    expect(numberToWords("0")).toBe("zero");
    expect(numberToWords("42")).toBe("forty-two");
    expect(numberToWords("1234567")).toBe(
      "one million two hundred thirty-four thousand five hundred sixty-seven",
    );
    expect(normalizeForSpeech("v0.7.13")).toBe("version zero point seven point thirteen");
    expect(normalizeForSpeech("50% of 1,200 runs")).toBe(
      "fifty percent of one thousand two hundred runs",
    );
    // Hyphens between words become spaces: the lexicon has no hyphenated entries.
    expect(normalizeForSpeech("in 2026")).toBe("in twenty twenty six");
    expect(normalizeForSpeech("2026-12-10")).toBe("December tenth, twenty twenty six");
    expect(normalizeForSpeech("at 16:05")).toBe("at sixteen oh five");
    expect(normalizeForSpeech("3.14")).toBe("three point one four");
    expect(normalizeForSpeech("the 21st run")).toBe("the twenty first run");
    expect(normalizeForSpeech("4x faster, 500 MiB, 250ms")).toBe(
      "four times faster, five hundred megabytes, two hundred fifty milliseconds",
    );
    expect(normalizeForSpeech("$5.50")).toBe("five point five zero dollars");
  });

  it("turns symbols, abbreviations and identifiers into words", () => {
    expect(normalizeForSpeech("a & b -> c")).toBe("a and b to c");
    expect(normalizeForSpeech("e.g. the file.ts")).toBe("for example the file dot ts");
    expect(normalizeForSpeech("snake_case and kebab-case")).toBe("snake case and kebab case");
    expect(normalizeForSpeech("see https://github.com/x/y now")).toBe("see github dot com now");
    expect(normalizeForSpeech("wait... yes")).toBe("wait… yes");
  });
});

describe("Kokoro text frontend", () => {
  it("reads lexicon words and builds the inflections the lexicon lacks", () => {
    expect(fe.phonemize("the review")).toBe("ðə ɹəvjˈu");
    expect(fe.word("reviewed")).toBe("ɹəvjˈud");
    expect(fe.word("deployed")).toBe("dəplˈYd");
    expect(fe.word("committed")).toBe("kəmˈɪtᵻd");
    expect(fe.word("configuring")).toBe("kənfˈɪɡjəɹɪŋ");
    expect(fe.word("fixes")).toBe("fˈɪksᵻz");
    expect(fe.word("tests")).toBe("tˈɛsts");
    expect(fe.word("agent's")).toBe("ˈAʤənts");
  });

  it("splits names, spells acronyms and never drops an unknown word", () => {
    expect(fe.word("CodeDen")).toBe("kˈOd dˈɛn");
    expect(fe.word("typecheck")).toBe("tˈIp ʧˈɛk");
    expect(fe.word("API")).toBe("ˈA ˈp ˈI");
    expect(fe.word("OK")).toBe("ˌOkˈA");
    expect(fe.word("zxq")).toBe("ˈz ˈx ˈq");
  });

  it("keeps one punctuation mark per pause and drops symbols Kokoro has no token for", () => {
    expect(fe.phonemize("the test, (the fix).")).toBe("ðə tˈɛst, ðə fˈɪks.");
    expect(fe.phonemize("ok!!")).toBe("ˌOkˈA!");
  });
});

describe("segmenting text for synthesis", () => {
  it("splits sentences and keeps every piece within Kokoro's limits", () => {
    const long = `${"word ".repeat(150)}end.`;
    const parts = segmentText(`First one. Second one? ${long}`);
    expect(parts.slice(0, 2)).toEqual(["First one.", "Second one?"]);
    for (const p of parts) expect(p.length).toBeLessThanOrEqual(MAX_SEGMENT_CHARS);
    expect(parts.join(" ").replace(/\s+/g, " ")).toContain("word word");
  });

  it("makes the first piece short for a quick start, at a clause when there is one", () => {
    const text =
      "I reviewed the pull request carefully, and then I deployed the new version to the staging servers.";
    const [first, ...rest] = segmentText(text, { quickStart: true });
    expect(first).toBe("I reviewed the pull request carefully,");
    expect((first ?? "").length).toBeLessThanOrEqual(QUICK_SEGMENT_CHARS);
    expect(rest.join(" ")).toBe("and then I deployed the new version to the staging servers.");
    expect(segmentText(text)).toEqual([text]);
  });
});
