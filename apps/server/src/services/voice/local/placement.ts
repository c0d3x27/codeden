import type { LocalSttPerformance, WhisperModelId } from "@codeden/contracts";
import { errorMessage } from "../../errors";
import type { ModelPin } from "./catalog";
import type { PerformanceCheck } from "./gpu-check";
import type { PerformanceRecords } from "./performance";

export interface ModelPlacementDeps {
  records: PerformanceRecords;
  check: PerformanceCheck;
  /** Download the graphics card build when it is missing. */
  ensureGpuRuntime: () => Promise<void>;
  /** The graphics card build, if this platform has one. */
  gpuAddon: string | null;
  cpuAddon: string;
  modelPath: (pin: ModelPin) => string;
  log?: (message: string) => void;
}

/**
 * Where each local Whisper model runs (§11.3): the checks, once per model and runtime version
 * (the graphics card first, then the processor, in a child process), and what they found.
 */
export class ModelPlacement {
  private readonly checks = new Map<WhisperModelId, Promise<LocalSttPerformance>>();
  /** Results not kept on disk: the graphics card build couldn't be downloaded this time. */
  private readonly unsaved = new Map<WhisperModelId, LocalSttPerformance>();

  constructor(private readonly deps: ModelPlacementDeps) {}

  /** Where a model runs here, once checked. */
  get(id: WhisperModelId): LocalSttPerformance | null {
    return this.unsaved.get(id) ?? this.deps.records.get(id);
  }

  /** Every result so far, by model id. */
  all(): Map<string, LocalSttPerformance> {
    const all = this.deps.records.all();
    for (const [id, p] of this.unsaved) all.set(id, p);
    return all;
  }

  checking(id: WhisperModelId): boolean {
    return this.checks.has(id);
  }

  /** The checks running now. */
  get running(): Promise<LocalSttPerformance>[] {
    return [...this.checks.values()];
  }

  /** Check where a model runs (joining a check already running). */
  check(pin: ModelPin): Promise<LocalSttPerformance> {
    const running = this.checks.get(pin.id);
    if (running) return running;
    const work = this.run(pin).finally(() => this.checks.delete(pin.id));
    this.checks.set(pin.id, work);
    return work;
  }

  /** The graphics card failed with this model: it runs on the processor from now on. */
  useProcessor(id: WhisperModelId, reason: string): void {
    this.deps.log?.(`Whisper ${id}: ${reason}; using the processor`);
    this.unsaved.delete(id);
    this.deps.records.set(id, { processor: "cpu", device: null, reason, testMs: null });
  }

  private async run(pin: ModelPin): Promise<LocalSttPerformance> {
    let gpuAddon = this.deps.gpuAddon;
    let notSaved: string | null = null;
    try {
      await this.deps.ensureGpuRuntime();
    } catch (error) {
      gpuAddon = null;
      notSaved = `Couldn't download the graphics card build: ${errorMessage(error)}`;
    }
    const result = await this.deps.check({
      gpuAddon,
      cpuAddon: this.deps.cpuAddon,
      modelPath: this.deps.modelPath(pin),
    });
    const where =
      result.processor === "gpu" ? (result.device ?? "the graphics card") : "the processor";
    this.deps.log?.(`Whisper ${pin.id} runs on ${where} (${result.testMs ?? "?"} ms test)`);
    if (notSaved) {
      // Kept in memory only, so the next start tries the graphics card again.
      const kept = { ...result, reason: notSaved };
      this.unsaved.set(pin.id, kept);
      return kept;
    }
    this.unsaved.delete(pin.id);
    this.deps.records.set(pin.id, result);
    return result;
  }
}
