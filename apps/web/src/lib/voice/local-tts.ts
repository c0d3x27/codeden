import { LOCAL_TTS_SAMPLE_RATE, type LocalTtsRequest } from "@codeden/contracts";
import type { TextToSpeech } from "./engines";

/** Asks the CodeDen server for Kokoro speech (`POST /api/tts/local`). */
export type LocalTtsRequester = (req: LocalTtsRequest, signal: AbortSignal) => Promise<Response>;

/** The parts of the Web Audio API the player uses (a fake in tests). */
export interface AudioOut {
  readonly currentTime: number;
  readonly state: string;
  createBuffer(channels: number, length: number, sampleRate: number): AudioBuffer;
  createBufferSource(): AudioBufferSourceNode;
  readonly destination: AudioNode;
  suspend(): Promise<void>;
  resume(): Promise<void>;
}

/** Kokoro speech on the CodeDen server, played as it streams in. */
export interface LocalTextToSpeech extends TextToSpeech {
  /** Use this server connection for requests. */
  connect(request: LocalTtsRequester): void;
  /**
   * Start synthesising `text` now, so a later `speak` of the same text, voice and rate starts
   * without waiting. At most `maxPrepared` texts are kept ready; older ones are dropped.
   */
  prepare(text: string, opts: { voice?: string | null; rate?: number }): void;
  /** Texts being synthesised ahead (tests and diagnostics). */
  preparedCount(): number;
}

/** Largest frame accepted from the server (a sentence is far smaller). */
const MAX_FRAME_BYTES = 16 * 1024 * 1024;
/** Lead time when scheduling the first frame, so it never starts in the past. */
const LEAD_S = 0.03;

/** One text being synthesised: frames arrive as the server finishes each sentence. */
class SpeechStream {
  readonly frames: Float32Array[] = [];
  done = false;
  error: string | null = null;
  private readonly abortController = new AbortController();
  private listener: (() => void) | null = null;

  constructor(
    readonly key: string,
    request: LocalTtsRequester,
    req: LocalTtsRequest,
  ) {
    void this.read(request, req);
  }

  /** Called on every new frame, the end, or an error. */
  listen(fn: (() => void) | null): void {
    this.listener = fn;
    fn?.();
  }

  abort(): void {
    this.listener = null;
    this.abortController.abort();
  }

  get aborted(): boolean {
    return this.abortController.signal.aborted;
  }

  private notify(): void {
    if (!this.aborted) this.listener?.();
  }

  private async read(request: LocalTtsRequester, req: LocalTtsRequest): Promise<void> {
    try {
      const res = await request(req, this.abortController.signal);
      const reader = res.body?.getReader();
      if (!reader) throw new Error("The server sent no audio");
      let pending = new Uint8Array(0);
      for (;;) {
        const { done, value } = await reader.read();
        if (this.aborted) {
          await reader.cancel().catch(() => {});
          return;
        }
        if (done) break;
        const joined = new Uint8Array(pending.length + value.length);
        joined.set(pending);
        joined.set(value, pending.length);
        pending = joined;
        while (pending.length >= 4) {
          const view = new DataView(pending.buffer, pending.byteOffset, pending.length);
          const bytes = view.getUint32(0, true);
          if (bytes > MAX_FRAME_BYTES || bytes % 2 !== 0)
            throw new Error("Bad audio from the server");
          if (pending.length < 4 + bytes) break;
          const frame = new Float32Array(bytes / 2);
          for (let i = 0; i < frame.length; i++) frame[i] = view.getInt16(4 + i * 2, true) / 32768;
          this.frames.push(frame);
          pending = pending.slice(4 + bytes);
          this.notify();
        }
      }
      if (pending.length > 0) throw new Error("The audio stream ended early");
      this.done = true;
      this.notify();
    } catch (error) {
      if (this.aborted) return;
      this.error = (error as Error).message || "Speech failed";
      this.done = true;
      this.notify();
    }
  }
}

interface Playback {
  stream: SpeechStream;
  sources: Set<AudioBufferSourceNode>;
  nextTime: number;
  ended: boolean;
  onEnd?: () => void;
  onError?: (error: string) => void;
}

const keyOf = (text: string, voice: string | null | undefined, rate: number) =>
  `${voice ?? ""}|${rate}|${text}`;

/**
 * Local Kokoro playback (§11.3): each text is synthesised on the server sentence by sentence
 * and each sentence is scheduled back to back on a Web Audio context as soon as it arrives,
 * so a long reading starts after its first sentence. Pause and resume suspend the context;
 * `cancel` stops the sound and aborts every request (which stops the synthesis). Generated
 * audio is only held until it plays and is never stored.
 */
export function createLocalTts(
  opts: { audio?: () => AudioOut | null; maxPrepared?: number } = {},
): LocalTextToSpeech {
  let request: LocalTtsRequester | null = null;
  let out: AudioOut | null = null;
  let current: Playback | null = null;
  let paused = false;
  const prepared = new Map<string, SpeechStream>();
  const maxPrepared = opts.maxPrepared ?? 2;

  const audio = (): AudioOut | null => {
    if (out) return out;
    out =
      opts.audio?.() ??
      (typeof AudioContext !== "undefined" ? (new AudioContext() as unknown as AudioOut) : null);
    return out;
  };

  const finish = (playback: Playback) => {
    if (playback.ended) return;
    playback.ended = true;
    playback.stream.abort();
    for (const source of playback.sources) {
      source.onended = null;
      try {
        source.stop();
      } catch {
        // never started
      }
    }
    playback.sources.clear();
    if (current === playback) current = null;
    playback.onEnd?.();
  };

  const schedule = (playback: Playback, ctx: AudioOut) => {
    const { stream } = playback;
    if (playback.ended) return;
    for (let frame = stream.frames.shift(); frame; frame = stream.frames.shift()) {
      const buffer = ctx.createBuffer(1, frame.length, LOCAL_TTS_SAMPLE_RATE);
      buffer.copyToChannel(frame as Float32Array<ArrayBuffer>, 0);
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(ctx.destination);
      const at = Math.max(playback.nextTime, ctx.currentTime + LEAD_S);
      source.start(at);
      playback.nextTime = at + buffer.duration;
      playback.sources.add(source);
      source.onended = () => {
        playback.sources.delete(source);
        if (stream.done && playback.sources.size === 0) finish(playback);
      };
    }
    if (stream.error) {
      playback.onError?.(stream.error);
      finish(playback);
    } else if (stream.done && playback.sources.size === 0) finish(playback);
  };

  const startStream = (
    text: string,
    voice: string | null | undefined,
    rate: number,
    quick: boolean,
  ) => {
    if (!request) throw new Error("Local speech isn't connected to the CodeDen server");
    return new SpeechStream(keyOf(text, voice, rate), request, {
      text,
      ...(voice ? { voice } : {}),
      speed: rate,
      ...(quick ? { quickStart: true } : {}),
    });
  };

  const dropPrepared = () => {
    for (const stream of prepared.values()) stream.abort();
    prepared.clear();
  };

  return {
    get supported() {
      return typeof AudioContext !== "undefined" || Boolean(opts.audio);
    },
    connect(next) {
      request = next;
    },
    speak(text, speakOpts) {
      if (current) finish(current);
      const ctx = audio();
      if (!ctx || !text || !request) {
        if (!request || !ctx) speakOpts?.onError?.("Local speech isn't available here");
        speakOpts?.onEnd?.();
        return;
      }
      const rate = speakOpts?.rate ?? 1;
      const key = keyOf(text, speakOpts?.voice, rate);
      // A text synthesised ahead starts at once; otherwise a short first sentence comes first.
      const stream = prepared.get(key) ?? startStream(text, speakOpts?.voice, rate, true);
      prepared.delete(key);
      const playback: Playback = {
        stream,
        sources: new Set(),
        nextTime: 0,
        ended: false,
        onEnd: speakOpts?.onEnd,
        onError: speakOpts?.onError,
      };
      current = playback;
      if (!paused && ctx.state === "suspended") void ctx.resume().catch(() => {});
      stream.listen(() => schedule(playback, ctx));
    },
    prepare(text, prepOpts) {
      if (!request || !text) return;
      const rate = prepOpts.rate ?? 1;
      const key = keyOf(text, prepOpts.voice, rate);
      if (prepared.has(key) || current?.stream.key === key) return;
      prepared.set(key, startStream(text, prepOpts.voice, rate, false));
      while (prepared.size > maxPrepared) {
        const oldest = prepared.keys().next().value as string;
        prepared.get(oldest)?.abort();
        prepared.delete(oldest);
      }
    },
    preparedCount: () => prepared.size,
    cancel() {
      dropPrepared();
      if (current) finish(current);
      // A paused context would silence the next reading.
      if (paused && out) void out.resume().catch(() => {});
      paused = false;
    },
    pause() {
      paused = true;
      void out?.suspend().catch(() => {});
    },
    resume() {
      paused = false;
      void out?.resume().catch(() => {});
    },
    voices: () => [],
    loadVoices: () => Promise.resolve([]),
  };
}

/** The app's Kokoro player, shared by on-demand and finished-turn read-aloud. */
export const localTts: LocalTextToSpeech = createLocalTts();
