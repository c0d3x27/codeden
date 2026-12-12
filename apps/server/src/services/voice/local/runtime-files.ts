import { existsSync } from "node:fs";
import { join } from "node:path";
import { errorMessage } from "../../errors";
import { type RuntimePin, WHISPER_RUNTIME_VERSION } from "./catalog";
import { installAddon } from "./download";

type Progress = (received: number) => void;

/**
 * The Whisper runtime builds on disk (§11.3), one folder per version and platform: the
 * processor build, and the graphics card build on Windows and Linux (`-gpu`).
 */
export class RuntimeFiles {
  constructor(
    private readonly deps: {
      runtimeDir: string;
      platform: string;
      cpu: RuntimePin | undefined;
      gpu: RuntimePin | undefined;
      fetch?: typeof fetch;
      log?: (message: string) => void;
    },
  ) {}

  get addonPath(): string {
    const version = this.deps.cpu?.version ?? WHISPER_RUNTIME_VERSION;
    return join(this.deps.runtimeDir, `${version}-${this.deps.platform}`, "whisper.node");
  }

  /** The graphics card build: its own download on Windows and Linux, the same one on macOS. */
  get gpuAddonPath(): string | null {
    const { gpu, platform, runtimeDir } = this.deps;
    if (gpu) return join(runtimeDir, `${gpu.version}-${platform}-gpu`, "whisper.node");
    return platform.startsWith("darwin-") ? this.addonPath : null;
  }

  /** The graphics card build when it is a download of its own. */
  get separateGpuAddon(): string | null {
    return this.deps.gpu ? this.gpuAddonPath : null;
  }

  installed(): boolean {
    return existsSync(this.addonPath);
  }

  gpuMissing(): boolean {
    const path = this.separateGpuAddon;
    return path !== null && !existsSync(path);
  }

  archivePath(pin = this.deps.cpu): string {
    const name = pin?.url.split("/").pop() ?? "runtime.tgz";
    return join(this.deps.runtimeDir, ".downloads", name);
  }

  /** The processor build, then the graphics card build, which may fail: it's optional. */
  async installAll(signal: AbortSignal, progress: Progress): Promise<void> {
    const { cpu, gpu, platform } = this.deps;
    if (!cpu) throw new Error(`No prebuilt Whisper runtime for ${platform}`);
    await installAddon(
      cpu,
      this.archivePath(cpu),
      this.addonPath,
      signal,
      progress,
      this.deps.fetch,
    );
    this.deps.log?.(`Whisper runtime ${cpu.version} installed for ${platform}`);
    if (!gpu || !this.gpuMissing()) return;
    try {
      await this.installGpu(signal, (r) => progress(cpu.bytes + r));
    } catch (error) {
      if (signal.aborted) throw error;
      // The check downloads it again before use; until then the processor build runs.
      this.deps.log?.(`Whisper graphics card build not installed: ${errorMessage(error)}`);
    }
  }

  async installGpu(signal: AbortSignal, progress: Progress): Promise<void> {
    const { gpu, platform } = this.deps;
    const path = this.separateGpuAddon;
    if (!gpu || !path) return;
    await installAddon(gpu, this.archivePath(gpu), path, signal, progress, this.deps.fetch);
    this.deps.log?.(`Whisper graphics card build ${gpu.version} installed for ${platform}`);
  }
}
