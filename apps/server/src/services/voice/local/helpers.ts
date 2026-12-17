import { statSync } from "node:fs";

/** Small helpers for local Whisper (§11.3). */

/** Strip Whisper's non-speech markers such as `[BLANK_AUDIO]` or `(silence)`. */
export function cleanTranscript(text: string): string {
  return text
    .replace(/\[[^\]]*\]|\((?:silence|blank[ _]audio|music|inaudible|noise)[^)]*\)/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Stop waiting for `promise` when `signal` aborts (the work itself carries on). */
export function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

/** `en-US` -> `en`. */
export const isoLanguage = (language: string | null | undefined) =>
  language?.split("-")[0]?.toLowerCase() || null;

/** Dictation is in English unless Settings names another language. */
export const englishDictation = (language: string | null | undefined) =>
  (isoLanguage(language) ?? "en") === "en";

export function fileSize(path: string): number | null {
  try {
    return statSync(path).size;
  } catch {
    return null;
  }
}

/** Why the prebuilt runtime cannot load on this Linux (it needs glibc 2.34 or newer). */
export function linuxProblem(): string | null {
  const report = process.report?.getReport() as { header?: { glibcVersionRuntime?: string } };
  const glibc = report?.header?.glibcVersionRuntime;
  if (!glibc) return "Local Whisper needs a glibc-based Linux (musl is not supported)";
  const [major = 0, minor = 0] = glibc.split(".").map(Number);
  return major > 2 || (major === 2 && minor >= 34)
    ? null
    : `Local Whisper needs glibc 2.34 or newer (this system has ${glibc})`;
}
