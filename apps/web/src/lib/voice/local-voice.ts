import type { Settings } from "@codeden/contracts";
import type { TtsVoice } from "./engines";

/** Which voice reads a message aloud on demand, or why none may (§11.3). */
export type LocalVoiceChoice = { ok: true; voice: TtsVoice } | { ok: false; reason: string };

const PICK_LOCAL = "Choose an on-device voice in Settings > Voice.";

const primary = (tag: string) => tag.toLowerCase().split(/[-_]/)[0] ?? "";

/** The language CodeDen's text is in: the browser's language (`navigator.language`). */
export function uiLanguage(): string | null {
  return typeof navigator !== "undefined" && navigator.language ? navigator.language : null;
}

/**
 * What "System default" plays (§11.3): the browser's default voice when it runs on this device
 * and speaks `language`. The operating system's default voice can be in another language than
 * the browser (an Italian Windows speech voice on an English browser); then the first on-device
 * voice in `language` is used instead (the same region first). A default that is not on-device
 * is never replaced: there is no confirmed default then (undefined).
 */
export function systemDefaultVoice(
  voices: TtsVoice[],
  language: string | null = uiLanguage(),
): TtsVoice | undefined {
  const fallback = voices.find((v) => v.isDefault);
  if (!fallback?.local) return undefined;
  if (!language || primary(fallback.lang) === primary(language)) return fallback;
  const local = voices.filter((v) => v.local);
  return (
    local.find((v) => v.lang.toLowerCase() === language.toLowerCase()) ??
    local.find((v) => primary(v.lang) === primary(language)) ??
    fallback
  );
}

/**
 * The voice for reading a message aloud on demand: only one the browser reports as synthesised
 * on this device (`localService`). The voice picked in Settings > Voice when the browser engine
 * is selected, else the system default (`systemDefaultVoice`: the browser's default voice, or an
 * on-device voice in the browser's language when the default speaks another one), which is then
 * named explicitly so the browser cannot swap in another. Fails closed: a remote, unknown or unconfirmed voice is refused,
 * never replaced by a remote one or a cloud engine. With the ElevenLabs engine selected its
 * voice is a cloud voice, so the system default is used instead.
 */
export function chooseLocalVoice(
  voices: TtsVoice[],
  settings: Settings,
  language: string | null = uiLanguage(),
): LocalVoiceChoice {
  if (voices.length === 0) {
    return { ok: false, reason: "This browser offers no speech voices." };
  }
  const ra = settings.voice.readAloud;
  const picked = ra.engine === "browser" ? ra.voice : null;
  if (picked) {
    const voice = voices.find((v) => v.id === picked);
    if (!voice) {
      return { ok: false, reason: `The selected voice isn't available here. ${PICK_LOCAL}` };
    }
    if (!voice.local) {
      return {
        ok: false,
        reason: `${voice.label} is an online voice, so it isn't used. ${PICK_LOCAL}`,
      };
    }
    return { ok: true, voice };
  }
  const fallback = systemDefaultVoice(voices, language);
  if (!fallback) {
    return {
      ok: false,
      reason: `The system default voice can't be confirmed as on-device. ${PICK_LOCAL}`,
    };
  }
  return { ok: true, voice: fallback };
}
