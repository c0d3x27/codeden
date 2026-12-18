import { describe, expect, it } from "vitest";
import {
  LocalSttModelParams,
  LocalSttStatus,
  LocalTtsModelParams,
  LocalTtsRequest,
  LocalTtsStatus,
  Settings,
  SttQuery,
  SttResponse,
  TtsRequest,
  VoiceListResponse,
} from "../src";

describe("voice contracts", () => {
  it("round-trips and validates the cloud voice shapes", () => {
    expect(TtsRequest.parse({ text: "Done.", outputFormat: "mp3_44100_64" })).toEqual({
      text: "Done.",
      outputFormat: "mp3_44100_64",
    });
    expect(TtsRequest.safeParse({ text: "" }).success).toBe(false);
    expect(TtsRequest.safeParse({ text: "x".repeat(5_001) }).success).toBe(false);
    const voices = { voices: [{ id: "v1", name: "Ada", labels: { accent: "british" } }] };
    expect(VoiceListResponse.parse(voices)).toEqual(voices);
    expect(SttQuery.parse({ engine: "openai", language: "en" })).toEqual({
      engine: "openai",
      language: "en",
    });
    expect(SttResponse.parse({ text: "hi", language: null, engine: "elevenlabs" }).engine).toBe(
      "elevenlabs",
    );
  });

  it("accepts the local engine for transcription with its timing", () => {
    expect(SttQuery.parse({ engine: "local" })).toEqual({ engine: "local" });
    const hinted = { engine: "local", sessionId: "s_1", projectId: "p_1" };
    expect(SttQuery.parse(hinted)).toEqual(hinted);
    expect(SttQuery.safeParse({ sessionId: "" }).success).toBe(false);
    expect(SttQuery.safeParse({ engine: "browser" }).success).toBe(false);
    const res = { text: "run the tests", language: "en", engine: "local", elapsedMs: 412.5 };
    expect(SttResponse.parse(res)).toEqual(res);
    expect(SttResponse.safeParse({ ...res, elapsedMs: -1 }).success).toBe(false);
  });

  it("round-trips the local Whisper status", () => {
    const download = { receivedBytes: 0, totalBytes: 1_205_460, sizeOnDisk: null, error: null };
    const status = {
      supported: true,
      platform: "win32-x64",
      unsupportedReason: null,
      runtime: { version: "1.1.3", state: "installed", ...download, sizeOnDisk: 2_756_608 },
      models: [
        {
          id: "base.en",
          label: "Base (English)",
          hint: "Fast, good accuracy",
          englishOnly: true,
          recommended: true,
          state: "downloading",
          ...download,
          receivedBytes: 1_000,
          totalBytes: 59_721_011,
          checking: false,
          performance: null,
        },
        {
          id: "large-v3-turbo",
          label: "Large v3 Turbo",
          hint: "Most accurate",
          englishOnly: false,
          recommended: false,
          state: "installed",
          ...download,
          checking: false,
          performance: {
            processor: "gpu",
            device: "NVIDIA GeForce RTX 5090",
            reason: null,
            testMs: 61,
          },
        },
        {
          id: "small",
          label: "Small",
          hint: "Slower, best accuracy",
          englishOnly: false,
          recommended: false,
          state: "failed",
          ...download,
          error: "Checksum mismatch",
          checking: true,
          performance: {
            processor: "cpu",
            device: null,
            reason: "No graphics card found",
            testMs: null,
          },
        },
      ],
      location: "/home/me/.codeden/models/whisper",
    };
    expect(LocalSttStatus.parse(status)).toEqual(status);
    expect(LocalSttStatus.safeParse({ ...status, models: [{ id: "large" }] }).success).toBe(false);
    expect(LocalSttModelParams.parse({ id: "tiny.en" })).toEqual({ id: "tiny.en" });
    expect(LocalSttModelParams.safeParse({ id: "large-v3" }).success).toBe(false);
  });

  it("defaults dictation to the browser with base.en for local Whisper", () => {
    const s = Settings.parse({});
    expect(s.voice.dictation.engine).toBe("browser");
    expect(s.voice.dictation.local).toEqual({ model: "base.en" });
    const local = Settings.parse({
      voice: { dictation: { engine: "local", local: { model: "small" } } },
    });
    expect(local.voice.dictation).toMatchObject({ engine: "local", local: { model: "small" } });
    expect(Settings.parse(JSON.parse(JSON.stringify(local)))).toEqual(local);
    expect(Settings.safeParse({ voice: { dictation: { engine: "whisper" } } }).success).toBe(false);
  });
});

describe("local Kokoro contracts", () => {
  it("round-trips the status and validates synthesis requests", () => {
    const download = { receivedBytes: 0, totalBytes: 9_321_134, sizeOnDisk: null, error: null };
    const status = {
      supported: true,
      platform: "win32-x64",
      unsupportedReason: null,
      runtime: { version: "2.0.4", state: "missing", ...download },
      models: [
        {
          id: "kokoro-v1.0",
          label: "Kokoro v1.0",
          hint: "Full precision",
          precision: "fp32",
          recommended: true,
          state: "installed",
          receivedBytes: 366_097_081,
          totalBytes: 366_097_081,
          sizeOnDisk: 366_097_081,
          error: null,
        },
      ],
      voices: [
        {
          id: "af_heart",
          name: "Heart",
          language: "en-US",
          languageLabel: "English (US)",
          gender: "female",
          recommended: true,
        },
      ],
      location: "C:/codeden/models/tts",
      diskBytes: 390_626_489,
      loaded: null,
    };
    expect(LocalTtsStatus.parse(status)).toEqual(status);
    expect(LocalTtsModelParams.safeParse({ id: "kokoro-v2" }).success).toBe(false);
    expect(LocalTtsRequest.parse({ text: "Done.", speed: 1.5, quickStart: true })).toEqual({
      text: "Done.",
      speed: 1.5,
      quickStart: true,
    });
    expect(LocalTtsRequest.safeParse({ text: "" }).success).toBe(false);
    expect(LocalTtsRequest.safeParse({ text: "x".repeat(2_001) }).success).toBe(false);
    expect(LocalTtsRequest.safeParse({ text: "x", speed: 3 }).success).toBe(false);
  });

  it("adds Kokoro to read-aloud settings without changing older settings", () => {
    const old = Settings.parse({ voice: { readAloud: { enabled: false, engine: "browser" } } });
    expect(old.voice.readAloud.engine).toBe("browser");
    expect(old.voice.readAloud.enabled).toBe(false);
    expect(old.voice.readAloud.local).toEqual({ model: "kokoro-v1.0", voice: "af_heart" });
    const local = Settings.parse({
      voice: { readAloud: { engine: "local", local: { voice: "bm_george" } } },
    });
    expect(local.voice.readAloud.local).toEqual({ model: "kokoro-v1.0", voice: "bm_george" });
    expect(Settings.safeParse({ voice: { readAloud: { engine: "kokoro" } } }).success).toBe(false);
  });
});
