import { z } from "zod";
import { Timestamp } from "./common";

/**
 * One graphics card's load, as its vendor tool reports it. Fields the tool doesn't report are
 * null.
 */
export const GpuUsage = z.object({
  /** "NVIDIA GeForce RTX 4090". */
  name: z.string(),
  /** Busy share of the last moment, 0 to 100. */
  percent: z.number().min(0).max(100).nullable(),
  memoryUsedBytes: z.number().int().nonnegative().nullable(),
  memoryTotalBytes: z.number().int().nonnegative().nullable(),
});
export type GpuUsage = z.infer<typeof GpuUsage>;

/**
 * `GET /api/system/usage`: the load of the computer CodeDen's server runs on, for the compact
 * System panel beside a session (§13). The server samples it on request, at most every few
 * seconds, so any number of open windows cost one sample.
 */
export const SystemUsage = z.object({
  sampledAt: Timestamp,
  cpu: z.object({
    /** Busy share of all cores since the previous sample, 0 to 100; null on the very first one. */
    percent: z.number().min(0).max(100).nullable(),
    /** Logical cores. */
    cores: z.number().int().nonnegative(),
  }),
  memory: z.object({
    usedBytes: z.number().int().nonnegative(),
    totalBytes: z.number().int().nonnegative(),
  }),
  /**
   * Graphics cards, where a vendor tool can report them (NVIDIA's `nvidia-smi` today). Empty when
   * none can: the panel then leaves the GPU out rather than showing zero.
   */
  gpus: z.array(GpuUsage),
});
export type SystemUsage = z.infer<typeof SystemUsage>;
