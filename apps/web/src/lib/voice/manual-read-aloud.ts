import type { Settings } from "@codeden/contracts";
import { toast } from "sonner";
import { create } from "zustand";
import { tts as browserTts, type TextToSpeech } from "./engines";
import { type LocalTextToSpeech, localTts } from "./local-tts";
import { chooseLocalVoice } from "./local-voice";
import { chunkSpeech, manualSpeechParagraphs } from "./manual-speech-text";
import { speechQueue as globalQueue } from "./speak";
import type { SpeechQueue } from "./speech-queue";

/** Where the on-demand reading of a message stands. */
export type ManualStatus = "idle" | "loading" | "playing" | "paused";

export interface ManualReadAloudState {
  /** The assistant message being read, or null when nothing is. */
  messageId: string | null;
  status: ManualStatus;
  /** The chunk being spoken (0-based) and how many there are. */
  chunk: number;
  total: number;
}

const IDLE: ManualReadAloudState = { messageId: null, status: "idle", chunk: 0, total: 0 };

/**
 * Reads one assistant message aloud on demand (§11.3), the whole message in order, chunk by
 * chunk, with an on-device browser voice, or with Kokoro on the CodeDen server's CPU when the
 * read-aloud engine is Local (the next chunk is synthesised while the current one plays). Playback goes through the global speech queue
 * so it never overlaps the finished-turn read-aloud: starting it stops what is playing, and
 * queued finished turns wait until it ends. One message at a time; starting another, or
 * replaying, cancels the current one. Every callback checks its run's token, so a cancelled
 * run never touches the state of the next.
 */
export class ManualReader {
  readonly store = create<ManualReadAloudState>(() => IDLE);
  private token = 0;
  private resumed: (() => void) | null = null;
  /** The engine of the current reading (pause, resume and stop go to it). */
  private engine: TextToSpeech;

  constructor(
    private readonly deps: {
      tts: TextToSpeech;
      /** Kokoro, used when `voice.readAloud.engine` is `local`. */
      local?: LocalTextToSpeech;
      queue: SpeechQueue;
      /** Tell the user why reading stopped or could not start. */
      onError: (message: string) => void;
    },
  ) {
    this.engine = deps.tts;
  }

  private engineFor(settings: Settings): { tts: TextToSpeech; local: LocalTextToSpeech | null } {
    const local = settings.voice.readAloud.engine === "local" ? (this.deps.local ?? null) : null;
    return { tts: local ?? this.deps.tts, local };
  }

  get state(): ManualReadAloudState {
    return this.store.getState();
  }

  /** Read `markdown` (the message `messageId`) from the start, replacing anything playing. */
  start(messageId: string, markdown: string, settings: Settings): void {
    const manual = settings.voice.manualReadAloud;
    if (!manual.enabled) return;
    const token = this.halt();
    this.engine.cancel();
    const { tts } = this.engineFor(settings);
    this.engine = tts;
    if (!tts.supported) {
      this.deps.onError("Read aloud isn't available in this browser.");
      return;
    }
    const chunks = chunkSpeech(manualSpeechParagraphs(markdown, { skipCode: manual.skipCode }));
    if (chunks.length === 0) return;
    this.store.setState({ messageId, status: "loading", chunk: 0, total: chunks.length });
    this.deps.queue.playNow({
      key: `manual:${messageId}:${token}`,
      manual: true,
      play: (signal) => this.run(token, chunks, settings, signal),
    });
  }

  pause(): void {
    if (this.state.status !== "playing") return;
    this.engine.pause();
    this.store.setState({ status: "paused" });
  }

  resume(): void {
    if (this.state.status !== "paused") return;
    this.store.setState({ status: "playing" });
    this.engine.resume();
    this.wake();
  }

  /** Stop reading; the rest of the message is dropped. */
  stop(): void {
    if (this.state.status === "idle") return;
    this.halt();
    this.engine.cancel();
  }

  /** Invalidate the current run and go idle; returns the next run's token. */
  private halt(): number {
    this.token++;
    this.store.setState(IDLE);
    this.wake();
    return this.token;
  }

  private wake(): void {
    const resume = this.resumed;
    this.resumed = null;
    resume?.();
  }

  private current(token: number, signal: AbortSignal): boolean {
    return token === this.token && !signal.aborted;
  }

  private async run(
    token: number,
    chunks: string[],
    settings: Settings,
    signal: AbortSignal,
  ): Promise<void> {
    if (!this.current(token, signal)) return;
    try {
      const { tts, local } = this.engineFor(settings);
      let voice: string;
      if (local) voice = settings.voice.readAloud.local.voice;
      else {
        const choice = chooseLocalVoice(await tts.loadVoices(), settings);
        if (!this.current(token, signal)) return;
        if (!choice.ok) {
          this.deps.onError(choice.reason);
          return;
        }
        voice = choice.voice.id;
      }
      this.store.setState({ status: "playing" });
      const rate = settings.voice.manualReadAloud.rate;
      for (const [index, chunk] of chunks.entries()) {
        // Paused between chunks: wait here rather than start the next one.
        while (this.current(token, signal) && this.state.status === "paused") {
          await this.untilResumed(signal);
        }
        if (!this.current(token, signal)) return;
        this.store.setState({ chunk: index });
        const next = chunks[index + 1];
        // Kokoro makes the next chunk while this one plays (only one ahead).
        const ahead = local && next ? () => local.prepare(next, { voice, rate }) : undefined;
        const error = await this.say(tts, chunk, voice, rate, signal, ahead);
        if (error && this.current(token, signal)) {
          this.deps.onError(`Reading aloud stopped: ${error.replace(/\.$/, "")}.`);
          return;
        }
      }
    } finally {
      if (token === this.token) this.store.setState(IDLE);
    }
  }

  private untilResumed(signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      this.resumed = resolve;
      signal.addEventListener("abort", () => resolve(), { once: true });
    });
  }

  /** Speak one chunk; resolves when it ends (with its error, if it failed) or is stopped. */
  private say(
    tts: TextToSpeech,
    text: string,
    voice: string,
    rate: number,
    signal: AbortSignal,
    ahead?: () => void,
  ): Promise<string | null> {
    return new Promise((resolve) => {
      let error: string | null = null;
      const onAbort = () => resolve(null);
      signal.addEventListener("abort", onAbort, { once: true });
      tts.speak(text, {
        voice,
        rate,
        onError: (code) => {
          error = code;
        },
        onEnd: () => {
          signal.removeEventListener("abort", onAbort);
          resolve(error);
        },
      });
      ahead?.();
    });
  }
}

export const manualReader = new ManualReader({
  tts: browserTts,
  local: localTts,
  queue: globalQueue,
  onError: (message) => toast.error("Couldn't read aloud", { description: message }),
});
