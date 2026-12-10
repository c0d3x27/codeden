import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ServiceError } from "../src/services/errors";
import { extractTgzEntries } from "../src/services/voice/local/tgz";
import {
  KOKORO_VOICES,
  kokoroSpeakerId,
  SHARED_TTS_FILES,
  TTS_MODEL_PINS,
  TTS_RUNTIME_PINS,
  type TtsFilePin,
  type TtsModelPin,
  type TtsRuntimePin,
} from "../src/services/voice/local-tts/catalog";
import { LocalTtsService } from "../src/services/voice/local-tts/local-tts-service";
import type { LoadKokoro } from "../src/services/voice/local-tts/runtime";
import { SettingsStore } from "../src/settings-store";
import { type FakeDownloads, makeTgz, sha256, startFakeDownloads } from "./support/fake-downloads";
import { removeTree } from "./support/remove-tree";

const RUNTIME_FILES = ["addon.node", "lib.dll"];
const TARBALL = makeTgz({
  "package/package.json": Buffer.from("{}"),
  "package/addon.node": Buffer.from("fake addon"),
  "package/lib.dll": Buffer.from("fake dll"),
});
const LEXICON = Buffer.from("hello h ə l ˈ O\nworld w ˈ ɜ ɹ l d\nthe ð ə\nbuild b ˈ ɪ l d\n");
const TOKENS = Buffer.from([..." ,.!?həlˈOwɜɹdðɪb"].map((c, i) => `${c} ${i}`).join("\n"));

/** A fake Kokoro that records calls and returns 0.1 s of samples per sentence. */
function fakeKokoro(calls: string[], opts: { delayMs?: number } = {}): LoadKokoro {
  return async (load) => {
    calls.push(`load:${load.modelPath.split(/[\\/]/).pop()}:${load.threads}`);
    return {
      sampleRate: 24_000,
      async generate(phonemes, { speakerId, speed }) {
        calls.push(`gen:${speakerId}:${speed}:${phonemes}`);
        if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));
        return new Float32Array(2_400).fill(0.5);
      },
      async release() {
        calls.push("release");
      },
    };
  };
}

describe("local Kokoro service", () => {
  let fake: FakeDownloads;
  let dir: string;
  let calls: string[];
  let onnx: Record<string, Buffer>;

  beforeAll(async () => {
    fake = await startFakeDownloads();
  });
  afterAll(() => fake.close());

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "codeden-kokoro-"));
    calls = [];
    fake.files.clear();
    fake.ranges.clear();
    fake.files.set("/runtime.tgz", { body: TARBALL });
    onnx = { fp32: randomBytes(40_000), int8: randomBytes(20_000) };
    for (const [k, body] of Object.entries(onnx)) fake.files.set(`/${k}.onnx`, { body });
    fake.files.set("/voices.bin", { body: randomBytes(8_000) });
    fake.files.set("/tokens.txt", { body: TOKENS });
    fake.files.set("/lexicon-us-en.txt", { body: LEXICON });
    fake.files.set("/lexicon-gb-en.txt", { body: LEXICON });
  });
  afterEach(() => removeTree(dir));

  const filePin = (file: string, path = `/${file}`): TtsFilePin => {
    const body = fake.files.get(path)?.body ?? Buffer.alloc(0);
    return { file, url: `${fake.url}${path}`, sha256: sha256(body), bytes: body.length };
  };
  const runtimePin = (over: Partial<TtsRuntimePin> = {}): TtsRuntimePin => ({
    version: "9.9.9",
    url: `${fake.url}/runtime.tgz`,
    sha256: sha256(TARBALL),
    bytes: TARBALL.length,
    addon: "addon.node",
    files: RUNTIME_FILES,
    ...over,
  });
  const models = (): TtsModelPin[] => [
    {
      id: "kokoro-v1.0",
      label: "Kokoro v1.0",
      hint: "fp32",
      precision: "fp32",
      recommended: true,
      onnx: filePin("model.onnx", "/fp32.onnx"),
    },
    {
      id: "kokoro-v1.0-int8",
      label: "Kokoro v1.0 int8",
      hint: "int8",
      precision: "int8",
      recommended: false,
      onnx: filePin("model.int8.onnx", "/int8.onnx"),
    },
  ];
  const service = (over: { runtime?: TtsRuntimePin; delayMs?: number; idleMs?: number } = {}) => {
    const settings = new SettingsStore(join(dir, "settings.json"));
    const svc = new LocalTtsService({
      runtimeDir: join(dir, "deps", "tts"),
      modelsDir: join(dir, "models", "tts"),
      settings,
      platform: "test-x64",
      runtimePins: { "test-x64": over.runtime ?? runtimePin() },
      models: models(),
      sharedFiles: ["voices.bin", "tokens.txt", "lexicon-us-en.txt", "lexicon-gb-en.txt"].map((f) =>
        filePin(f),
      ),
      loadKokoro: fakeKokoro(calls, { delayMs: over.delayMs }),
      idleUnloadMs: over.idleMs ?? 60_000,
    });
    return { svc, settings };
  };
  const collect = async (frames: AsyncGenerator<Uint8Array>) => {
    const out: Uint8Array[] = [];
    for await (const f of frames) out.push(f);
    return out;
  };

  it("pins the Windows runtime, both models and every shared file by SHA-256", () => {
    expect(Object.keys(TTS_RUNTIME_PINS)).toEqual(["win32-x64"]);
    const pins = [
      ...Object.values(TTS_RUNTIME_PINS),
      ...TTS_MODEL_PINS.map((m) => m.onnx),
      ...SHARED_TTS_FILES,
    ];
    for (const pin of pins) {
      expect(pin.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(pin.url).toMatch(/^https:\/\/(registry\.npmjs\.org|huggingface\.co)\//);
      expect(pin.bytes).toBeGreaterThan(0);
    }
    // Hugging Face downloads are pinned to a commit, never a moving branch.
    for (const pin of pins.filter((p) => p.url.includes("huggingface"))) {
      expect(pin.url).toMatch(/\/resolve\/[0-9a-f]{40}\//);
    }
  });

  it("lists the 28 English voices with Kokoro's speaker ids", () => {
    expect(KOKORO_VOICES).toHaveLength(28);
    expect(kokoroSpeakerId("af_heart")).toBe(3);
    expect(kokoroSpeakerId("bm_lewis")).toBe(27);
    expect(kokoroSpeakerId("if_sara")).toBe(-1);
    expect(new Set(KOKORO_VOICES.map((v) => v.language))).toEqual(new Set(["en-US", "en-GB"]));
  });

  it("installs the runtime and a model with progress, then reports their disk use", async () => {
    const { svc } = service();
    expect(svc.status().models[0]).toMatchObject({ state: "missing", sizeOnDisk: null });
    expect(svc.download("kokoro-v1.0").models[0]?.state).toBe("downloading");
    await svc.settled();
    const status = svc.status();
    const model = status.models[0];
    expect(status.runtime.state).toBe("installed");
    expect(model).toMatchObject({ state: "installed", error: null });
    expect(model?.sizeOnDisk).toBe(model?.totalBytes);
    expect(status.diskBytes).toBeGreaterThan(model?.totalBytes ?? 0);
    // Only the named runtime files, unpacked in place; no archive or staging folder left.
    const runtimeDir = join(dir, "deps", "tts", "9.9.9-test-x64");
    expect(readdirSync(runtimeDir).sort()).toEqual(RUNTIME_FILES);
    expect(readdirSync(join(dir, "deps", "tts")).filter((e) => e.endsWith(".tmp"))).toEqual([]);
    expect(existsSync(join(dir, "deps", "tts", ".downloads", "runtime.tgz"))).toBe(false);
  });

  it("refuses a download whose checksum doesn't match, and recovers on retry", async () => {
    const pins = models();
    fake.files.set("/fp32.onnx", { body: randomBytes(40_000) }); // not the pinned bytes
    const { svc } = service();
    (svc as unknown as { models: TtsModelPin[] }).models = pins;
    svc.download("kokoro-v1.0");
    await svc.settled();
    const failed = svc.status().models[0];
    expect(failed?.state).toBe("failed");
    expect(failed?.error).toMatch(/checksum/);
    expect(existsSync(join(dir, "models", "tts", "kokoro-v1.0", "model.onnx"))).toBe(false);
    fake.files.set("/fp32.onnx", { body: onnx.fp32 as Buffer });
    svc.download("kokoro-v1.0");
    await svc.settled();
    expect(svc.status().models[0]?.state).toBe("installed");
  });

  it("refuses a corrupt runtime archive", async () => {
    const broken = makeTgz({ "package/addon.node": Buffer.from("only the addon") });
    fake.files.set("/broken.tgz", { body: broken });
    const { svc } = service({
      runtime: runtimePin({
        url: `${fake.url}/broken.tgz`,
        sha256: sha256(broken),
        bytes: broken.length,
      }),
    });
    svc.download("kokoro-v1.0");
    await svc.settled();
    const status = svc.status();
    expect(status.runtime.state).toBe("failed");
    expect(status.runtime.error).toMatch(/lib\.dll is not in the archive/);
    expect(existsSync(join(dir, "deps", "tts", "9.9.9-test-x64"))).toBe(false);
  });

  it("resumes an interrupted download from its partial file", async () => {
    const body = onnx.fp32 as Buffer;
    fake.files.set("/fp32.onnx", { body, cutAfter: 10_000 });
    const { svc } = service();
    svc.download("kokoro-v1.0");
    await svc.settled();
    expect(svc.status().models[0]?.state).toBe("failed");
    expect(svc.status().models[0]?.receivedBytes).toBeGreaterThan(0);
    svc.download("kokoro-v1.0");
    await svc.settled();
    expect(svc.status().models[0]?.state).toBe("installed");
    expect(fake.ranges.get("/fp32.onnx")?.at(-1)).toMatch(/^bytes=\d+-$/);
  });

  it("cancels a running download and deletes its partial file", async () => {
    fake.files.set("/fp32.onnx", { body: onnx.fp32 as Buffer, slowMs: 30 });
    const { svc } = service();
    svc.download("kokoro-v1.0");
    await new Promise((r) => setTimeout(r, 200));
    const after = await svc.remove("kokoro-v1.0");
    expect(after.models[0]).toMatchObject({ state: "missing", receivedBytes: 0, error: null });
    expect(after.diskBytes).toBe(0);
  });

  it("keeps shared files for the other model and removes everything with the last one", async () => {
    const { svc } = service();
    svc.download("kokoro-v1.0");
    svc.download("kokoro-v1.0-int8");
    await svc.settled();
    expect(svc.status().models.map((m) => m.state)).toEqual(["installed", "installed"]);
    const one = await svc.remove("kokoro-v1.0");
    expect(one.models.map((m) => m.state)).toEqual(["missing", "installed"]);
    expect(one.runtime.state).toBe("installed");
    const none = await svc.remove("kokoro-v1.0-int8");
    expect(none.models.map((m) => m.state)).toEqual(["missing", "missing"]);
    expect(none.runtime.state).toBe("missing");
    expect(none.diskBytes).toBe(0);
  });

  it("refuses to speak before the model is downloaded, or with an unknown voice", async () => {
    const { svc } = service();
    expect(() => svc.synthesize({ text: "hello" })).toThrow(ServiceError);
    svc.download("kokoro-v1.0");
    await svc.settled();
    expect(() => svc.synthesize({ text: "hello", voice: "if_sara" })).toThrow(
      /Unknown Kokoro voice/,
    );
    expect(calls).toEqual([]);
  });

  it("streams one PCM frame per sentence with the chosen voice and speed", async () => {
    const { svc } = service();
    svc.download("kokoro-v1.0");
    await svc.settled();
    const frames = await collect(
      svc.synthesize({ text: "Hello world. The build!", voice: "bf_emma", speed: 1.25 }),
    );
    expect(frames).toHaveLength(2);
    const view = new DataView(frames[0]?.buffer as ArrayBuffer);
    expect(view.getUint32(0, true)).toBe(4_800);
    expect(frames[0]?.length).toBe(4 + 4_800);
    expect(view.getInt16(4, true)).toBe(Math.round(0.5 * 32767));
    expect(calls).toEqual([
      "load:model.onnx:4",
      "gen:21:1.25:həlˈO wˈɜɹld.",
      "gen:21:1.25:ðə bˈɪld!",
    ]);
  });

  it("stops synthesising when the reader goes away, and unloads when idle", async () => {
    const { svc } = service({ delayMs: 20, idleMs: 50 });
    svc.download("kokoro-v1.0");
    await svc.settled();
    const abort = new AbortController();
    const frames = svc.synthesize(
      { text: "Hello. World. Build. The.", voice: "af_heart" },
      abort.signal,
    );
    await frames.next();
    abort.abort();
    expect((await frames.next()).done).toBe(true);
    expect(calls.filter((c) => c.startsWith("gen:"))).toHaveLength(1);
    await new Promise((r) => setTimeout(r, 150));
    expect(calls.at(-1)).toBe("release");
    expect(svc.status().loaded).toBeNull();
  });

  it("frees the loaded model before deleting it", async () => {
    const { svc } = service();
    svc.download("kokoro-v1.0");
    await svc.settled();
    await collect(svc.synthesize({ text: "Hello." }));
    expect(svc.status().loaded).toBe("kokoro-v1.0");
    await svc.remove("kokoro-v1.0");
    expect(calls.at(-1)).toBe("release");
    expect(svc.status().loaded).toBeNull();
  });

  it("is unavailable on platforms without a tested runtime", () => {
    const svc = new LocalTtsService({
      runtimeDir: join(dir, "deps"),
      modelsDir: join(dir, "models"),
      settings: new SettingsStore(join(dir, "settings.json")),
      platform: "linux-riscv64",
    });
    expect(svc.status()).toMatchObject({ supported: false });
    expect(() => svc.download("kokoro-v1.0")).toThrow(/Windows x64 only/);
  });
});

describe("archive extraction", () => {
  it("returns only the named regular files and refuses oversized archives", () => {
    const tgz = makeTgz({
      "package/../../evil.dll": Buffer.from("nope"),
      "package/a.dll": Buffer.from("a"),
    });
    const out = extractTgzEntries(tgz, ["package/a.dll"]);
    expect([...out.keys()]).toEqual(["package/a.dll"]);
    expect(() => extractTgzEntries(tgz, ["package/b.dll"])).toThrow(/not in the archive/);
    expect(() => extractTgzEntries(tgz, ["package/a.dll"], 512)).toThrow();
  });
});
