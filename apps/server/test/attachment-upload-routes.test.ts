import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AttachmentUpload } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type RunningServer, startServer } from "../src";
import { MAX_JSON_BODY_BYTES } from "../src/routes/api";
import { removeTree } from "./support/remove-tree";

const TOKEN = "b".repeat(64);
let home: string;
let server: RunningServer;

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "codeden-upload-routes-"));
  server = await startServer({
    port: 0,
    dataDir: join(home, "data"),
    token: TOKEN,
    runner: false,
    secrets: "memory",
    checkSetupOnStart: false,
    userHome: home,
  });
});

afterEach(async () => {
  await server.close();
  await removeTree(home);
});

const auth = { authorization: `Bearer ${TOKEN}` };

const upload = (name: string, body: Uint8Array, mediaType?: string) => {
  const query = new URLSearchParams({ name, ...(mediaType ? { mediaType } : {}) });
  return fetch(`${server.url}/api/artifacts/uploads?${query}`, {
    method: "POST",
    headers: { ...auth, "content-type": "application/octet-stream" },
    body,
  });
};

const setLimit = (maxFileMb: number) =>
  fetch(`${server.url}/api/settings`, {
    method: "PATCH",
    headers: { ...auth, "content-type": "application/json" },
    body: JSON.stringify({ attachments: { maxFileMb } }),
  });

describe("POST /api/artifacts/uploads", () => {
  it("stages a file past 20 MB and follows the attachments.maxFileMb setting", async () => {
    const big = new Uint8Array(21 * 1024 * 1024);
    const res = await upload("capture.pcap", big, "application/vnd.tcpdump.pcap");
    expect(res.status).toBe(200);
    expect(AttachmentUpload.parse(await res.json())).toMatchObject({
      name: "capture.pcap",
      mediaType: "application/vnd.tcpdump.pcap",
      sizeBytes: big.length,
    });
    expect((await setLimit(20)).status).toBe(200);
    const refused = await upload("capture.pcap", big);
    expect(refused.status).toBe(413);
    expect(await refused.json()).toEqual({
      error: {
        code: "attachment_too_large",
        message: "capture.pcap is larger than the 20 MB attachment limit",
      },
    });
    expect((await setLimit(501)).status).toBe(400);
    // Only the accepted upload is staged.
    expect(
      readdirSync(join(home, "data", "uploads")).filter((f) => !f.endsWith(".json")),
    ).toHaveLength(1);
  });

  it("needs the install token", async () => {
    const res = await fetch(`${server.url}/api/artifacts/uploads?name=a.txt`, {
      method: "POST",
      body: new Uint8Array(1),
    });
    expect(res.status).toBe(401);
  });

  it("refuses JSON bodies past the API's limit before parsing them", async () => {
    const res = await fetch(`${server.url}/api/sessions`, {
      method: "POST",
      headers: { ...auth, "content-type": "application/json" },
      body: `{"pad":"${"x".repeat(MAX_JSON_BODY_BYTES)}"}`,
    });
    expect(res.status).toBe(413);
    expect(await res.json()).toMatchObject({ error: { code: "request_too_large" } });
  });
});
