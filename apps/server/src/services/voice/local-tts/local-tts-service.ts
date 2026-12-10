import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type {
  KokoroModelId,
  LocalTtsModel,
  LocalTtsRequest,
  LocalTtsStatus,
} from "@codeden/contracts";
import type { SettingsStore } from "../../../settings-store";
import { errorMessage, ServiceError } from "../../errors";
import { currentPlatform } from "../local/catalog";
import { downloadVerified, partialPath } from "../local/download";
import { extractTgzEntries } from "../local/tgz";
import {
  DEFAULT_KOKORO_VOICE,
  KOKORO_DIR,
  KOKORO_VOICES,
  kokoroSpeakerId,
  SHARED_TTS_FILES,
  TTS_MODEL_PINS,
  TTS_RUNTIME_PINS,
  TTS_RUNTIME_VERSION,
  TTS_THREADS,
  type TtsFilePin,
  type TtsModelPin,
  type TtsRuntimePin,
} from "./catalog";
import { encodeFrame, fileSize, treeSize } from "./files";
import { KokoroFrontend, parseLexicon, parseTokens, segmentText } from "./g2p";
import { type KokoroModel, type LoadKokoro, loadKokoroWorker } from "./runtime";

export interface LocalTtsServiceDeps {
  /** `<home>/deps/tts`: the runtime, one folder per version and platform. */
  runtimeDir: string;
  /** `<home>/models/tts`: downloaded models. */
  modelsDir: string;
  settings: SettingsStore;
  /** Overridable for tests (a local fake server and tiny fixture files). */
  fetch?: typeof fetch;
  platform?: string;
  runtimePins?: Record<string, TtsRuntimePin>;
  models?: TtsModelPin[];
  sharedFiles?: TtsFilePin[];
  loadKokoro?: LoadKokoro;
  /** Unload the model after this long without use (default 5 minutes). */
  idleUnloadMs?: number;
  log?: (message: string) => void;
}

interface Job {
  received: number;
  abort: AbortController;
  promise: Promise<void>;
}

interface Loaded {
  id: KokoroModelId;
  model: KokoroModel;
  frontends: Map<"us" | "gb", KokoroFrontend>;
}

const RUNTIME = "runtime";

/**
 * Local Kokoro (§11.3): downloads the sherpa-onnx runtime and a Kokoro model into the CodeDen
 * home on demand, with progress, resume, cancellation and checksum checks, and synthesises
 * speech on the CPU in a worker thread, one sentence at a time, so audio streams to the
 * browser as it is made. Nothing is sent anywhere: synthesis needs no network at all.
 */
export class LocalTtsService {
  private readonly platform: string;
  private readonly runtimePin: TtsRuntimePin | undefined;
  private readonly models: TtsModelPin[];
  private readonly shared: TtsFilePin[];
  private readonly problem: string | null;
  private readonly jobs = new Map<string, Job>();
  private readonly errors = new Map<string, string>();
  private loaded: Loaded | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private idleTimer: NodeJS.Timeout | undefined;

  constructor(private readonly deps: LocalTtsServiceDeps) {
    this.platform = deps.platform ?? currentPlatform();
    this.runtimePin = (deps.runtimePins ?? TTS_RUNTIME_PINS)[this.platform];
    this.models = deps.models ?? TTS_MODEL_PINS;
    this.shared = deps.sharedFiles ?? SHARED_TTS_FILES;
    this.problem = this.runtimePin
      ? null
      : `Local Kokoro isn't available for ${this.platform} yet (Windows x64 only)`;
    cleanStaging(deps.runtimeDir);
  }

  private get runtimeFolder(): string {
    const version = this.runtimePin?.version ?? TTS_RUNTIME_VERSION;
    return join(this.deps.runtimeDir, `${version}-${this.platform}`);
  }

  private get modelFolder(): string {
    return join(this.deps.modelsDir, KOKORO_DIR);
  }

  private filePath(pin: TtsFilePin): string {
    return join(this.modelFolder, pin.file);
  }

  private pin(id: KokoroModelId): TtsModelPin {
    const pin = this.models.find((m) => m.id === id);
    if (!pin) throw new ServiceError(404, "unknown_model", `Unknown Kokoro model: ${id}`);
    return pin;
  }

  private filesOf(pin: TtsModelPin): TtsFilePin[] {
    return [pin.onnx, ...this.shared];
  }

  private runtimeInstalled(): boolean {
    const pin = this.runtimePin;
    return Boolean(pin?.files.every((f) => existsSync(join(this.runtimeFolder, f))));
  }

  private modelInstalled(pin: TtsModelPin): boolean {
    return this.filesOf(pin).every((f) => fileSize(this.filePath(f)) === f.bytes);
  }

  status(): LocalTtsStatus {
    const runtime = this.runtimePin;
    const runtimeJob = this.jobs.get(RUNTIME);
    const runtimeInstalled = this.runtimeInstalled();
    const archive = partialPath(this.archivePath());
    const runtimeState = runtimeJob
      ? "downloading"
      : runtimeInstalled
        ? "installed"
        : this.errors.has(RUNTIME)
          ? "failed"
          : "missing";
    return {
      supported: this.problem === null,
      platform: this.platform,
      unsupportedReason: this.problem,
      runtime: {
        version: runtime?.version ?? TTS_RUNTIME_VERSION,
        state: runtimeState,
        receivedBytes:
          runtimeJob?.received ??
          (runtimeInstalled ? (runtime?.bytes ?? 0) : (fileSize(archive) ?? 0)),
        totalBytes: runtime?.bytes ?? 0,
        sizeOnDisk: runtimeInstalled ? treeSize(this.runtimeFolder) : null,
        error: runtimeState === "failed" ? (this.errors.get(RUNTIME) ?? null) : null,
      },
      models: this.models.map((m) => this.modelStatus(m)),
      voices: KOKORO_VOICES,
      location: this.deps.modelsDir,
      diskBytes: treeSize(this.deps.runtimeDir) + treeSize(this.deps.modelsDir),
      loaded: this.loaded?.id ?? null,
    };
  }

  private modelStatus(m: TtsModelPin): LocalTtsModel {
    const files = this.filesOf(m);
    const total = files.reduce((sum, f) => sum + f.bytes, 0);
    const job = this.jobs.get(m.id);
    const installed = this.modelInstalled(m);
    const state = job
      ? "downloading"
      : installed
        ? "installed"
        : this.errors.has(m.id)
          ? "failed"
          : "missing";
    const onDisk = (f: TtsFilePin) =>
      fileSize(this.filePath(f)) ?? fileSize(partialPath(this.filePath(f))) ?? 0;
    return {
      id: m.id,
      label: m.label,
      hint: m.hint,
      precision: m.precision,
      recommended: m.recommended,
      state,
      receivedBytes:
        job?.received ??
        (installed ? total : files.reduce((s, f) => s + Math.min(onDisk(f), f.bytes), 0)),
      totalBytes: total,
      sizeOnDisk: installed
        ? files.reduce((s, f) => s + (fileSize(this.filePath(f)) ?? 0), 0)
        : null,
      error: state === "failed" ? (this.errors.get(m.id) ?? null) : null,
    };
  }

  /** Start (or join) downloading the runtime and a model; returns right away. */
  download(id: KokoroModelId): LocalTtsStatus {
    if (this.problem) throw new ServiceError(409, "unsupported_platform", this.problem);
    const pin = this.pin(id);
    if (!this.jobs.has(id) && !(this.runtimeInstalled() && this.modelInstalled(pin))) {
      this.track(id, async (signal, progress) => {
        await this.ensureRuntime(signal);
        let done = 0;
        for (const file of this.filesOf(pin)) {
          const dest = this.filePath(file);
          if (fileSize(dest) !== file.bytes) {
            await downloadVerified({
              file,
              dest,
              fetch: this.deps.fetch,
              signal,
              onProgress: (received) => progress(done + received),
            });
          }
          done += file.bytes;
          progress(done);
        }
        this.deps.log?.(`Kokoro model ${pin.id} downloaded`);
      }).catch(() => {});
    }
    return this.status();
  }

  /**
   * Cancel a running download or delete a downloaded model. Files the other model still uses
   * stay; when no Kokoro model is left, the shared files and the runtime go too.
   */
  async remove(id: KokoroModelId): Promise<LocalTtsStatus> {
    const pin = this.pin(id);
    const job = this.jobs.get(id);
    if (job) {
      job.abort.abort();
      await job.promise.catch(() => {});
    }
    if (this.loaded?.id === id) await this.serially(() => this.unload());
    await rm(this.filePath(pin.onnx), { force: true });
    await rm(partialPath(this.filePath(pin.onnx)), { force: true });
    this.errors.delete(id);
    const others = this.models.filter((m) => m.id !== id);
    const inUse = others.some((m) => this.jobs.has(m.id) || this.modelInstalled(m));
    if (!inUse) {
      const runtimeJob = this.jobs.get(RUNTIME);
      runtimeJob?.abort.abort();
      await runtimeJob?.promise.catch(() => {});
      await this.serially(() => this.unload());
      for (const file of this.shared) {
        await rm(this.filePath(file), { force: true });
        await rm(partialPath(this.filePath(file)), { force: true });
      }
      await rm(this.deps.runtimeDir, { recursive: true, force: true });
      this.errors.delete(RUNTIME);
    }
    return this.status();
  }

  /**
   * Check a request and return the audio as frames, one per sentence, made only as they are
   * pulled. Throws before any audio when the model isn't downloaded or the voice is unknown.
   */
  synthesize(req: LocalTtsRequest, signal?: AbortSignal): AsyncGenerator<Uint8Array> {
    if (this.problem) throw new ServiceError(409, "unsupported_platform", this.problem);
    const settings = this.deps.settings.get().voice.readAloud.local;
    const pin = this.pin(settings.model);
    if (!this.runtimeInstalled() || !this.modelInstalled(pin)) {
      throw new ServiceError(
        409,
        "model_not_installed",
        `The ${pin.label} model isn't downloaded yet. Download it in Settings > Voice.`,
      );
    }
    const voice = req.voice ?? settings.voice ?? DEFAULT_KOKORO_VOICE;
    const speakerId = kokoroSpeakerId(voice);
    if (speakerId < 0)
      throw new ServiceError(400, "unknown_voice", `Unknown Kokoro voice: ${voice}`);
    const segments = segmentText(req.text, { quickStart: req.quickStart });
    const accent = voice.startsWith("b") ? "gb" : "us";
    return this.frames(pin, segments, { speakerId, accent, speed: req.speed ?? 1, signal });
  }

  private async *frames(
    pin: TtsModelPin,
    segments: string[],
    opts: { speakerId: number; accent: "us" | "gb"; speed: number; signal?: AbortSignal },
  ): AsyncGenerator<Uint8Array> {
    for (const segment of segments) {
      if (opts.signal?.aborted) return;
      const samples = await this.serially(async () => {
        if (opts.signal?.aborted) return null;
        const loaded = await this.load(pin);
        const phonemes = (await this.frontend(loaded, opts.accent)).phonemize(segment);
        if (!phonemes) return null;
        try {
          return await loaded.model.generate(phonemes, {
            speakerId: opts.speakerId,
            speed: opts.speed,
            signal: opts.signal,
          });
        } finally {
          this.armIdleUnload();
        }
      });
      if (opts.signal?.aborted) return;
      if (samples && samples.length > 0) yield encodeFrame(samples);
    }
  }

  /** Resolves when no download is running (tests). */
  async settled(): Promise<void> {
    while (this.jobs.size > 0) {
      await Promise.allSettled([...this.jobs.values()].map((j) => j.promise));
    }
  }

  /** Cancel downloads and free the model (server shutdown). */
  async stop(): Promise<void> {
    for (const job of this.jobs.values()) job.abort.abort();
    await this.settled();
    await this.serially(() => this.unload());
  }

  private archivePath(): string {
    const name = this.runtimePin?.url.split("/").pop() ?? "runtime.tgz";
    return join(this.deps.runtimeDir, ".downloads", name);
  }

  private ensureRuntime(signal: AbortSignal): Promise<void> {
    const pin = this.runtimePin;
    if (!pin) return Promise.reject(new Error(this.problem ?? "No runtime"));
    if (this.runtimeInstalled()) return Promise.resolve();
    const job = this.track(RUNTIME, async (runtimeSignal, progress) => {
      const archive = this.archivePath();
      await downloadVerified({
        file: pin,
        dest: archive,
        fetch: this.deps.fetch,
        signal: runtimeSignal,
        onProgress: progress,
      });
      const entries = extractTgzEntries(
        await readFile(archive),
        pin.files.map((f) => `package/${f}`),
      );
      // Unpack beside the final folder, then move it into place in one rename.
      const staging = `${this.runtimeFolder}.tmp`;
      await rm(staging, { recursive: true, force: true });
      await mkdir(staging, { recursive: true });
      for (const file of pin.files) {
        const bytes = entries.get(`package/${file}`);
        if (!bytes || bytes.length === 0) throw new Error(`The runtime archive has no ${file}`);
        await writeFile(join(staging, file), bytes, { mode: 0o755 });
      }
      await rm(this.runtimeFolder, { recursive: true, force: true });
      await rename(staging, this.runtimeFolder);
      await rm(archive, { force: true });
      this.deps.log?.(`Kokoro runtime sherpa-onnx ${pin.version} installed for ${this.platform}`);
    });
    // Cancelling the model download also stops the runtime download it is waiting on.
    const onAbort = () => this.jobs.get(RUNTIME)?.abort.abort();
    signal.addEventListener("abort", onAbort, { once: true });
    return job.finally(() => signal.removeEventListener("abort", onAbort));
  }

  /** Run one download at a time per key; callers join a running one. */
  private track(
    key: string,
    work: (signal: AbortSignal, progress: (received: number) => void) => Promise<void>,
  ): Promise<void> {
    const running = this.jobs.get(key);
    if (running) return running.promise;
    const abort = new AbortController();
    const job: Job = { received: 0, abort, promise: Promise.resolve() };
    this.errors.delete(key);
    job.promise = work(abort.signal, (received) => {
      job.received = received;
    })
      .catch((error: unknown) => {
        if (!abort.signal.aborted) {
          this.errors.set(key, errorMessage(error));
          this.deps.log?.(`Kokoro download (${key}) failed: ${errorMessage(error)}`);
        }
        throw error;
      })
      .finally(() => this.jobs.delete(key));
    this.jobs.set(key, job);
    return job.promise;
  }

  private serially<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(fn, fn);
    this.queue = next.catch(() => {});
    return next;
  }

  private async load(pin: TtsModelPin): Promise<Loaded> {
    clearTimeout(this.idleTimer);
    if (this.loaded?.id === pin.id) return this.loaded;
    await this.unload();
    const tokens = this.shared.find((f) => f.file === "tokens.txt");
    const voices = this.shared.find((f) => f.file === "voices.bin");
    if (!tokens || !voices) throw new Error("The Kokoro voice files are missing");
    const started = performance.now();
    const model = await (this.deps.loadKokoro ?? loadKokoroWorker)({
      addonPath: join(this.runtimeFolder, this.runtimePin?.addon ?? "sherpa-onnx.node"),
      modelPath: this.filePath(pin.onnx),
      voicesPath: this.filePath(voices),
      tokensPath: this.filePath(tokens),
      threads: TTS_THREADS,
    });
    this.loaded = { id: pin.id, model, frontends: new Map() };
    this.deps.log?.(`Kokoro ${pin.id} loaded in ${Math.round(performance.now() - started)} ms`);
    return this.loaded;
  }

  private async frontend(loaded: Loaded, accent: "us" | "gb"): Promise<KokoroFrontend> {
    const cached = loaded.frontends.get(accent);
    if (cached) return cached;
    const tokensFile = this.shared.find((f) => f.file === "tokens.txt");
    const lexiconFile = this.shared.find((f) => f.file === `lexicon-${accent}-en.txt`);
    if (!tokensFile || !lexiconFile) throw new Error("The Kokoro lexicon is missing");
    const frontend = new KokoroFrontend({
      lexicon: parseLexicon(await readFile(this.filePath(lexiconFile), "utf8")),
      tokens: parseTokens(readFileSync(this.filePath(tokensFile), "utf8")),
      british: accent === "gb",
    });
    loaded.frontends.set(accent, frontend);
    return frontend;
  }

  private armIdleUnload(): void {
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(
      () => void this.serially(() => this.unload()),
      this.deps.idleUnloadMs ?? 5 * 60_000,
    );
    this.idleTimer.unref();
  }

  private async unload(): Promise<void> {
    clearTimeout(this.idleTimer);
    const current = this.loaded;
    this.loaded = null;
    if (!current) return;
    await current.model.release().catch(() => {});
    this.deps.log?.(`Kokoro ${current.id} unloaded`);
  }
}

/** Remove a staging folder an interrupted runtime install left behind. */
function cleanStaging(runtimeDir: string): void {
  try {
    for (const entry of readdirSync(runtimeDir)) {
      if (entry.endsWith(".tmp")) rmSync(join(runtimeDir, entry), { recursive: true, force: true });
    }
  } catch {
    // no runtime folder yet
  }
}
