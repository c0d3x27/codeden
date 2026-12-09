import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import type { UserInput } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Database, openDatabase } from "../src/db/client";
import { EventStore } from "../src/events/store";
import { ArtifactService } from "../src/services/artifacts";
import { ServiceError } from "../src/services/errors";
import { UPLOAD_TTL_MS, UploadStore } from "../src/services/uploads";
import { sampleSession } from "./helpers";
import { removeTree } from "./support/remove-tree";

let dir: string;
let uploadsDir: string;
let database: Database;
let uploads: UploadStore;
let artifacts: ArtifactService;
let clock: number;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "codeden-uploads-"));
  uploadsDir = join(dir, "uploads");
  database = openDatabase(join(dir, "codeden.db"));
  const store = new EventStore(database.db);
  store.append([{ type: "session.created", sessionId: "s1", payload: { session: sampleSession } }]);
  clock = Date.now();
  uploads = new UploadStore(uploadsDir, () => clock);
  artifacts = new ArtifactService(database.db, store, join(dir, "artifacts"), uploads);
});

afterEach(async () => {
  database.close();
  await removeTree(dir);
});

const owner = { sessionId: "s1", projectId: null };
const limit = (mb: number) => ({ bytes: mb * 1024 * 1024, mb });

/** A body that arrives in `chunks` pieces of `size` bytes, like a large upload would. */
function chunked(chunks: number, size: number): Readable {
  let sent = 0;
  return new Readable({
    read() {
      this.push(sent++ < chunks ? Buffer.alloc(size, sent) : null);
    },
  });
}

describe("attachment uploads", () => {
  it("streams a file to disk and moves it into the session's artifacts once a message names it", async () => {
    const bytes = Buffer.from("line 1\nline 2\n");
    const upload = await uploads.receive(
      Readable.from([bytes]),
      { name: "server.log", mediaType: "text/plain" },
      limit(100),
    );
    expect(upload).toMatchObject({ name: "server.log", mediaType: "text/plain", sizeBytes: 14 });
    const sent: UserInput = {
      text: "look at this",
      attachments: [
        {
          type: "file",
          path: "server.log",
          name: "server.log",
          mediaType: "text/plain",
          source: { type: "upload", uploadId: upload.uploadId },
        },
      ],
    };
    const stored = artifacts.externalizeAttachments(sent, owner);
    const file = stored.attachments[0];
    if (file?.type !== "file" || file.source?.type !== "artifact") throw new Error("not stored");
    const artifact = artifacts.get(file.source.artifactId);
    expect(artifact).toMatchObject({ kind: "file", sizeBytes: 14, sessionId: "s1" });
    expect(artifact.sha256).toBe(createHash("sha256").update(bytes).digest("hex"));
    const forRunner = artifacts.resolveAttachments(stored, owner);
    const path = forRunner.attachments[0]?.type === "file" ? forRunner.attachments[0].path : "";
    expect(readFileSync(path)).toEqual(bytes);
    // Moved, not copied: nothing is left in the uploads folder, and the id can't be used again.
    expect(readdirSync(uploadsDir)).toEqual([]);
    expect(() => artifacts.externalizeAttachments(sent, owner)).toThrow(/No upload/);
  });

  it("stores an uploaded image as an image artifact the runner gets as a path", async () => {
    const png = Buffer.from("89504e470d0a1a0a", "hex");
    const upload = await uploads.receive(
      Readable.from([png]),
      { name: "shot.png", mediaType: "image/png" },
      limit(100),
    );
    const stored = artifacts.externalizeAttachments(
      {
        text: "what is this?",
        attachments: [
          {
            type: "image",
            mediaType: "image/png",
            name: "shot.png",
            source: { type: "upload", uploadId: upload.uploadId },
          },
        ],
      },
      owner,
    );
    const resolved = artifacts.resolveAttachments(stored, owner).attachments[0];
    if (resolved?.type !== "image" || resolved.source.type !== "path") throw new Error("no path");
    expect(readFileSync(resolved.source.path)).toEqual(png);
  });

  it("takes a file larger than 20 MB, in chunks, within the limit", async () => {
    const upload = await uploads.receive(
      chunked(21, 1024 * 1024),
      { name: "capture.pcap", mediaType: "application/vnd.tcpdump.pcap" },
      limit(100),
    );
    expect(upload.sizeBytes).toBe(21 * 1024 * 1024);
  });

  it("refuses a declared or counted size over the limit with 413, and keeps nothing", async () => {
    const declared = uploads.receive(
      Readable.from([Buffer.alloc(1)]),
      { name: "huge.bin", mediaType: "application/octet-stream", declaredBytes: 2 * 1024 * 1024 },
      limit(1),
    );
    await expect(declared).rejects.toMatchObject({
      status: 413,
      code: "attachment_too_large",
      message: "huge.bin is larger than the 1 MB attachment limit",
    });
    // No declared size (or a false one): counted as it streams, stopped past the limit.
    const counted = uploads.receive(
      chunked(3, 512 * 1024),
      { name: "big.bin", mediaType: "application/octet-stream" },
      limit(1),
    );
    await expect(counted).rejects.toBeInstanceOf(ServiceError);
    await expect(counted).rejects.toMatchObject({ status: 413 });
    expect(existsSync(uploadsDir) ? readdirSync(uploadsDir) : []).toEqual([]);
  });

  it("refuses unknown or malformed upload ids", () => {
    expect(() => uploads.take("not-a-uuid")).toThrow(/No upload/);
    expect(() => uploads.take("0b6f2d4e-5c1a-4f3e-9d2b-7a8c9e0f1a2b")).toThrow(/No upload/);
  });

  it("removes uploads no message took within a day", async () => {
    const upload = await uploads.receive(
      Readable.from([Buffer.from("x")]),
      { name: "a.txt", mediaType: "text/plain" },
      limit(1),
    );
    const old = new Date(clock - UPLOAD_TTL_MS - 1000);
    for (const name of readdirSync(uploadsDir)) utimesSync(join(uploadsDir, name), old, old);
    uploads.sweep();
    expect(readdirSync(uploadsDir)).toEqual([]);
    expect(() => uploads.take(upload.uploadId)).toThrow(/No upload/);
  });
});
