import { gunzipSync } from "node:zlib";

const BLOCK = 512;

function field(header: Buffer, start: number, length: number): string {
  const raw = header.subarray(start, start + length).toString("utf8");
  const nul = raw.indexOf("\0");
  return nul === -1 ? raw : raw.slice(0, nul);
}

/** Largest unpacked archive read (an npm package tarball is far smaller). */
export const MAX_TAR_BYTES = 256 * 1024 * 1024;

/**
 * Read one regular file out of a gzipped tar archive (an npm package tarball). Only the
 * named entry is returned, so nothing in the archive decides where files are written.
 */
export function extractTgzEntry(archive: Uint8Array, entry: string): Buffer {
  const found = extractTgzEntries(archive, [entry]).get(entry);
  if (!found) throw new Error(`${entry} is not in the archive`);
  return found;
}

/**
 * Read the named regular files out of a gzipped tar archive; throws when one is missing.
 * The archive is unpacked in memory up to `maxBytes`, and only the named entries come back,
 * so paths, links and modes inside the archive never decide what is written where.
 */
export function extractTgzEntries(
  archive: Uint8Array,
  entries: string[],
  maxBytes = MAX_TAR_BYTES,
): Map<string, Buffer> {
  const wanted = new Set(entries);
  const out = new Map<string, Buffer>();
  const tar = gunzipSync(archive, { maxOutputLength: maxBytes });
  let offset = 0;
  while (offset + BLOCK <= tar.length) {
    const header = tar.subarray(offset, offset + BLOCK);
    const name = field(header, 0, 100);
    if (!name) break; // two zero blocks end the archive
    const size = Number.parseInt(field(header, 124, 12).trim() || "0", 8);
    if (!Number.isFinite(size) || size < 0) throw new Error("Corrupt archive header");
    const type = String.fromCharCode(header[156] ?? 0);
    const prefix = field(header, 257, 6).startsWith("ustar") ? field(header, 345, 155) : "";
    const path = prefix ? `${prefix}/${name}` : name;
    const start = offset + BLOCK;
    if ((type === "0" || type === "\0") && wanted.has(path) && !out.has(path)) {
      if (start + size > tar.length) throw new Error("Archive is truncated");
      out.set(path, Buffer.from(tar.subarray(start, start + size)));
    }
    offset = start + Math.ceil(size / BLOCK) * BLOCK;
  }
  const missing = entries.find((e) => !out.has(e));
  if (missing) throw new Error(`${missing} is not in the archive`);
  return out;
}
