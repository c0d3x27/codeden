import type { KokoroModelId, LocalTtsStatus, LocalTtsVoice } from "@codeden/contracts";

const MODELS: Array<{
  id: KokoroModelId;
  label: string;
  hint: string;
  precision: "fp32" | "int8";
  bytes: number;
}> = [
  {
    id: "kokoro-v1.0",
    label: "Kokoro v1.0",
    hint: "Full precision, fastest on desktop CPUs",
    precision: "fp32",
    bytes: 366_097_081,
  },
  {
    id: "kokoro-v1.0-int8",
    label: "Kokoro v1.0 int8",
    hint: "Smaller download, much slower synthesis",
    precision: "int8",
    bytes: 154_739_518,
  },
];

const voice = (
  id: string,
  name: string,
  gender: LocalTtsVoice["gender"],
  british = false,
): LocalTtsVoice => ({
  id,
  name,
  language: british ? "en-GB" : "en-US",
  languageLabel: british ? "English (UK)" : "English (US)",
  gender,
  recommended: id === "af_heart",
});

const VOICES = [
  voice("af_heart", "Heart", "female"),
  voice("af_bella", "Bella", "female"),
  voice("am_michael", "Michael", "male"),
  voice("bf_emma", "Emma", "female", true),
  voice("bm_george", "George", "male", true),
];

const RUNTIME_BYTES = 9_321_134;

/**
 * Local Kokoro in the mock client: downloads progress on a timer and speech is a short tone
 * per sentence, so Settings and the read-aloud controls can be tried without a server.
 */
export function mockLocalTts(stepMs = 200) {
  let runtime = 0;
  const received = new Map<KokoroModelId, number>();
  const timers = new Map<KokoroModelId, ReturnType<typeof setInterval>>();

  const status = (): LocalTtsStatus => ({
    supported: true,
    platform: "win32-x64",
    unsupportedReason: null,
    runtime: {
      version: "2.0.4",
      state: runtime >= RUNTIME_BYTES ? "installed" : runtime > 0 ? "downloading" : "missing",
      receivedBytes: runtime,
      totalBytes: RUNTIME_BYTES,
      sizeOnDisk: runtime >= RUNTIME_BYTES ? 24_529_408 : null,
      error: null,
    },
    models: MODELS.map(({ bytes, ...m }) => {
      const got = received.get(m.id) ?? 0;
      const installed = got >= bytes;
      return {
        ...m,
        recommended: m.id === "kokoro-v1.0",
        state: installed ? "installed" : timers.has(m.id) ? "downloading" : "missing",
        receivedBytes: Math.min(got, bytes),
        totalBytes: bytes,
        sizeOnDisk: installed ? bytes : null,
        error: null,
      };
    }),
    voices: VOICES,
    location: "~/.codeden/models/tts",
    diskBytes: [...received.values()].reduce((a, b) => a + b, 0) + runtime,
    loaded: null,
  });

  return {
    status,
    download(id: KokoroModelId): LocalTtsStatus {
      const info = MODELS.find((m) => m.id === id);
      if (!info || timers.has(id) || (received.get(id) ?? 0) >= info.bytes) return status();
      received.set(id, 0);
      const timer = setInterval(() => {
        if (runtime < RUNTIME_BYTES) {
          runtime = Math.min(RUNTIME_BYTES, runtime + RUNTIME_BYTES / 2);
          return;
        }
        const next = (received.get(id) ?? 0) + info.bytes / 20;
        received.set(id, next);
        if (next >= info.bytes) {
          clearInterval(timer);
          timers.delete(id);
        }
      }, stepMs);
      timers.set(id, timer);
      return status();
    },
    remove(id: KokoroModelId): LocalTtsStatus {
      clearInterval(timers.get(id));
      timers.delete(id);
      received.delete(id);
      return status();
    },
    /** Half a second of quiet tone per sentence, in the server's frame format. */
    speak(text: string): Response {
      const sentences = Math.max(1, text.split(/[.!?]+\s/).length);
      const rate = 24_000;
      const samples = rate / 2;
      const frame = new Uint8Array(4 + samples * 2);
      const view = new DataView(frame.buffer);
      view.setUint32(0, samples * 2, true);
      for (let i = 0; i < samples; i++) {
        view.setInt16(4 + i * 2, Math.round(Math.sin((i / rate) * 2 * Math.PI * 440) * 1500), true);
      }
      const body = new Uint8Array(frame.length * sentences);
      for (let i = 0; i < sentences; i++) body.set(frame, i * frame.length);
      return new Response(body, { headers: { "content-type": "application/octet-stream" } });
    },
  };
}
