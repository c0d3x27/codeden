import type { KokoroModelId, LocalTtsVoice } from "@codeden/contracts";
import type { PinnedFile } from "../local/catalog";

/**
 * What local Kokoro downloads (§11.3), pinned by size and SHA-256 so a download is only used
 * when it is byte-for-byte the file CodeDen was tested with.
 *
 * - **Runtime:** sherpa-onnx (Apache-2.0) built as a Node-API addon with ONNX Runtime (MIT),
 *   CPU only, published to npm as `sherpa-onnx-win-x64` with build provenance. CodeDen fetches
 *   the package tarball over HTTPS and copies the four native files out of it itself (no npm,
 *   no compiler, no tar package), into `<home>/deps/tts/<version>-<platform>/`.
 * - **Model:** Kokoro 82M v1.0 (Apache-2.0, hexgrad/Kokoro-82M) as exported for sherpa-onnx
 *   by its maintainers, from their Hugging Face repositories at a fixed revision. The voice
 *   table, token list and English lexicons are shared by both precisions and kept once.
 *
 * sherpa-onnx 2.x reads text only through lexicons (it dropped espeak-ng), and Kokoro v1.0
 * ships lexicons for English and Chinese only, so CodeDen offers the English voices.
 */

/** The runtime archive and the files copied out of it (by name inside `package/`). */
export interface TtsRuntimePin extends PinnedFile {
  version: string;
  /** The Node-API addon, loaded with `process.dlopen`. */
  addon: string;
  /** Every file to copy next to it (the addon included); the DLLs it links against. */
  files: string[];
}

export const TTS_RUNTIME_VERSION = "2.0.4";

/** Prebuilt runtimes by `process.platform-process.arch` (only what CodeDen has tested). */
export const TTS_RUNTIME_PINS: Record<string, TtsRuntimePin> = {
  "win32-x64": {
    version: TTS_RUNTIME_VERSION,
    url: `https://registry.npmjs.org/sherpa-onnx-win-x64/-/sherpa-onnx-win-x64-${TTS_RUNTIME_VERSION}.tgz`,
    sha256: "c06fd841b2b3c62b2c4f31b47a5262c4924d30872c2f4b6ba415f8cc40e44cee",
    bytes: 9_321_134,
    addon: "sherpa-onnx.node",
    files: [
      "sherpa-onnx.node",
      "sherpa-onnx-c-api.dll",
      "onnxruntime.dll",
      "onnxruntime_providers_shared.dll",
    ],
  },
};

/** One file of a model, saved as `file` in the model folder. */
export interface TtsFilePin extends PinnedFile {
  file: string;
}

export interface TtsModelPin {
  id: KokoroModelId;
  label: string;
  hint: string;
  precision: "fp32" | "int8";
  recommended: boolean;
  /** The ONNX graph, only this model's. */
  onnx: TtsFilePin;
}

const FP32_REVISION = "f7b96bb6bef5c5da4d3aa4f4e0498fbbf62dc78b";
const INT8_REVISION = "57adb37fc0e8d4bd430cfc1b8f8c2294945b9af2";
const hf = (repo: string, revision: string, file: string) =>
  `https://huggingface.co/csukuangfj/${repo}/resolve/${revision}/${file}`;
const shared = (file: string, sha256: string, bytes: number): TtsFilePin => ({
  file,
  url: hf("kokoro-int8-multi-lang-v1_0", INT8_REVISION, file),
  sha256,
  bytes,
});

/** Files every Kokoro v1.0 model uses, downloaded once (identical in both repositories). */
export const SHARED_TTS_FILES: TtsFilePin[] = [
  shared(
    "voices.bin",
    "1c5a5b983d3d50d8586d437a51f3faa2da7919ce76a013c081e65671a3447c29",
    28_200_960,
  ),
  shared("tokens.txt", "6ebb6bb288f20f3ae8d004d3c2ca27697da27c037d75e81a60e2a6a663f95425", 687),
  shared(
    "lexicon-us-en.txt",
    "7daaab53a181be9885b853a8582bf1838186317e5dadacbcef9c426d6fa0da14",
    5_956_885,
  ),
  shared(
    "lexicon-gb-en.txt",
    "c4cbb37316f62210dff52718a7afcaae24f50c032cc75ab47ae67b831d1049e7",
    6_366_635,
  ),
  shared("LICENSE", "cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30", 11_358),
];

/**
 * The models offered in Settings. Measured on a 16-core desktop CPU (4 threads): full
 * precision synthesises about four times faster than real time; the int8 export only about
 * real time, because ONNX Runtime's int8 convolutions are slow there.
 */
export const TTS_MODEL_PINS: TtsModelPin[] = [
  {
    id: "kokoro-v1.0",
    label: "Kokoro v1.0",
    hint: "Full precision, fastest on desktop CPUs",
    precision: "fp32",
    recommended: true,
    onnx: {
      file: "model.onnx",
      url: hf("kokoro-multi-lang-v1_0", FP32_REVISION, "model.onnx"),
      sha256: "b40f62b166ac8164b0627ef48a0b358eda0985e272fb03ef5252e7206305da11",
      bytes: 325_560_556,
    },
  },
  {
    id: "kokoro-v1.0-int8",
    label: "Kokoro v1.0 int8",
    hint: "Smaller download, much slower synthesis",
    precision: "int8",
    recommended: false,
    onnx: {
      file: "model.int8.onnx",
      url: hf("kokoro-int8-multi-lang-v1_0", INT8_REVISION, "model.int8.onnx"),
      sha256: "75635ea3b85a32d00094dcdd61a258aba87c160f7c264c304a7b3ae9d734195e",
      bytes: 114_202_993,
    },
  },
];

/** Folder (under `<home>/models/tts`) holding Kokoro v1.0's files. */
export const KOKORO_DIR = "kokoro-v1.0";

type VoiceRow = [id: string, name: string, recommended?: boolean];

const group = (
  language: string,
  languageLabel: string,
  gender: LocalTtsVoice["gender"],
  rows: VoiceRow[],
): LocalTtsVoice[] =>
  rows.map(([id, name, recommended]) => ({
    id,
    name,
    language,
    languageLabel,
    gender,
    recommended: recommended === true,
  }));

/** Kokoro v1.0's English voices in its voice table order (speaker id = index). */
export const KOKORO_VOICES: LocalTtsVoice[] = [
  ...group("en-US", "English (US)", "female", [
    ["af_alloy", "Alloy"],
    ["af_aoede", "Aoede"],
    ["af_bella", "Bella"],
    ["af_heart", "Heart", true],
    ["af_jessica", "Jessica"],
    ["af_kore", "Kore"],
    ["af_nicole", "Nicole"],
    ["af_nova", "Nova"],
    ["af_river", "River"],
    ["af_sarah", "Sarah"],
    ["af_sky", "Sky"],
  ]),
  ...group("en-US", "English (US)", "male", [
    ["am_adam", "Adam"],
    ["am_echo", "Echo"],
    ["am_eric", "Eric"],
    ["am_fenrir", "Fenrir"],
    ["am_liam", "Liam"],
    ["am_michael", "Michael"],
    ["am_onyx", "Onyx"],
    ["am_puck", "Puck"],
    ["am_santa", "Santa"],
  ]),
  ...group("en-GB", "English (UK)", "female", [
    ["bf_alice", "Alice"],
    ["bf_emma", "Emma"],
    ["bf_isabella", "Isabella"],
    ["bf_lily", "Lily"],
  ]),
  ...group("en-GB", "English (UK)", "male", [
    ["bm_daniel", "Daniel"],
    ["bm_fable", "Fable"],
    ["bm_george", "George"],
    ["bm_lewis", "Lewis"],
  ]),
];

/** Speaker id of a voice in Kokoro v1.0's voice table, or -1. */
export const kokoroSpeakerId = (voice: string) => KOKORO_VOICES.findIndex((v) => v.id === voice);

/** The voice Kokoro reads with when the chosen one is unknown. */
export const DEFAULT_KOKORO_VOICE = "af_heart";

/** Threads per synthesis: measured as the best speed per CPU second (more barely helps). */
export const TTS_THREADS = 4;
