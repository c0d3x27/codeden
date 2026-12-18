import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { LocalSttStatus, SttResponse, WhisperModelId } from "@codeden/contracts";
import type { SettingsStore } from "../../../settings-store";
import { errorMessage, ServiceError } from "../../errors";
import {
  currentPlatform,
  GPU_RUNTIME_PINS,
  MODEL_PINS,
  type ModelPin,
  RUNTIME_PINS,
  type RuntimePin,
  WHISPER_RUNTIME_VERSION,
} from "./catalog";
import { downloadVerified, partialPath } from "./download";
import { type PerformanceCheck, performanceCheck } from "./gpu-check";
import {
  abortable,
  cleanTranscript,
  englishDictation,
  fileSize,
  isoLanguage,
  linuxProblem,
} from "./helpers";
import { gpuLikely, PerformanceRecords, recommendModel } from "./performance";
import { ModelPlacement } from "./placement";
import {
  type LoadWhisperRuntime,
  loadNativeRuntime,
  type WhisperModel,
  type WhisperTranscription,
} from "./runtime";
import { RuntimeFiles } from "./runtime-files";
import { parseWav } from "./wav";

export interface LocalSttServiceDeps {
  /** `<home>/deps/whisper`: the runtime, one folder per version and platform. */
  runtimeDir: string;
  /** `<home>/models/whisper`: downloaded models. */
  modelsDir: string;
  settings: SettingsStore;
  /** Overridable for tests (a local fake server and tiny fixture files). */
  fetch?: typeof fetch;
  platform?: string;
  runtimePins?: Record<string, RuntimePin>;
  /** Graphics card builds by platform (none in tests unless given). */
  gpuRuntimePins?: Record<string, RuntimePin>;
  models?: ModelPin[];
  loadRuntime?: LoadWhisperRuntime;
  /** Where a model runs here (a child process in production; a stub in tests). */
  checkPerformance?: PerformanceCheck;
  /** Whether a graphics card is likely before any check (detected unless given). */
  gpuLikely?: boolean;
  /** Unload the model after this long without use (default 10 minutes). */
  idleUnloadMs?: number;
  log?: (message: string) => void;
}

interface Job {
  received: number;
  abort: AbortController;
  promise: Promise<void>;
}

const RUNTIME = "runtime";
const GPU_RUNTIME = "runtime-gpu";

/**
 * Local Whisper (§11.3): downloads the runtime and models into the CodeDen home on demand,
 * with progress, resume and checksum checks, and transcribes uploaded WAV audio in the
 * server process. Downloads run in the background; the UI polls `status()`.
 */
export class LocalSttService {
  private readonly platform: string;
  private readonly runtimePin: RuntimePin | undefined;
  private readonly gpuPin: RuntimePin | undefined;
  private readonly files: RuntimeFiles;
  private readonly models: ModelPin[];
  private readonly problem: string | null;
  private readonly jobs = new Map<string, Job>();
  private readonly errors = new Map<string, string>();
  private readonly placement: ModelPlacement;
  private loaded: { id: WhisperModelId; model: WhisperModel; gpu: boolean } | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private idleTimer: NodeJS.Timeout | undefined;

  constructor(private readonly deps: LocalSttServiceDeps) {
    this.platform = deps.platform ?? currentPlatform();
    this.runtimePin = (deps.runtimePins ?? RUNTIME_PINS)[this.platform];
    this.gpuPin = (deps.gpuRuntimePins ?? GPU_RUNTIME_PINS)[this.platform];
    this.files = new RuntimeFiles({
      runtimeDir: deps.runtimeDir,
      platform: this.platform,
      cpu: this.runtimePin,
      gpu: this.gpuPin,
      fetch: deps.fetch,
      log: deps.log,
    });
    this.models = deps.models ?? MODEL_PINS;
    this.placement = new ModelPlacement({
      records: new PerformanceRecords(
        join(deps.runtimeDir, "checks.json"),
        `${this.runtimePin?.version ?? WHISPER_RUNTIME_VERSION}-${this.platform}`,
      ),
      check: deps.checkPerformance ?? performanceCheck(),
      ensureGpuRuntime: () => this.ensureGpuRuntime(),
      gpuAddon: this.files.gpuAddonPath,
      cpuAddon: this.files.addonPath,
      modelPath: (pin) => this.modelPath(pin),
      log: deps.log,
    });
    this.problem = !this.runtimePin
      ? `No prebuilt Whisper runtime for ${this.platform}`
      : !deps.platform && process.platform === "linux"
        ? linuxProblem()
        : null;
  }

  private modelPath(pin: ModelPin): string {
    return join(this.deps.modelsDir, pin.file);
  }

  private pin(id: WhisperModelId): ModelPin {
    const pin = this.models.find((m) => m.id === id);
    if (!pin) throw new ServiceError(404, "unknown_model", `Unknown Whisper model: ${id}`);
    return pin;
  }

  private modelInstalled(pin: ModelPin): boolean {
    return fileSize(this.modelPath(pin)) === pin.bytes;
  }

  status(): LocalSttStatus {
    const runtime = this.runtimePin;
    const cpuBytes = runtime?.bytes ?? 0;
    const gpuAddon = this.files.separateGpuAddon;
    const gpuJob = this.jobs.get(GPU_RUNTIME);
    const recommended = recommendModel(this.models, this.placement.all(), {
      gpuLikely: this.deps.gpuLikely ?? gpuLikely(this.platform),
      english: englishDictation(this.deps.settings.get().voice.dictation.language),
    });
    return {
      supported: this.problem === null,
      platform: this.platform,
      unsupportedReason: this.problem,
      runtime: {
        version: runtime?.version ?? WHISPER_RUNTIME_VERSION,
        ...this.entry(
          RUNTIME,
          cpuBytes + (this.gpuPin?.bytes ?? 0),
          this.files.installed()
            ? (fileSize(this.files.addonPath) ?? 0) + (gpuAddon ? (fileSize(gpuAddon) ?? 0) : 0)
            : null,
          partialPath(this.files.archivePath()),
          gpuJob && { received: cpuBytes + gpuJob.received },
        ),
      },
      models: this.models.map((m) => ({
        id: m.id,
        label: m.label,
        hint: m.hint,
        englishOnly: m.englishOnly,
        recommended: m.id === recommended,
        ...this.entry(
          m.id,
          m.bytes,
          this.modelInstalled(m) ? fileSize(this.modelPath(m)) : null,
          partialPath(this.modelPath(m)),
        ),
        checking: this.placement.checking(m.id),
        performance: this.placement.get(m.id),
      })),
      location: this.deps.modelsDir,
    };
  }

  /** Where one download stands; `also` is another job that counts as part of it. */
  private entry(
    key: string,
    total: number,
    sizeOnDisk: number | null,
    partial: string,
    also?: { received: number },
  ) {
    const job = this.jobs.get(key) ?? also;
    const state = job
      ? "downloading"
      : sizeOnDisk !== null
        ? "installed"
        : this.errors.has(key)
          ? "failed"
          : "missing";
    return {
      state,
      // A stopped download keeps its partial file and resumes from there.
      receivedBytes: job?.received ?? (state === "installed" ? total : (fileSize(partial) ?? 0)),
      totalBytes: total,
      sizeOnDisk,
      error: state === "failed" ? (this.errors.get(key) ?? null) : null,
    } as const;
  }

  /** Start (or join) downloading the runtime and a model; returns right away. */
  download(id: WhisperModelId): LocalSttStatus {
    if (this.problem) throw new ServiceError(409, "unsupported_platform", this.problem);
    const pin = this.pin(id);
    if (!this.jobs.has(id) && !(this.files.installed() && this.modelInstalled(pin))) {
      this.track(id, async (signal, progress) => {
        await abortable(this.ensureRuntime(), signal);
        if (this.modelInstalled(pin)) return;
        await downloadVerified({
          file: pin,
          dest: this.modelPath(pin),
          fetch: this.deps.fetch,
          signal,
          onProgress: progress,
        });
        this.deps.log?.(`Whisper model ${pin.id} downloaded`);
      })
        // Check where it runs straight away, so the first dictation doesn't wait for it.
        .then(() => this.placement.check(pin))
        .catch(() => {});
    }
    return this.status();
  }

  /** Cancel a running download or delete a downloaded model (and its partial file). */
  async remove(id: WhisperModelId): Promise<LocalSttStatus> {
    const pin = this.pin(id);
    const job = this.jobs.get(id);
    if (job) {
      job.abort.abort();
      await job.promise.catch(() => {});
    }
    // Wait for a transcription that is using the model before freeing it.
    if (this.loaded?.id === id) await this.serially(() => this.unload());
    rmSync(this.modelPath(pin), { force: true });
    rmSync(partialPath(this.modelPath(pin)), { force: true });
    this.errors.delete(id);
    return this.status();
  }

  /**
   * Transcribe a WAV upload with the model chosen in Settings. `prompt`: what Whisper reads as
   * the text before the clip, so project words come out spelled right.
   */
  async transcribe(
    audio: Uint8Array,
    opts: { language?: string | null; prompt?: string; signal?: AbortSignal } = {},
  ): Promise<SttResponse> {
    if (this.problem) throw new ServiceError(409, "unsupported_platform", this.problem);
    const { pcm } = parseWav(audio);
    const pin = this.pin(this.deps.settings.get().voice.dictation.local.model);
    if (!this.files.installed() || !this.modelInstalled(pin)) {
      throw new ServiceError(
        409,
        "model_not_installed",
        `The ${pin.label} Whisper model isn't downloaded yet. Download it in Settings > Voice.`,
      );
    }
    const language = pin.englishOnly ? "en" : (isoLanguage(opts.language) ?? "auto");
    const run = async () =>
      (await this.model(pin)).transcribe(pcm, {
        language,
        prompt: opts.prompt,
        signal: opts.signal,
      });
    return this.serially(async () => {
      const started = performance.now();
      try {
        let result: WhisperTranscription;
        try {
          result = await run();
        } catch (error) {
          // The graphics card failed on this clip: from now on the model runs on the processor.
          if (opts.signal?.aborted || !this.loaded?.gpu) throw error;
          this.placement.useProcessor(pin.id, `The graphics card failed: ${errorMessage(error)}`);
          await this.unload();
          result = await run();
        }
        return {
          text: cleanTranscript(result.text),
          language: result.language ?? (language === "auto" ? null : language),
          engine: "local" as const,
          elapsedMs: Math.round(performance.now() - started),
        };
      } catch (error) {
        if (opts.signal?.aborted) throw new ServiceError(400, "aborted", "Cancelled");
        throw new ServiceError(500, "transcription_failed", errorMessage(error));
      } finally {
        this.armIdleUnload();
      }
    });
  }

  /** Resolves when no download or check is running (tests). */
  async settled(): Promise<void> {
    while (this.jobs.size > 0 || this.placement.running.length > 0) {
      await Promise.allSettled([...this.jobs.values()].map((j) => j.promise));
      await Promise.allSettled(this.placement.running);
    }
  }

  /** Cancel downloads and free the model (server shutdown). A running check ends on its own. */
  async stop(): Promise<void> {
    for (const job of this.jobs.values()) job.abort.abort();
    await Promise.allSettled([...this.jobs.values()].map((j) => j.promise));
    await this.unload();
  }

  private ensureRuntime(): Promise<void> {
    if (!this.runtimePin) return Promise.reject(new Error(this.problem ?? "No runtime"));
    if (this.files.installed()) return Promise.resolve();
    return this.track(RUNTIME, (signal, progress) => this.files.installAll(signal, progress));
  }

  private ensureGpuRuntime(): Promise<void> {
    if (!this.files.gpuMissing()) return Promise.resolve();
    return this.track(GPU_RUNTIME, (signal, progress) => this.files.installGpu(signal, progress));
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
          this.deps.log?.(`Whisper download (${key}) failed: ${errorMessage(error)}`);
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

  /** The model, loaded on the graphics card when its check found one, else the processor. */
  private async model(pin: ModelPin): Promise<WhisperModel> {
    clearTimeout(this.idleTimer);
    if (this.loaded?.id === pin.id) return this.loaded.model;
    await this.unload();
    const where = this.placement.get(pin.id) ?? (await this.placement.check(pin));
    const load = this.deps.loadRuntime ?? loadNativeRuntime;
    const gpuAddon = this.files.gpuAddonPath;
    if (where.processor === "gpu" && gpuAddon && existsSync(gpuAddon)) {
      try {
        const model = await (await load(gpuAddon)).loadModel(this.modelPath(pin), { gpu: true });
        this.loaded = { id: pin.id, model, gpu: true };
        return model;
      } catch (error) {
        this.placement.useProcessor(pin.id, `The graphics card failed: ${errorMessage(error)}`);
      }
    }
    const model = await (await load(this.files.addonPath)).loadModel(this.modelPath(pin), {
      gpu: false,
    });
    this.loaded = { id: pin.id, model, gpu: false };
    return model;
  }

  private armIdleUnload(): void {
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(
      () => void this.serially(() => this.unload()),
      this.deps.idleUnloadMs ?? 10 * 60_000,
    );
    this.idleTimer.unref();
  }

  private async unload(): Promise<void> {
    clearTimeout(this.idleTimer);
    const current = this.loaded;
    this.loaded = null;
    await current?.model.release().catch(() => {});
  }
}
