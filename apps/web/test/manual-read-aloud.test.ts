import { Settings, type SettingsPatch } from "@codeden/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TextToSpeech, TtsVoice } from "@/lib/voice/engines";
import { chooseLocalVoice, systemDefaultVoice } from "@/lib/voice/local-voice";
import { ManualReader } from "@/lib/voice/manual-read-aloud";
import { SpeechQueue } from "@/lib/voice/speech-queue";

const LOCAL: TtsVoice = {
  id: "local-david",
  label: "Microsoft David",
  lang: "en-US",
  local: true,
  isDefault: true,
};
const REMOTE: TtsVoice = {
  id: "google-us",
  label: "Google US English",
  lang: "en-US",
  local: false,
  isDefault: false,
};

const settings = (patch: SettingsPatch = {}) => Settings.parse(patch);

interface Utterance {
  text: string;
  voice: string | null | undefined;
  rate: number | undefined;
  end: () => void;
  fail: (code: string) => void;
}

/** A speech engine that "speaks" until the test ends the utterance; it never touches the network. */
function fakeTts(voices: TtsVoice[] = [LOCAL, REMOTE], supported = true) {
  const spoken: Utterance[] = [];
  const calls: string[] = [];
  let current: Utterance | null = null;
  const tts: TextToSpeech = {
    supported,
    speak(text, opts) {
      // Like the browser engine: a new utterance cancels the one before.
      current?.end();
      let done = false;
      const u: Utterance = {
        text,
        voice: opts?.voice,
        rate: opts?.rate,
        end: () => {
          if (done) return;
          done = true;
          if (current === u) current = null;
          opts?.onEnd?.();
        },
        fail: (code) => {
          if (done) return;
          opts?.onError?.(code);
          u.end();
        },
      };
      current = u;
      spoken.push(u);
    },
    cancel() {
      calls.push("cancel");
      current?.end();
    },
    pause() {
      calls.push("pause");
    },
    resume() {
      calls.push("resume");
    },
    voices: () => voices,
    loadVoices: async () => voices,
  };
  return { tts, spoken, calls, current: () => current };
}

const flush = () => new Promise<void>((r) => setTimeout(r, 0));

function setup(opts: { voices?: TtsVoice[]; supported?: boolean } = {}) {
  const engine = fakeTts(opts.voices, opts.supported);
  const queue = new SpeechQueue({ stopAudio: () => engine.tts.cancel() });
  const errors: string[] = [];
  const reader = new ManualReader({ tts: engine.tts, queue, onError: (m) => errors.push(m) });
  return { ...engine, queue, reader, errors };
}

/** Speak every remaining chunk to its end. */
async function playToEnd(engine: { current: () => Utterance | null }) {
  for (let i = 0; i < 10_000; i++) {
    await flush();
    const u = engine.current();
    if (!u) return;
    u.end();
  }
}

const LONG = Array.from(
  { length: 900 },
  (_, i) => `Sentence ${i} of a very long answer, read in order.`,
).join(" ");

afterEach(() => vi.restoreAllMocks());

describe("ManualReader", () => {
  it("reads a whole message with finished-turn read-aloud switched off", async () => {
    const t = setup();
    const s = settings({ voice: { readAloud: { enabled: false } } });
    expect(LONG.length).toBeGreaterThan(30_000);
    t.reader.start("m1", LONG, s);
    expect(t.reader.state).toMatchObject({ messageId: "m1", status: "loading" });
    await flush();
    expect(t.reader.state.status).toBe("playing");
    const total = t.reader.state.total;
    expect(total).toBeGreaterThan(100);
    await playToEnd(t);
    expect(t.spoken.map((u) => u.text).join(" ")).toBe(LONG);
    expect(t.spoken).toHaveLength(total);
    expect(t.spoken.every((u) => u.voice === LOCAL.id && u.rate === 1)).toBe(true);
    expect(t.reader.state).toEqual({ messageId: null, status: "idle", chunk: 0, total: 0 });
  });

  it("uses the reading speed from settings", async () => {
    const t = setup();
    t.reader.start("m1", "Hello there.", settings({ voice: { manualReadAloud: { rate: 1.5 } } }));
    await flush();
    expect(t.spoken[0]?.rate).toBe(1.5);
  });

  it("does nothing when the Read aloud button is switched off", async () => {
    const t = setup();
    t.reader.start("m1", "Hello.", settings({ voice: { manualReadAloud: { enabled: false } } }));
    await flush();
    expect(t.spoken).toHaveLength(0);
    expect(t.reader.state.status).toBe("idle");
  });

  it("pauses and resumes in place, also between chunks", async () => {
    const t = setup();
    t.reader.start("m1", LONG, settings());
    await flush();
    t.spoken[0]?.end();
    await flush();
    expect(t.reader.state.chunk).toBe(1);
    t.reader.pause();
    expect(t.reader.state.status).toBe("paused");
    expect(t.calls).toContain("pause");
    // The chunk being spoken ends while paused (a gap between chunks): nothing new starts.
    t.spoken[1]?.end();
    await flush();
    expect(t.spoken).toHaveLength(2);
    t.reader.resume();
    expect(t.calls).toContain("resume");
    await flush();
    expect(t.reader.state.status).toBe("playing");
    expect(t.spoken).toHaveLength(3);
    await playToEnd(t);
    expect(t.spoken.map((u) => u.text).join(" ")).toBe(LONG);
  });

  it("stops every remaining chunk and replays from the start", async () => {
    const t = setup();
    t.reader.start("m1", LONG, settings());
    await flush();
    t.spoken[0]?.end();
    await flush();
    t.reader.stop();
    await flush();
    expect(t.reader.state.status).toBe("idle");
    const before = t.spoken.length;
    await flush();
    expect(t.spoken).toHaveLength(before);
    t.reader.start("m1", LONG, settings());
    await flush();
    expect(t.spoken.at(-1)?.text).toBe(t.spoken[0]?.text);
    expect(t.reader.state).toMatchObject({ messageId: "m1", status: "playing", chunk: 0 });
  });

  it("switching to another message cancels the first; old callbacks are ignored", async () => {
    const t = setup();
    t.reader.start("m1", "First message. It is long enough.", settings());
    await flush();
    const first = t.spoken[0];
    t.reader.start("m2", "Second message.", settings());
    await flush();
    expect(t.reader.state).toMatchObject({ messageId: "m2", status: "playing" });
    // A late end from the first message changes nothing.
    first?.end();
    await flush();
    expect(t.reader.state).toMatchObject({ messageId: "m2", status: "playing" });
    expect(t.spoken.filter((u) => u.text.startsWith("First"))).toHaveLength(1);
    await playToEnd(t);
    expect(t.spoken.map((u) => u.text)).toEqual([
      "First message. It is long enough.",
      "Second message.",
    ]);
    expect(t.reader.state.status).toBe("idle");
  });

  it("rapid repeated starts never speak two things at once", async () => {
    const t = setup();
    for (let i = 0; i < 20; i++) t.reader.start(i % 2 ? "m1" : "m2", `Message ${i}.`, settings());
    await flush();
    await playToEnd(t);
    // Only the last request was spoken; the superseded ones never started.
    expect(t.spoken.map((u) => u.text)).toEqual(["Message 19."]);
    expect(t.queue.playing).toBeNull();
  });

  it("stops finished-turn speech and holds the queue until the message is done", async () => {
    const t = setup();
    const log: string[] = [];
    const auto = (key: string) => ({
      key,
      play: (signal: AbortSignal) =>
        new Promise<void>((resolve) => {
          log.push(`start ${key}`);
          signal.addEventListener("abort", () => {
            log.push(`stop ${key}`);
            resolve();
          });
          t.tts.speak(key, { onEnd: () => resolve() });
        }),
    });
    t.queue.enqueue(auto("turn-1"));
    await flush();
    t.reader.start("m1", "Manual message.", settings());
    await flush();
    expect(log).toEqual(["start turn-1", "stop turn-1"]);
    t.queue.enqueue(auto("turn-2"));
    await flush();
    expect(log).not.toContain("start turn-2");
    t.reader.pause();
    await flush();
    expect(log).not.toContain("start turn-2");
    t.reader.resume();
    await playToEnd(t);
    expect(log).toContain("start turn-2");
    // The interrupted turn is not restarted.
    expect(log.filter((l) => l === "start turn-1")).toHaveLength(1);
  });

  it("keeps playing when finished-turn read-aloud is switched off; the Test voice stops it", async () => {
    const t = setup();
    t.reader.start("m1", LONG, settings());
    await flush();
    t.queue.clearAutomatic();
    await flush();
    expect(t.reader.state.status).toBe("playing");
    t.queue.playNow({ key: "test", play: async () => undefined });
    await flush();
    expect(t.reader.state.status).toBe("idle");
  });

  it("reports missing speech synthesis instead of playing", async () => {
    const t = setup({ supported: false });
    t.reader.start("m1", "Hello.", settings());
    await flush();
    expect(t.errors).toEqual(["Read aloud isn't available in this browser."]);
    expect(t.reader.state.status).toBe("idle");
  });

  it("refuses an online voice and never falls back to another engine", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const t = setup();
    t.reader.start(
      "m1",
      "Hello.",
      settings({ voice: { readAloud: { engine: "browser", voice: REMOTE.id } } }),
    );
    await flush();
    expect(t.spoken).toHaveLength(0);
    expect(t.errors[0]).toContain("online voice");
    expect(t.reader.state.status).toBe("idle");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("uses the system default voice with the ElevenLabs engine selected, without a request", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const t = setup();
    t.reader.start(
      "m1",
      "Hello.",
      settings({ voice: { readAloud: { engine: "elevenlabs", voice: "eleven-voice-id" } } }),
    );
    await flush();
    expect(t.spoken[0]?.voice).toBe(LOCAL.id);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("ends cleanly on a speech error", async () => {
    const t = setup();
    t.reader.start("m1", LONG, settings());
    await flush();
    t.spoken[0]?.fail("synthesis-failed");
    await flush();
    expect(t.errors).toEqual(["Reading aloud stopped: synthesis-failed."]);
    expect(t.reader.state.status).toBe("idle");
    expect(t.spoken).toHaveLength(1);
    expect(t.queue.playing).toBeNull();
  });
});

describe("chooseLocalVoice", () => {
  const s = (voice: string | null) => settings({ voice: { readAloud: { voice } } });

  it("keeps a confirmed on-device system default", () => {
    expect(chooseLocalVoice([REMOTE, LOCAL], s(null))).toEqual({ ok: true, voice: LOCAL });
  });

  it("fails closed when the default is remote, unflagged or there are no voices", () => {
    expect(chooseLocalVoice([{ ...REMOTE, isDefault: true }, LOCAL], s(null)).ok).toBe(false);
    expect(chooseLocalVoice([{ ...LOCAL, isDefault: false }], s(null)).ok).toBe(false);
    expect(chooseLocalVoice([], s(null)).ok).toBe(false);
  });

  it("accepts a chosen on-device voice and refuses a chosen online or missing one", () => {
    const other = { ...LOCAL, id: "local-zira", label: "Zira", isDefault: false };
    expect(chooseLocalVoice([LOCAL, other], s("local-zira"))).toEqual({ ok: true, voice: other });
    expect(chooseLocalVoice([LOCAL, REMOTE], s(REMOTE.id)).ok).toBe(false);
    expect(chooseLocalVoice([LOCAL], s("gone")).ok).toBe(false);
  });
});

describe("systemDefaultVoice", () => {
  const cosimo: TtsVoice = {
    id: "cosimo",
    label: "Microsoft Cosimo",
    lang: "it-IT",
    local: true,
    isDefault: true,
  };
  const hazel: TtsVoice = {
    id: "hazel",
    label: "Hazel",
    lang: "en-GB",
    local: true,
    isDefault: false,
  };
  const zira: TtsVoice = {
    id: "zira",
    label: "Zira",
    lang: "en-US",
    local: true,
    isDefault: false,
  };
  const online: TtsVoice = { ...REMOTE, lang: "en-US" };

  it("keeps the default voice when it speaks the browser's language", () => {
    expect(systemDefaultVoice([cosimo, hazel], "it-IT")?.id).toBe("cosimo");
    expect(systemDefaultVoice([cosimo, hazel], null)?.id).toBe("cosimo");
  });

  it("uses an on-device voice in the browser's language when the default speaks another", () => {
    expect(systemDefaultVoice([cosimo, hazel], "en-US")?.id).toBe("hazel");
    expect(systemDefaultVoice([cosimo, hazel, zira], "en-US")?.id).toBe("zira");
    // Never an online voice, even in the right language; the default stays when none is local.
    expect(systemDefaultVoice([cosimo, online], "en-US")?.id).toBe("cosimo");
  });

  it("has no default when the browser's default is online", () => {
    expect(systemDefaultVoice([{ ...online, isDefault: true }, hazel], "en-US")).toBeUndefined();
  });

  it("is what Read aloud plays with System default; a chosen voice still wins", () => {
    const s = settings();
    expect(chooseLocalVoice([cosimo, hazel], s, "en-US")).toEqual({ ok: true, voice: hazel });
    const picked = settings({ voice: { readAloud: { voice: "cosimo" } } });
    expect(chooseLocalVoice([cosimo, hazel], picked, "en-US")).toEqual({ ok: true, voice: cosimo });
  });
});

describe("ManualReader with local Kokoro", () => {
  function setupLocal() {
    const browser = fakeTts();
    const kokoro = fakeTts([]);
    const prepared: string[] = [];
    const local = {
      ...kokoro.tts,
      connect: () => {},
      prepare: (text: string) => {
        prepared.push(text);
      },
      preparedCount: () => 0,
    };
    const queue = new SpeechQueue({
      stopAudio: () => {
        browser.tts.cancel();
        local.cancel();
      },
    });
    const errors: string[] = [];
    const reader = new ManualReader({
      tts: browser.tts,
      local,
      queue,
      onError: (m) => errors.push(m),
    });
    return { browser, kokoro, prepared, reader, errors };
  }
  const kokoroSettings = (patch: SettingsPatch["voice"] = {}) =>
    settings({
      voice: { ...patch, readAloud: { engine: "local", local: { voice: "bm_george" } } },
    });

  it("reads a 30,000 character message with Kokoro, one chunk ahead, never the browser", async () => {
    const t = setupLocal();
    t.reader.start("m1", LONG, kokoroSettings({ manualReadAloud: { rate: 1.25 } }));
    await flush();
    expect(t.reader.state.status).toBe("playing");
    const total = t.reader.state.total;
    await playToEnd(t.kokoro);
    expect(t.kokoro.spoken.map((u) => u.text).join(" ")).toBe(LONG);
    expect(t.kokoro.spoken.every((u) => u.voice === "bm_george" && u.rate === 1.25)).toBe(true);
    // Each chunk but the first was synthesised while the one before it played.
    expect(t.prepared).toEqual(t.kokoro.spoken.slice(1).map((u) => u.text));
    expect(t.prepared).toHaveLength(total - 1);
    expect(t.browser.spoken).toHaveLength(0);
    expect(t.errors).toEqual([]);
  });

  it("sends pause, resume and stop to Kokoro and reports its errors", async () => {
    const t = setupLocal();
    t.reader.start("m1", LONG, kokoroSettings());
    await flush();
    t.reader.pause();
    t.reader.resume();
    t.reader.stop();
    expect(t.kokoro.calls).toEqual(expect.arrayContaining(["pause", "resume", "cancel"]));
    expect(t.browser.calls).not.toContain("pause");
    t.reader.start("m2", "Hello.", kokoroSettings());
    await flush();
    t.kokoro.current()?.fail("The Kokoro v1.0 model isn't downloaded yet.");
    await flush();
    expect(t.errors).toEqual([
      "Reading aloud stopped: The Kokoro v1.0 model isn't downloaded yet.",
    ]);
    expect(t.reader.state.status).toBe("idle");
  });

  it("switching engines between readings stops the previous engine", async () => {
    const t = setupLocal();
    t.reader.start("m1", "Browser text.", settings());
    await flush();
    expect(t.browser.spoken).toHaveLength(1);
    t.reader.start("m2", "Kokoro text.", kokoroSettings());
    await flush();
    expect(t.browser.calls).toContain("cancel");
    expect(t.kokoro.spoken.map((u) => u.text)).toEqual(["Kokoro text."]);
  });
});
