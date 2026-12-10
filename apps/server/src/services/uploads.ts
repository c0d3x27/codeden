import { createHash, randomUUID } from "node:crypto";
import { createWriteStream, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { AttachmentUpload } from "@codeden/contracts";
import { z } from "zod";
import { badRequest, ServiceError } from "./errors";

/** How long an upload waits to be sent with a message before it is removed. */
export const UPLOAD_TTL_MS = 24 * 60 * 60 * 1000;

/** A staged upload: what the browser said about it, and what the server counted. */
export interface StagedUpload extends AttachmentUpload {
  sha256: string;
  /** The staged file. Moved, not copied, into the artifacts when a message names it. */
  file: string;
}

const Meta = z.object({
  uploadId: z.uuid(),
  name: z.string(),
  mediaType: z.string(),
  sizeBytes: z.int().nonnegative(),
  sha256: z.string(),
});

/** `413 attachment_too_large`, naming the file and the limit. */
export function tooLarge(name: string, limitMb: number): ServiceError {
  return new ServiceError(
    413,
    "attachment_too_large",
    `${name} is larger than the ${limitMb} MB attachment limit`,
  );
}

/**
 * Files attached in the app, received before the message that sends them (`<home>/uploads`).
 * Each is streamed to disk with its size counted and its SHA-256 taken as it arrives, so a
 * large file never sits in memory, and refused as soon as it passes the limit. A message takes
 * an upload once (`take`); the artifacts move the file into the session's folder.
 */
export class UploadStore {
  constructor(
    private readonly dir: string,
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * Stream `body` to a new staged file. Refuses a declared or counted size over `limitBytes`
   * with `tooLarge`, removing what was written; nothing is kept on any failure.
   */
  async receive(
    body: NodeJS.ReadableStream,
    meta: { name: string; mediaType: string; declaredBytes?: number },
    limit: { bytes: number; mb: number },
  ): Promise<AttachmentUpload> {
    if (meta.declaredBytes !== undefined && meta.declaredBytes > limit.bytes) {
      throw tooLarge(meta.name, limit.mb);
    }
    mkdirSync(this.dir, { recursive: true });
    this.sweep();
    const uploadId = randomUUID();
    const file = join(this.dir, uploadId);
    const hash = createHash("sha256");
    let sizeBytes = 0;
    const counter = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        sizeBytes += chunk.length;
        if (sizeBytes > limit.bytes) return done(tooLarge(meta.name, limit.mb));
        hash.update(chunk);
        done(null, chunk);
      },
    });
    try {
      await pipeline(body, counter, createWriteStream(file, { flags: "wx" }));
    } catch (error) {
      rmSync(file, { force: true });
      if (error instanceof ServiceError) throw error;
      throw badRequest(`The upload of ${meta.name} did not complete`, "upload_failed");
    }
    const upload = { uploadId, name: meta.name, mediaType: meta.mediaType, sizeBytes };
    await writeFile(`${file}.json`, JSON.stringify({ ...upload, sha256: hash.digest("hex") }));
    return upload;
  }

  /**
   * The staged upload `uploadId`, once: its record is removed, so a second message can't take
   * it again (the caller moves the file). Refuses an id it doesn't hold.
   */
  take(uploadId: string): StagedUpload {
    const staged = this.staged(uploadId);
    rmSync(`${staged.file}.json`, { force: true });
    return staged;
  }

  /**
   * True while `uploadId` is staged, not taken yet, and its file is whole (the size its record
   * names), so a `take` of it will succeed.
   */
  has(uploadId: string): boolean {
    try {
      this.staged(uploadId);
      return true;
    } catch {
      return false;
    }
  }

  /** The staged upload `uploadId`, left in place. Refuses an id it doesn't hold. */
  private staged(uploadId: string): StagedUpload {
    const id = z.uuid().safeParse(uploadId);
    const file = id.success ? join(this.dir, id.data) : "";
    let meta: z.infer<typeof Meta> | undefined;
    try {
      meta = Meta.parse(JSON.parse(readFileSync(`${file}.json`, "utf8")));
      if (statSync(file).size !== meta.sizeBytes) meta = undefined;
    } catch {
      meta = undefined;
    }
    if (!id.success || !meta || meta.uploadId !== id.data) {
      throw badRequest(`No upload ${uploadId}; attach the file again`, "unknown_upload");
    }
    return { ...meta, file };
  }

  /** Remove uploads no message took within `UPLOAD_TTL_MS`. */
  sweep(): void {
    let names: string[];
    try {
      names = readdirSync(this.dir);
    } catch {
      return;
    }
    const cutoff = this.now() - UPLOAD_TTL_MS;
    for (const name of names) {
      const path = join(this.dir, name);
      try {
        if (statSync(path).mtimeMs < cutoff) rmSync(path, { force: true });
      } catch {
        // Gone already, or in use: the next sweep tries again.
      }
    }
  }
}
