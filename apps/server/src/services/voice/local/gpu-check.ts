import { spawn } from "node:child_process";
import type { LocalSttPerformance } from "@codeden/contracts";
import { ownNodeEnv } from "@codeden/providers";
import { errorMessage } from "../../errors";

/**
 * Where a Whisper model runs on this machine (§11.3). Each check loads the model in a separate
 * Node.js process, so a graphics driver that crashes or hangs can't take the server down, and
 * transcribes a second of silence. On a graphics card it does that twice: the first run
 * compiles the GPU's shaders (the driver keeps them for later processes), the second is timed.
 */

/** One run of the check script: whether a GPU backend was used, its name, and the time. */
export interface ProbeResult {
  gpu: boolean;
  device: string | null;
  ms: number;
}

export type RunProbe = (
  addonPath: string,
  modelPath: string,
  gpu: boolean,
  timeoutMs: number,
) => Promise<ProbeResult>;

export interface PerformanceCheckRequest {
  /** The build to try on the graphics card (Vulkan, or the macOS build), if there is one. */
  gpuAddon: string | null;
  /** The processor build, used when the graphics card can't be. */
  cpuAddon: string;
  modelPath: string;
}

export type PerformanceCheck = (req: PerformanceCheckRequest) => Promise<LocalSttPerformance>;

/** Long enough for a slow GPU to compile its shaders, or a slow processor to run a large model. */
const PROBE_TIMEOUT_MS = 180_000;

/**
 * The check script, run with `node -e` (`process.argv`: addon, model, `1` for the GPU). It
 * reads whisper.cpp's log to tell whether a GPU backend was picked (`using Vulkan0 backend`)
 * and what the device is called, and prints one JSON line.
 */
const PROBE_SCRIPT = `
const [addon, model, gpu] = process.argv.slice(1);
const mod = { exports: {} };
process.dlopen(mod, addon);
const W = mod.exports.WhisperContext;
const logs = [];
if (typeof W.toggleNativeLog === "function") W.toggleNativeLog(true, (_l, t) => logs.push(String(t)));
const ctx = new W({ filePath: model, useGpu: gpu === "1" });
const silence = new ArrayBuffer(32000);
const tick = () => new Promise((r) => setImmediate(r));
const once = async () => {
  const t = performance.now();
  await ctx.transcribeData(silence, { language: "en" }).promise;
  return performance.now() - t;
};
(async () => {
  let ms = await once();
  await tick();
  const log = logs.join("\\n");
  const backend = /using (\\S+) backend/.exec(log)?.[1] ?? null;
  let device = null;
  if (backend) {
    ms = await once();
    const vk = /^Vulkan(\\d+)$/.exec(backend);
    const named = vk
      ? new RegExp("ggml_vulkan: " + vk[1] + " = (.+?) \\\\(").exec(log)
      : /GPU name:\\s*(.+)/.exec(log) ?? /found device: (.+)/.exec(log);
    device = named ? named[1].trim() : null;
  }
  if (typeof W.toggleNativeLog === "function") W.toggleNativeLog(false);
  process.stdout.write(JSON.stringify({ gpu: backend !== null, device, ms }) + "\\n");
  await ctx.release();
  process.exit(0);
})().catch((e) => {
  process.stderr.write(String(e && e.message ? e.message : e));
  process.exit(1);
});
`;

/** The error line of a failed check's output (Node prints the stack, then its version). */
function failure(stderr: string): string | null {
  const lines = stderr.split("\n").map((l) => l.trim());
  const line =
    lines.find((l) => /^\w*Error:/.test(l)) ?? lines.findLast((l) => l && !/^Node\.js v/.test(l));
  return line ? line.replace(/^\w*Error:\s*/, "").slice(0, 200) : null;
}

/** Run the check script in a child Node.js process (the Electron binary as Node in the app). */
export const runProbe: RunProbe = (addonPath, modelPath, gpu, timeoutMs) =>
  new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ["-e", PROBE_SCRIPT, addonPath, modelPath, gpu ? "1" : "0"],
      {
        env: ownNodeEnv(process.env),
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      },
    );
    let out = "";
    let err = "";
    child.stdout.on("data", (d: Buffer) => {
      out += d.toString();
    });
    child.stderr.on("data", (d: Buffer) => {
      err = (err + d.toString()).slice(-2_000);
    });
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`it took longer than ${Math.round(timeoutMs / 1000)} s`));
    }, timeoutMs);
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("exit", (code, signal) => {
      clearTimeout(timer);
      const line = out.trim().split("\n").pop() ?? "";
      try {
        const parsed = JSON.parse(line) as ProbeResult;
        if (code === 0 && typeof parsed.ms === "number") return resolve(parsed);
      } catch {}
      reject(
        new Error(
          failure(err) ?? (signal ? `it stopped (${signal})` : `it exited with code ${code}`),
        ),
      );
    });
  });

const rounded = (ms: number) => Math.max(0, Math.round(ms));

/**
 * Try the graphics card first; when it isn't there or fails, time the processor build. A
 * processor check that fails too still reports the processor, without a time.
 */
export function performanceCheck(run: RunProbe = runProbe): PerformanceCheck {
  return async ({ gpuAddon, cpuAddon, modelPath }) => {
    let reason = "This platform has no graphics card build";
    if (gpuAddon) {
      try {
        const r = await run(gpuAddon, modelPath, true, PROBE_TIMEOUT_MS);
        if (r.gpu)
          return { processor: "gpu", device: r.device, reason: null, testMs: rounded(r.ms) };
        // whisper.cpp found no usable GPU and ran that check on the processor.
        return {
          processor: "cpu",
          device: null,
          reason: "No graphics card found",
          testMs: rounded(r.ms),
        };
      } catch (error) {
        reason = `The graphics card check failed: ${errorMessage(error)}`;
      }
    }
    try {
      const r = await run(cpuAddon, modelPath, false, PROBE_TIMEOUT_MS);
      return { processor: "cpu", device: null, reason, testMs: rounded(r.ms) };
    } catch {
      return { processor: "cpu", device: null, reason, testMs: null };
    }
  };
}
