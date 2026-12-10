import { LOCAL_TTS_SAMPLE_RATE, type LocalTtsRequest } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import { type AudioOut, createLocalTts } from "@/lib/voice/local-tts";

interface FakeSource {
  startAt: number | null;
  stopped: boolean;
  duration: number;
  onended: (() => void) | null;
  end: () => void;
}

/** Web Audio stand-in: records what is scheduled; the test decides when each piece ends. */
function fakeAudio() {
  const sources: FakeSource[] = [];
  const calls: string[] = [];
  const out = {
    currentTime: 10,
    state: "running",
    destination: {} as AudioNode,
    createBuffer: (_c: number, length: number, rate: number) =>
      ({ duration: length / rate, copyToChannel: () => {} }) as unknown as AudioBuffer,
    createBufferSource() {
      const s: FakeSource & { buffer?: AudioBuffer } = {
        startAt: null,
        stopped: false,
        duration: 0,
        onended: null,
        end: () => s.onended?.(),
      };
      const node = {
        set buffer(b: AudioBuffer) {
          s.duration = b.duration;
        },
        connect: () => {},
        start: (at: number) => {
          s.startAt = at;
        },
        stop: () => {
          s.stopped = true;
        },
        set onended(fn: (() => void) | null) {
          s.onended = fn;
        },
      };
      sources.push(s);
      return node as unknown as AudioBufferSourceNode;
    },
    suspend: async () => {
      calls.push("suspend");
    },
    resume: async () => {
      calls.push("resume");
    },
  };
  return { out: out as AudioOut, sources, calls };
}

/** One frame of `samples` 16-bit samples, as the server sends it. */
function frame(samples: number): Uint8Array {
  const bytes = new Uint8Array(4 + samples * 2);
  new DataView(bytes.buffer).setUint32(0, samples * 2, true);
  return bytes;
}

interface FakeRequest {
  req: LocalTtsRequest;
  signal: AbortSignal;
  push: (chunk: Uint8Array) => void;
  close: () => void;
  fail: () => void;
}

/** A server stand-in: each request is a stream the test feeds frame by frame. */
function fakeServer() {
  const requests: FakeRequest[] = [];
  const request = async (req: LocalTtsRequest, signal: AbortSignal) => {
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({
      start: (c) => {
        controller = c;
      },
    });
    requests.push({
      req,
      signal,
      push: (chunk) => controller.enqueue(chunk),
      close: () => controller.close(),
      fail: () => controller.error(new Error("Kokoro failed")),
    });
    return new Response(body);
  };
  return { request, requests };
}

const flush = async () => {
  for (let i = 0; i < 5; i++) await new Promise<void>((r) => setTimeout(r, 0));
};

function setup() {
  const audio = fakeAudio();
  const server = fakeServer();
  const tts = createLocalTts({ audio: () => audio.out, maxPrepared: 2 });
  tts.connect(server.request);
  return { audio, server, tts };
}

const second = LOCAL_TTS_SAMPLE_RATE;

describe("local Kokoro playback", () => {
  it("plays each sentence as it arrives, back to back, and ends after the last", async () => {
    const { audio, server, tts } = setup();
    const events: string[] = [];
    tts.speak("One. Two.", {
      voice: "af_heart",
      rate: 1.25,
      onEnd: () => events.push("end"),
      onError: (e) => events.push(`error:${e}`),
    });
    await flush();
    const req = server.requests[0];
    expect(req?.req).toEqual({
      text: "One. Two.",
      voice: "af_heart",
      speed: 1.25,
      quickStart: true,
    });
    // The first sentence plays before the second is synthesised.
    req?.push(frame(second));
    await flush();
    expect(audio.sources).toHaveLength(1);
    expect(audio.sources[0]?.startAt).toBeCloseTo(10.03);
    // A frame split across network chunks is put back together.
    const two = frame(second / 2);
    req?.push(two.slice(0, 7));
    req?.push(two.slice(7));
    await flush();
    expect(audio.sources[1]?.startAt).toBeCloseTo(11.03);
    audio.sources[0]?.end();
    req?.close();
    await flush();
    expect(events).toEqual([]);
    audio.sources[1]?.end();
    expect(events).toEqual(["end"]);
  });

  it("uses text synthesised ahead without a second request, and keeps at most two ahead", async () => {
    const { server, tts } = setup();
    tts.prepare("Next.", { voice: "af_heart", rate: 1 });
    tts.prepare("Next.", { voice: "af_heart", rate: 1 });
    expect(server.requests).toHaveLength(1);
    expect(server.requests[0]?.req.quickStart).toBeUndefined();
    tts.speak("Next.", { voice: "af_heart", rate: 1 });
    expect(server.requests).toHaveLength(1);
    tts.prepare("A.", { voice: "af_heart" });
    tts.prepare("B.", { voice: "af_heart" });
    tts.prepare("C.", { voice: "af_heart" });
    expect(tts.preparedCount()).toBe(2);
    expect(server.requests.find((r) => r.req.text === "A.")?.signal.aborted).toBe(true);
    // A different voice or speed is another text.
    tts.prepare("B.", { voice: "bf_emma" });
    expect(server.requests.at(-1)?.req).toMatchObject({ text: "B.", voice: "bf_emma" });
  });

  it("stops the sound, aborts every request and ignores late audio on cancel", async () => {
    const { audio, server, tts } = setup();
    const events: string[] = [];
    tts.speak("Long text.", { onEnd: () => events.push("end") });
    tts.prepare("Later.", {});
    await flush();
    server.requests[0]?.push(frame(100));
    await flush();
    tts.cancel();
    expect(events).toEqual(["end"]);
    expect(server.requests.every((r) => r.signal.aborted)).toBe(true);
    expect(audio.sources[0]?.stopped).toBe(true);
    server.requests[0]?.push(frame(100));
    await flush();
    expect(audio.sources).toHaveLength(1);
    expect(events).toEqual(["end"]);
    expect(tts.preparedCount()).toBe(0);
  });

  it("never overlaps: a new reading ends the one playing", async () => {
    const { audio, server, tts } = setup();
    const events: string[] = [];
    tts.speak("First.", { onEnd: () => events.push("first") });
    await flush();
    server.requests[0]?.push(frame(100));
    await flush();
    tts.speak("Second.", { onEnd: () => events.push("second") });
    expect(events).toEqual(["first"]);
    expect(audio.sources[0]?.stopped).toBe(true);
    expect(server.requests[0]?.signal.aborted).toBe(true);
    expect(server.requests[1]?.signal.aborted).toBe(false);
  });

  it("pauses and resumes the audio clock", async () => {
    const { audio, tts } = setup();
    tts.speak("Text.", {});
    tts.pause();
    tts.resume();
    await flush();
    expect(audio.calls).toEqual(["suspend", "resume"]);
  });

  it("reports a failed synthesis, then ends", async () => {
    const { server, tts } = setup();
    const events: string[] = [];
    tts.speak("Text.", {
      onError: (e) => events.push(`error:${e}`),
      onEnd: () => events.push("end"),
    });
    await flush();
    server.requests[0]?.fail();
    await flush();
    expect(events).toEqual(["error:Kokoro failed", "end"]);
  });

  it("refuses a corrupt stream", async () => {
    const { server, tts } = setup();
    const events: string[] = [];
    tts.speak("Text.", { onError: (e) => events.push(e), onEnd: () => events.push("end") });
    await flush();
    const bad = new Uint8Array(4);
    new DataView(bad.buffer).setUint32(0, 3, true);
    server.requests[0]?.push(bad);
    await flush();
    expect(events).toEqual(["Bad audio from the server", "end"]);
  });
});
