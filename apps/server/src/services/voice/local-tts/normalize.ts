/**
 * Text normalisation for local Kokoro (§11.3): Kokoro reads words through a pronunciation
 * lexicon, which has no digits, symbols or abbreviations, so they are written out as words
 * first ("50%" -> "fifty percent", "v0.7.13" -> "version zero point seven point thirteen").
 * English only, like the voices CodeDen offers.
 */

const ONES = [
  "zero",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
  "eleven",
  "twelve",
  "thirteen",
  "fourteen",
  "fifteen",
  "sixteen",
  "seventeen",
  "eighteen",
  "nineteen",
];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const SCALES = ["", "thousand", "million", "billion", "trillion", "quadrillion"];

function under1000(n: number): string {
  const words: string[] = [];
  const hundreds = Math.floor(n / 100);
  const rest = n % 100;
  if (hundreds > 0) words.push(`${ONES[hundreds]} hundred`);
  if (rest > 0 || hundreds === 0) {
    if (rest < 20) words.push(ONES[rest] ?? "");
    else {
      const ones = rest % 10;
      words.push(ones ? `${TENS[Math.floor(rest / 10)]}-${ONES[ones]}` : (TENS[rest / 10] ?? ""));
    }
  }
  return words.join(" ");
}

/** A whole number in words: `1234` -> "one thousand two hundred thirty-four". */
export function numberToWords(digits: string): string {
  const clean = digits.replace(/^0+(?=\d)/, "");
  // Past the named scales, read the digits one by one (ids, hashes).
  if (clean.length > SCALES.length * 3) return digitsToWords(clean);
  if (clean === "0") return "zero";
  const groups: number[] = [];
  for (let end = clean.length; end > 0; end -= 3) {
    groups.unshift(Number(clean.slice(Math.max(0, end - 3), end)));
  }
  const words: string[] = [];
  groups.forEach((group, i) => {
    if (group === 0) return;
    const scale = SCALES[groups.length - 1 - i];
    words.push(scale ? `${under1000(group)} ${scale}` : under1000(group));
  });
  return words.join(" ");
}

/** Each digit on its own: `07` -> "zero seven". */
export function digitsToWords(digits: string): string {
  return [...digits].map((d) => ONES[Number(d)] ?? "").join(" ");
}

const ORDINAL_WORDS: Record<string, string> = {
  one: "first",
  two: "second",
  three: "third",
  five: "fifth",
  eight: "eighth",
  nine: "ninth",
  twelve: "twelfth",
};

/** `21` -> "twenty-first". */
export function ordinalToWords(digits: string): string {
  const words = numberToWords(digits);
  const match = /([a-z]+)$/.exec(words);
  const last = match?.[1] ?? "";
  const head = words.slice(0, words.length - last.length);
  const ordinal =
    ORDINAL_WORDS[last] ?? (last.endsWith("y") ? `${last.slice(0, -1)}ieth` : `${last}th`);
  return head + ordinal;
}

/** Four-digit years as people say them: 1999 -> "nineteen ninety-nine", 2026 -> "twenty twenty-six". */
export function yearToWords(year: number): string {
  if (year % 1000 === 0 || (year >= 2000 && year < 2010)) return numberToWords(String(year));
  const high = Math.floor(year / 100);
  const low = year % 100;
  if (low === 0) return `${numberToWords(String(high))} hundred`;
  return `${numberToWords(String(high))} ${low < 10 ? `oh ${ONES[low]}` : numberToWords(String(low))}`;
}

/** A decimal: `3.14` -> "three point one four". */
function decimalToWords(whole: string, fraction: string): string {
  return `${numberToWords(whole.replace(/,/g, ""))} point ${digitsToWords(fraction)}`;
}

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

const UNITS: Record<string, string> = {
  ms: "milliseconds",
  s: "seconds",
  sec: "seconds",
  min: "minutes",
  h: "hours",
  kb: "kilobytes",
  mb: "megabytes",
  gb: "gigabytes",
  tb: "terabytes",
  kib: "kilobytes",
  mib: "megabytes",
  gib: "gigabytes",
  hz: "hertz",
  khz: "kilohertz",
  ghz: "gigahertz",
  fps: "frames per second",
  px: "pixels",
};
const UNIT_PATTERN = Object.keys(UNITS)
  .sort((a, b) => b.length - a.length)
  .join("|");

const ABBREVIATIONS: Array<[RegExp, string]> = [
  [/\be\.g\./gi, "for example"],
  [/\bi\.e\./gi, "that is"],
  [/\betc\./gi, "et cetera"],
  [/\bvs\.?(?=\s)/gi, "versus"],
  [/\bapprox\./gi, "approximately"],
];

const CURRENCY: Record<string, string> = { $: "dollars", "€": "euros", "£": "pounds" };

const num = (raw: string) => numberToWords(raw.replace(/,/g, ""));
const amount = (whole: string, fraction: string | undefined) =>
  fraction ? decimalToWords(whole, fraction) : num(whole);

/** Write numbers, units, symbols and abbreviations out as English words. */
export function normalizeForSpeech(input: string): string {
  let text = input.normalize("NFKC").replace(/[’‘]/g, "'").replace(/[“”]/g, '"');
  for (const [re, words] of ABBREVIATIONS) text = text.replace(re, words);
  text = text
    // Links: the site's name is enough.
    .replace(/\bhttps?:\/\/([^\s/]+)\S*/gi, (_, host: string) => host.replace(/^www\./, ""))
    // 2026-12-10
    .replace(/\b(\d{4})-(\d{2})-(\d{2})\b/g, (whole, y: string, m: string, d: string) => {
      const month = MONTHS[Number(m) - 1];
      const day = Number(d);
      if (!month || day < 1 || day > 31) return whole;
      return `${month} ${ordinalToWords(String(day))}, ${yearToWords(Number(y))}`;
    })
    // 16:44
    .replace(/\b(\d{1,2}):(\d{2})\b/g, (_, h: string, m: string) =>
      m === "00"
        ? `${num(h)} hundred`
        : `${num(h)} ${m.startsWith("0") ? `oh ${digitsToWords(m.slice(1))}` : num(m)}`,
    )
    // $5, €1,200.50
    .replace(
      /([$€£])(\d[\d,]*)(?:\.(\d+))?/g,
      (_, sym: string, whole: string, fraction: string | undefined) =>
        `${amount(whole, fraction)} ${CURRENCY[sym] ?? ""}`,
    )
    // 50%
    .replace(
      /(\d[\d,]*)(?:\.(\d+))?\s?%/g,
      (_, whole: string, fraction: string | undefined) => `${amount(whole, fraction)} percent`,
    )
    // v0.7.13, 1.2.3
    .replace(/\b(v)?(\d+(?:\.\d+){2,})\b/gi, (_, v: string | undefined, version: string) => {
      const spoken = version.split(".").map(num).join(" point ");
      return v ? `version ${spoken}` : spoken;
    })
    // 1st, 22nd
    .replace(/\b(\d+)(st|nd|rd|th)\b/gi, (_, n: string) => ordinalToWords(n))
    // 4x faster, 2.5x
    .replace(
      /\b(\d+)(?:\.(\d+))?x\b/gi,
      (_, whole: string, fraction: string | undefined) => `${amount(whole, fraction)} times`,
    )
    // 500ms, 1.5 GB
    .replace(
      new RegExp(`\\b(\\d[\\d,]*)(?:\\.(\\d+))?\\s?(${UNIT_PATTERN})\\b`, "gi"),
      (_, whole: string, fraction: string | undefined, unit: string) =>
        `${amount(whole, fraction)} ${UNITS[unit.toLowerCase()] ?? unit}`,
    )
    // 5-10, 3–4
    .replace(/\b(\d+)\s?[-–]\s?(\d+)\b/g, (_, a: string, b: string) => `${num(a)} to ${num(b)}`)
    // 3.14
    .replace(/(\d[\d,]*)\.(\d+)/g, (_, whole: string, fraction: string) =>
      decimalToWords(whole, fraction),
    )
    // Letters and digits written together: mp3, h264, v2.
    .replace(/([A-Za-z])(\d)/g, "$1 $2")
    .replace(/(\d)([A-Za-z])/g, "$1 $2")
    // 2026 (a year), 1,234, 42
    .replace(/\d[\d,]*\d|\d/g, (raw) => {
      const plain = raw.replace(/,/g, "");
      const value = Number(plain);
      if (!raw.includes(",") && plain.length === 4 && value >= 1100 && value < 2100) {
        return yearToWords(value);
      }
      return numberToWords(plain);
    })
    // Symbols.
    .replace(/\s*(?:->|=>|→)\s*/g, " to ")
    .replace(/\s*&\s*/g, " and ")
    .replace(/\s+\+\s+|(?<=\w)\+(?=\w)/g, " plus ")
    .replace(/\s+=\s+/g, " equals ")
    .replace(/\s*×\s*/g, " times ")
    .replace(/(?<=\w)@(?=\w)/g, " at ")
    .replace(/\band\/or\b/gi, "and or")
    .replace(/(?<=\w)\/(?=\w)/g, " slash ")
    // file.ts, foo.bar: a dot inside a word.
    .replace(/(?<=[A-Za-z])\.(?=[A-Za-z])/g, " dot ")
    // snake_case and kebab-case: separate words.
    .replace(/(?<=[A-Za-z])[_-](?=[A-Za-z])/g, " ")
    // Pauses.
    .replace(/\s+[-–]{1,2}\s+|—|–/g, " — ")
    .replace(/\.{3,}/g, "…")
    .replace(/[ \t]+/g, " ");
  return text.trim();
}
