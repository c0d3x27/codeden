import { type Dirent, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

/** Size of a file in bytes, or null when it is missing. */
export function fileSize(path: string): number | null {
  try {
    return statSync(path).size;
  } catch {
    return null;
  }
}

/** Bytes of every file under a folder (0 when it is missing). */
export function treeSize(path: string): number {
  let total = 0;
  let entries: Dirent[];
  try {
    entries = readdirSync(path, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    const child = join(path, entry.name);
    if (entry.isDirectory()) total += treeSize(child);
    else if (entry.isFile()) total += fileSize(child) ?? 0;
  }
  return total;
}

/** 16-bit PCM frame: little-endian uint32 byte length, then the samples (see `LocalTtsRequest`). */
export function encodeFrame(samples: Float32Array): Uint8Array {
  const frame = new Uint8Array(4 + samples.length * 2);
  const view = new DataView(frame.buffer);
  view.setUint32(0, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i] ?? 0));
    view.setInt16(4 + i * 2, Math.round(s * 32767), true);
  }
  return frame;
}
