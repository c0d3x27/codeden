import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalTtsStatus } from "@codeden/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type RunningServer, startServer } from "../src";
import { type FakeDownloads, makeTgz, sha256, startFakeDownloads } from "./support/fake-downloads";
import { removeTree } from "./support/remove-tree";

const TOKEN = "b".repeat(64);

describe("local Kokoro routes", () => {
  let fake: FakeDownloads;
  let server: RunningServer;
  let home: string;
  const tarball = makeTgz({ "package/addon.node": Buffer.from("addon") });
  const onnx = randomBytes(30_000);
  const lexicon = Buffer.from("hello h ə l ˈ O\n");
  const tokens = Buffer.from(["h 1", "ə 2", "l 3", "ˈ 4", "O 5", ". 6"].join("\n"));
  const pin = (path: string, body: Buffer, file = path.slice(1)) => ({
    file,
    url: `${fake.url}${path}`,
    sha256: sha256(body),
    bytes: body.length,
  });

  beforeAll(async () => {
    fake = await startFakeDownloads();
    for (const [path, body] of [
      ["/runtime.tgz", tarball],
      ["/model.onnx", onnx],
      ["/voices.bin", randomBytes(1_000)],
      ["/tokens.txt", tokens],
      ["/lexicon-us-en.txt", lexicon],
    ] as const) {
      fake.files.set(path, { body });
    }
    home = mkdtempSync(join(tmpdir(), "codeden-kokoro-routes-"));
    server = await startServer({
      port: 0,
      dataDir: join(home, "data"),
      token: TOKEN,
      runner: false,
      secrets: "memory",
      checkSetupOnStart: false,
      localTts: {
        platform: "test-x64",
        runtimePins: {
          "test-x64": {
            ...pin("/runtime.tgz", tarball),
            version: "1.0.0",
            addon: "addon.node",
            files: ["addon.node"],
          },
        },
        models: [
          {
            id: "kokoro-v1.0",
            label: "Kokoro v1.0",
            hint: "test",
            precision: "fp32",
            recommended: true,
            onnx: pin("/model.onnx", onnx),
          },
        ],
        sharedFiles: [
          pin("/voices.bin", fake.files.get("/voices.bin")?.body as Buffer),
          pin("/tokens.txt", tokens),
          pin("/lexicon-us-en.txt", lexicon),
        ],
        loadKokoro: async () => ({
          sampleRate: 24_000,
          generate: async () => new Float32Array(240).fill(0.25),
          release: async () => {},
        }),
      },
    });
  });

  afterAll(async () => {
    await server?.close();
    await fake?.close();
    await removeTree(home);
  });

  const call = (method: string, path: string, body?: unknown) =>
    fetch(`${server.url}/api${path}`, {
      method,
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  it("downloads Kokoro, streams speech frames and deletes it", async () => {
    const initial = LocalTtsStatus.parse(await (await call("GET", "/voice/tts-local")).json());
    expect(initial.models).toMatchObject([{ id: "kokoro-v1.0", state: "missing" }]);
    expect(initial.voices.find((v) => v.recommended)?.id).toBe("af_heart");
    expect((await call("POST", "/voice/tts-local/models/kokoro-v9/download")).status).toBe(400);

    const early = await call("POST", "/tts/local", { text: "Hello." });
    expect(early.status).toBe(409);
    expect(await early.json()).toMatchObject({ error: { code: "model_not_installed" } });

    expect((await call("POST", "/voice/tts-local/models/kokoro-v1.0/download")).status).toBe(200);
    let status = initial;
    for (let i = 0; i < 100 && status.models[0]?.state !== "installed"; i++) {
      await new Promise((r) => setTimeout(r, 50));
      status = LocalTtsStatus.parse(await (await call("GET", "/voice/tts-local")).json());
    }
    expect(status.models[0]?.state).toBe("installed");

    expect((await call("POST", "/tts/local", { text: "" })).status).toBe(400);
    expect((await call("POST", "/tts/local", { text: "Hello.", voice: "xx" })).status).toBe(400);
    const res = await call("POST", "/tts/local", { text: "Hello. Hello!", voice: "am_adam" });
    expect(res.status).toBe(200);
    expect(res.headers.get("x-codeden-sample-rate")).toBe("24000");
    expect(res.headers.get("cache-control")).toBe("no-store");
    const bytes = new Uint8Array(await res.arrayBuffer());
    // Two sentences: two frames of 240 samples each.
    expect(bytes.length).toBe(2 * (4 + 480));
    expect(new DataView(bytes.buffer).getUint32(0, true)).toBe(480);

    const removed = LocalTtsStatus.parse(
      await (await call("DELETE", "/voice/tts-local/models/kokoro-v1.0")).json(),
    );
    expect(removed.models[0]?.state).toBe("missing");
    expect(removed.diskBytes).toBe(0);
  });
});
