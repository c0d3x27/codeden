import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { LocalSttPerformance, type WhisperModelId } from "@codeden/contracts";
import { z } from "zod";
import type { ModelPin } from "./catalog";

/**
 * Where each Whisper model runs on this machine (§11.3), kept in `<runtimeDir>/checks.json` so
 * each model is checked once per runtime version, and the model CodeDen recommends from them.
 */

const Records = z.record(z.string(), LocalSttPerformance);

/** Check results for one runtime version, by model. */
export class PerformanceRecords {
  private records: Record<string, LocalSttPerformance>;

  /** `runtime`: e.g. `1.1.3-win32-x64`; a new runtime version starts over. */
  constructor(
    private readonly file: string,
    private readonly runtime: string,
  ) {
    this.records = this.read();
  }

  private key(id: WhisperModelId): string {
    return `${this.runtime}/${id}`;
  }

  private read(): Record<string, LocalSttPerformance> {
    try {
      return Records.parse(JSON.parse(readFileSync(this.file, "utf8")));
    } catch {
      return {};
    }
  }

  get(id: WhisperModelId): LocalSttPerformance | null {
    return this.records[this.key(id)] ?? null;
  }

  /** Every record of this runtime, by model id. */
  all(): Map<string, LocalSttPerformance> {
    const prefix = `${this.runtime}/`;
    return new Map(
      Object.entries(this.records)
        .filter(([key]) => key.startsWith(prefix))
        .map(([key, value]) => [key.slice(prefix.length), value]),
    );
  }

  set(id: WhisperModelId, performance: LocalSttPerformance | null): void {
    const next = { ...this.records };
    if (performance) next[this.key(id)] = performance;
    else delete next[this.key(id)];
    this.records = next;
    mkdirSync(dirname(this.file), { recursive: true });
    const staging = `${this.file}.tmp`;
    writeFileSync(staging, `${JSON.stringify(next, null, 2)}\n`);
    renameSync(staging, this.file);
  }
}

/** A model is fast enough when a short phrase comes back within this. */
const FAST_ENOUGH_MS = 1_500;

/** Most accurate first; English-only models win for English at the same size. */
const ENGLISH_LADDER: WhisperModelId[] = ["large-v3-turbo", "small.en", "base.en", "tiny.en"];
const MULTILINGUAL_LADDER: WhisperModelId[] = ["large-v3-turbo", "small", "base", "tiny"];

/**
 * The most accurate model that is fast enough here. A model's own check counts; others are
 * estimated from the fastest check so far, scaled by their relative cost. Before any check, the
 * large model when a graphics card is likely, else Base.
 */
export function recommendModel(
  models: readonly ModelPin[],
  records: Map<string, LocalSttPerformance>,
  opts: { gpuLikely: boolean; english: boolean },
): WhisperModelId {
  const ladder = (opts.english ? ENGLISH_LADDER : MULTILINGUAL_LADDER).filter((id) =>
    models.some((m) => m.id === id),
  );
  const cost = (id: string) => models.find((m) => m.id === id)?.cost ?? 1;
  let perUnit = Number.POSITIVE_INFINITY;
  for (const [id, r] of records) {
    if (r.testMs !== null) perUnit = Math.min(perUnit, r.testMs / cost(id));
  }
  const fallback = opts.english ? "base.en" : "base";
  if (!Number.isFinite(perUnit)) {
    const values = [...records.values()];
    const gpu = values.length > 0 ? values.some((r) => r.processor === "gpu") : opts.gpuLikely;
    return gpu ? (ladder[0] ?? fallback) : fallback;
  }
  const estimate = (id: WhisperModelId) => records.get(id)?.testMs ?? perUnit * cost(id);
  return ladder.find((id) => estimate(id) <= FAST_ENOUGH_MS) ?? ladder.at(-1) ?? fallback;
}

/** Library folders where Linux distributions install the Vulkan loader. */
const LINUX_LIB_DIRS = [
  "/usr/lib/x86_64-linux-gnu",
  "/usr/lib/aarch64-linux-gnu",
  "/usr/lib64",
  "/usr/lib",
  "/lib64",
  "/lib",
];

/**
 * Whether this machine likely has a graphics card Whisper can use, before any check: Apple
 * silicon always does; elsewhere a graphics driver installs the Vulkan loader.
 */
export function gpuLikely(platform: string): boolean {
  if (platform === "darwin-arm64") return true;
  if (platform.startsWith("win32-")) {
    return existsSync(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "vulkan-1.dll"));
  }
  if (platform.startsWith("linux-")) {
    return LINUX_LIB_DIRS.some((dir) => existsSync(join(dir, "libvulkan.so.1")));
  }
  return false;
}
