import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBrowserTts } from "@/lib/voice/engines";

/** The bits of `SpeechSynthesisUtterance` the engine sets. */
class FakeUtterance {
  voice: unknown = null;
  rate = 1;
  onend: (() => void) | null = null;
  onerror: ((e: { error: string }) => void) | null = null;
  constructor(readonly text: string) {}
}

function fakeSynth(voices: Partial<SpeechSynthesisVoice>[]) {
  const spoken: FakeUtterance[] = [];
  const listeners = new Set<() => void>();
  const synth = {
    paused: false,
    getVoices: () => voices as SpeechSynthesisVoice[],
    speak: (u: FakeUtterance) => spoken.push(u),
    cancel: vi.fn(),
    pause: vi.fn(() => {
      synth.paused = true;
    }),
    resume: vi.fn(() => {
      synth.paused = false;
    }),
    addEventListener: (_: string, fn: () => void) => listeners.add(fn),
    removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
  };
  return {
    synth,
    spoken,
    fire: () => {
      for (const fn of listeners) fn();
    },
  };
}

beforeEach(() => vi.stubGlobal("SpeechSynthesisUtterance", FakeUtterance));
afterEach(() => vi.unstubAllGlobals());

describe("browser text to speech", () => {
  it("reports which voices run on this device and which is the default", () => {
    const { synth } = fakeSynth([
      { voiceURI: "david", name: "David", lang: "en-US", localService: true, default: true },
      { voiceURI: "google", name: "Google", lang: "en-US", localService: false, default: false },
    ]);
    const tts = createBrowserTts(synth as unknown as SpeechSynthesis);
    expect(tts.voices()).toEqual([
      { id: "david", label: "David", lang: "en-US", local: true, isDefault: true },
      { id: "google", label: "Google", lang: "en-US", local: false, isDefault: false },
    ]);
  });

  it("names the chosen voice and rate, and reports real errors but not cancellation", () => {
    const david = { voiceURI: "david", name: "David", lang: "en-US", localService: true };
    const { synth, spoken } = fakeSynth([david]);
    const tts = createBrowserTts(synth as unknown as SpeechSynthesis);
    const onEnd = vi.fn();
    const onError = vi.fn();
    tts.speak("one", { voice: "david", rate: 1.25, onEnd, onError });
    expect(spoken[0]?.voice).toBe(david);
    expect(spoken[0]?.rate).toBe(1.25);
    spoken[0]?.onerror?.({ error: "interrupted" });
    expect(onError).not.toHaveBeenCalled();
    expect(onEnd).toHaveBeenCalledTimes(1);
    tts.speak("two", { onEnd, onError });
    spoken[1]?.onerror?.({ error: "synthesis-failed" });
    spoken[1]?.onend?.();
    expect(onError).toHaveBeenCalledWith("synthesis-failed");
    expect(onEnd).toHaveBeenCalledTimes(2);
  });

  it("pauses, resumes, and un-pauses on cancel so the next message can play", () => {
    const { synth } = fakeSynth([]);
    const tts = createBrowserTts(synth as unknown as SpeechSynthesis);
    tts.pause();
    expect(synth.paused).toBe(true);
    tts.cancel();
    expect(synth.cancel).toHaveBeenCalled();
    expect(synth.paused).toBe(false);
  });

  it("waits for voices that load late, and gives up after the timeout", async () => {
    const voices: Partial<SpeechSynthesisVoice>[] = [];
    const { synth, fire } = fakeSynth(voices);
    const tts = createBrowserTts(synth as unknown as SpeechSynthesis);
    const loading = tts.loadVoices(5_000);
    voices.push({ voiceURI: "david", name: "David", lang: "en-US", localService: true });
    fire();
    expect((await loading).map((v) => v.id)).toEqual(["david"]);
    vi.useFakeTimers();
    try {
      const none = createBrowserTts(fakeSynth([]).synth as unknown as SpeechSynthesis).loadVoices(
        100,
      );
      vi.advanceTimersByTime(100);
      expect(await none).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("is unsupported without speech synthesis", () => {
    const tts = createBrowserTts(undefined);
    expect(tts.supported).toBe(false);
    const onEnd = vi.fn();
    tts.speak("x", { onEnd });
    expect(onEnd).toHaveBeenCalled();
  });
});
