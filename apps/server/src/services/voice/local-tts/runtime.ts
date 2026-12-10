import { resolve } from "node:path";
import { Worker } from "node:worker_threads";

/**
 * The seam between CodeDen and the Kokoro runtime (§11.3). The service only talks to these
 * interfaces, so tests inject a fake and never load native code.
 */

export interface KokoroLoadOptions {
  addonPath: string;
  modelPath: string;
  voicesPath: string;
  tokensPath: string;
  threads: number;
}

/** A loaded Kokoro model. One generation runs at a time; the service queues them. */
export interface KokoroModel {
  readonly sampleRate: number;
  /** Synthesise one sentence given as Kokoro phonemes; resolves with mono float samples. */
  generate(
    phonemes: string,
    opts: { speakerId: number; speed: number; signal?: AbortSignal },
  ): Promise<Float32Array>;
  /** Free the model and every byte of native memory it holds. */
  release(): Promise<void>;
}

export type LoadKokoro = (opts: KokoroLoadOptions) => Promise<KokoroModel>;

/**
 * The worker that owns the native runtime. It runs in its own thread so the model's memory is
 * returned to the system when the worker ends (the addon has no explicit free), and it only
 * ever creates a CPU session: the runtime is ONNX Runtime's CPU build.
 */
const WORKER_SOURCE = `
const { parentPort, workerData } = require("node:worker_threads");
const mod = { exports: {} };
let tts = null;
let addon = null;
const cancelled = new Set();
parentPort.on("message", async (msg) => {
  if (msg.type === "cancel") { cancelled.add(msg.id); return; }
  if (msg.type !== "generate") return;
  const { id, codepoints, sid, speed } = msg;
  try {
    const result = await addon.offlineTtsGenerateAsyncWithConfig(tts, {
      text: "",
      generationConfig: { sid, speed, phonemeCodepoints: [codepoints] },
      callback: () => (cancelled.has(id) ? 0 : 1),
    });
    const samples = Float32Array.from(result.samples);
    parentPort.postMessage({ type: "audio", id, samples, cancelled: cancelled.has(id) }, [samples.buffer]);
  } catch (error) {
    parentPort.postMessage({ type: "error", id, message: String(error && error.message || error) });
  } finally {
    cancelled.delete(id);
  }
});
(async () => {
  try {
    process.dlopen(mod, workerData.addonPath);
    addon = mod.exports;
    tts = await addon.createOfflineTtsAsync({
      model: {
        kokoro: { model: workerData.modelPath, voices: workerData.voicesPath, tokens: workerData.tokensPath },
        numThreads: workerData.threads,
        provider: "cpu",
        debug: 0,
      },
      maxNumSentences: 1,
    });
    parentPort.postMessage({ type: "ready", sampleRate: addon.getOfflineTtsSampleRate(tts) });
  } catch (error) {
    parentPort.postMessage({ type: "failed", message: String(error && error.message || error) });
  }
})();
`;

type WorkerReply =
  | { type: "ready"; sampleRate: number }
  | { type: "failed"; message: string }
  | { type: "audio"; id: number; samples: Float32Array; cancelled: boolean }
  | { type: "error"; id: number; message: string };

/** Load Kokoro in a worker thread with the downloaded sherpa-onnx addon. */
export const loadKokoroWorker: LoadKokoro = (opts) =>
  new Promise((resolveLoad, rejectLoad) => {
    // Windows finds the addon's DLLs beside it only through a fully resolved backslash path.
    const worker = new Worker(WORKER_SOURCE, {
      eval: true,
      workerData: {
        ...opts,
        addonPath: resolve(opts.addonPath),
        modelPath: resolve(opts.modelPath),
        voicesPath: resolve(opts.voicesPath),
        tokensPath: resolve(opts.tokensPath),
      },
    });
    const pending = new Map<
      number,
      { resolve: (s: Float32Array) => void; reject: (e: Error) => void }
    >();
    let nextId = 1;
    let ready = false;
    let ended = false;
    const failAll = (error: Error) => {
      for (const job of pending.values()) job.reject(error);
      pending.clear();
    };
    worker.on("message", (msg: WorkerReply) => {
      if (msg.type === "ready") {
        ready = true;
        resolveLoad(model(msg.sampleRate));
      } else if (msg.type === "failed") {
        ended = true;
        void worker.terminate();
        rejectLoad(new Error(`Kokoro couldn't load: ${msg.message}`));
      } else {
        const job = pending.get(msg.id);
        pending.delete(msg.id);
        if (!job) return;
        if (msg.type === "audio") job.resolve(msg.samples);
        else job.reject(new Error(msg.message));
      }
    });
    worker.on("error", (error) => {
      ended = true;
      failAll(error);
      if (!ready) rejectLoad(error);
    });
    worker.on("exit", () => {
      ended = true;
      failAll(new Error("The Kokoro runtime stopped"));
      if (!ready) rejectLoad(new Error("The Kokoro runtime stopped while loading"));
    });

    const model = (sampleRate: number): KokoroModel => ({
      sampleRate,
      generate(phonemes, { speakerId, speed, signal }) {
        if (ended) return Promise.reject(new Error("The Kokoro runtime stopped"));
        const id = nextId++;
        const codepoints = [...phonemes].map((c) => c.codePointAt(0) ?? 32);
        return new Promise<Float32Array>((res, rej) => {
          const onAbort = () => worker.postMessage({ type: "cancel", id });
          signal?.addEventListener("abort", onAbort, { once: true });
          pending.set(id, {
            resolve: (s) => {
              signal?.removeEventListener("abort", onAbort);
              res(s);
            },
            reject: (e) => {
              signal?.removeEventListener("abort", onAbort);
              rej(e);
            },
          });
          worker.postMessage({ type: "generate", id, codepoints, sid: speakerId, speed });
        });
      },
      async release() {
        ended = true;
        await worker.terminate();
      },
    });
  });
