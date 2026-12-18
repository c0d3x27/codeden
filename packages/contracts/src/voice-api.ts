import { z } from "zod";
import { Id } from "./common";

/**
 * Voice engines on the server (§11.3). The browser's speech APIs stay the default; these
 * routes proxy ElevenLabs (text to speech, Scribe) and OpenAI (transcription) with API keys
 * from the OS keychain, so keys never reach the browser, and run local Whisper with a
 * runtime and model downloaded on demand.
 */

/** ElevenLabs MP3 output formats (`codec_sampleRate_bitrate`). */
export const TtsOutputFormat = z.enum([
  "mp3_22050_32",
  "mp3_44100_64",
  "mp3_44100_128",
  "mp3_44100_192",
]);
export type TtsOutputFormat = z.infer<typeof TtsOutputFormat>;

/**
 * `POST /api/tts`: streams `audio/mpeg`. `voiceId` defaults to
 * `settings.voice.readAloud.voice`, then a stock voice; `modelId` to a low-latency model.
 */
export const TtsRequest = z.object({
  text: z.string().min(1).max(5_000),
  voiceId: z.string().min(1).max(100).optional(),
  modelId: z.string().min(1).max(100).optional(),
  outputFormat: TtsOutputFormat.optional(),
});
export type TtsRequest = z.infer<typeof TtsRequest>;

/** One ElevenLabs voice for the voice picker. */
export const VoiceInfo = z.object({
  id: z.string(),
  name: z.string(),
  category: z.string().optional(),
  description: z.string().optional(),
  previewUrl: z.string().optional(),
  labels: z.record(z.string(), z.string()).optional(),
});
export type VoiceInfo = z.infer<typeof VoiceInfo>;

/** `GET /api/voice/voices`. */
export const VoiceListResponse = z.object({ voices: z.array(VoiceInfo) });
export type VoiceListResponse = z.infer<typeof VoiceListResponse>;

/** Engines that transcribe on the server: the cloud engines and local Whisper. */
export const SttEngine = z.enum(["elevenlabs", "openai", "local"]);
export type SttEngine = z.infer<typeof SttEngine>;

/**
 * `POST /api/stt?engine=&language=&sessionId=&projectId=`: the body is the recorded audio (raw
 * bytes with an `audio/*` content type, or multipart with a `file` field), up to 25 MB.
 * `engine` defaults to `settings.voice.dictation.engine` (when that is `browser`, ElevenLabs).
 * The `local` engine only takes WAV, 16-bit PCM, mono at `LOCAL_STT_SAMPLE_RATE`, at most
 * `LOCAL_STT_MAX_SECONDS` long (the UI converts the recording before uploading).
 *
 * Local Whisper is told what the user is likely to say, so project words come out spelled
 * right: the project's name, branch and packages, identifiers from the session's recent
 * messages (`sessionId`, or `projectId` before a session exists), and, in a multipart body,
 * a `context` field with the text already written before this clip (its last
 * `STT_CONTEXT_MAX_CHARS` characters are used).
 */
export const SttQuery = z.object({
  engine: SttEngine.optional(),
  /** ISO 639-1 hint, e.g. `en`. */
  language: z.string().min(2).max(10).optional(),
  /** The session being dictated into: its project, branch and recent messages. */
  sessionId: Id.optional(),
  /** The project, when there is no session yet (a new session's composer). */
  projectId: Id.optional(),
});
export type SttQuery = z.infer<typeof SttQuery>;

/** How much of the text written before a clip `POST /api/stt` reads from its `context` field. */
export const STT_CONTEXT_MAX_CHARS = 1_000;

export const SttResponse = z.object({
  text: z.string(),
  language: z.string().nullable(),
  engine: SttEngine,
  /** How long the server spent transcribing, in milliseconds (local engine). */
  elapsedMs: z.number().nonnegative().optional(),
});
export type SttResponse = z.infer<typeof SttResponse>;

// ---------------------------------------------------------------- local Whisper (§11.3)

/**
 * Dictation engines (`settings.voice.dictation.engine`): the browser's speech recognition,
 * a cloud engine through the server, or `local` Whisper running on the CodeDen server.
 */
export const DictationEngine = z.enum(["browser", "elevenlabs", "openai", "local"]);
export type DictationEngine = z.infer<typeof DictationEngine>;

/**
 * Local Whisper models CodeDen can download. `.en` models are English-only (more accurate
 * for English at the same size); the others detect or take a language.
 */
export const WhisperModelId = z.enum([
  "tiny",
  "tiny.en",
  "base",
  "base.en",
  "small",
  "small.en",
  "large-v3-turbo",
]);
export type WhisperModelId = z.infer<typeof WhisperModelId>;

/** Audio format the local engine accepts: WAV, 16-bit PCM, mono, at this sample rate. */
export const LOCAL_STT_SAMPLE_RATE = 16_000;
/** Longest clip the local engine transcribes in one request, in seconds. */
export const LOCAL_STT_MAX_SECONDS = 120;

/**
 * Where one download (the runtime or a model) stands. `missing`: not on disk;
 * `downloading`: in progress (bytes below); `installed`: verified and on disk;
 * `failed`: the last attempt failed (`error`), a retry resumes or restarts it.
 */
export const LocalSttDownloadState = z.enum(["missing", "downloading", "installed", "failed"]);
export type LocalSttDownloadState = z.infer<typeof LocalSttDownloadState>;

const downloadFields = {
  state: LocalSttDownloadState,
  /** Bytes received so far (while downloading). */
  receivedBytes: z.int().nonnegative(),
  /** Download size in bytes (pinned, so known before the download starts). */
  totalBytes: z.int().nonnegative(),
  /** Size on disk when installed. */
  sizeOnDisk: z.int().nonnegative().nullable(),
  /** Why the last attempt failed. */
  error: z.string().nullable(),
};

/**
 * The Whisper runtime: prebuilt native libraries for this platform, downloaded on demand. On
 * Windows and Linux that is two builds, one for the graphics card (Vulkan) and one for the
 * processor; the sizes count both. On macOS one build does both.
 */
export const LocalSttRuntime = z.object({
  /** Runtime version CodeDen pins. */
  version: z.string(),
  ...downloadFields,
});
export type LocalSttRuntime = z.infer<typeof LocalSttRuntime>;

/**
 * Where a model runs on this machine, from a check CodeDen runs once per model in a separate
 * process: on the graphics card when one works (Metal on Apple silicon, Vulkan elsewhere),
 * otherwise on the processor.
 */
export const LocalSttPerformance = z.object({
  processor: z.enum(["gpu", "cpu"]),
  /** The graphics card, e.g. `NVIDIA GeForce RTX 5090`, when it runs on one and it is named. */
  device: z.string().nullable(),
  /** Why it runs on the processor, e.g. `No graphics card found`. */
  reason: z.string().nullable(),
  /** How long a short test clip took, in milliseconds; null when the check didn't finish. */
  testMs: z.number().nonnegative().nullable(),
});
export type LocalSttPerformance = z.infer<typeof LocalSttPerformance>;

/** One downloadable model, with a speed and accuracy hint for the picker. */
export const LocalSttModel = z.object({
  id: WhisperModelId,
  /** e.g. `Base (English)`. */
  label: z.string(),
  /** Speed and accuracy hint, e.g. `Fast, good accuracy`. */
  hint: z.string(),
  englishOnly: z.boolean(),
  /**
   * The suggested model for this machine: the most accurate one fast enough here, from the
   * checks so far (before any, the large model when a graphics card is likely).
   */
  recommended: z.boolean(),
  ...downloadFields,
  /** True while CodeDen checks where the model runs (after its download, or before first use). */
  checking: z.boolean(),
  /** Where the model runs here, once checked. */
  performance: LocalSttPerformance.nullable(),
});
export type LocalSttModel = z.infer<typeof LocalSttModel>;

/** `GET /api/voice/local`: the local Whisper engine on this machine. */
export const LocalSttStatus = z.object({
  /** False on platforms without a prebuilt runtime (`unsupportedReason` says why). */
  supported: z.boolean(),
  /** `process.platform-process.arch` of the server, e.g. `win32-x64`. */
  platform: z.string(),
  unsupportedReason: z.string().nullable(),
  runtime: LocalSttRuntime,
  models: z.array(LocalSttModel),
  /** Folder holding the models. */
  location: z.string(),
});
export type LocalSttStatus = z.infer<typeof LocalSttStatus>;

/**
 * `POST /api/voice/local/models/:id/download` starts (or joins) the download of the runtime
 * and that model; `DELETE /api/voice/local/models/:id` cancels or deletes it. Both return
 * the new `LocalSttStatus`. The UI polls `GET /api/voice/local` while anything downloads.
 */
export const LocalSttModelParams = z.object({ id: WhisperModelId });
export type LocalSttModelParams = z.infer<typeof LocalSttModelParams>;

// ---------------------------------------------------------------- local Kokoro (§11.3)

/**
 * Local Kokoro models CodeDen can download for reading aloud: Kokoro 82M v1.0 at full
 * precision, or its int8-quantised export (a smaller download, slower on many desktop CPUs).
 */
export const KokoroModelId = z.enum(["kokoro-v1.0", "kokoro-v1.0-int8"]);
export type KokoroModelId = z.infer<typeof KokoroModelId>;

/** Sample rate of the audio local Kokoro streams (mono). */
export const LOCAL_TTS_SAMPLE_RATE = 24_000;
/** Longest text one `POST /api/tts/local` request synthesises. */
export const LOCAL_TTS_MAX_CHARS = 2_000;
/** Speech speed range Kokoro takes (1 is normal speed). */
export const LOCAL_TTS_MIN_SPEED = 0.5;
export const LOCAL_TTS_MAX_SPEED = 2;

/** One Kokoro voice, with what it speaks for the picker. */
export const LocalTtsVoice = z.object({
  /** Kokoro's voice name, e.g. `af_heart`. */
  id: z.string(),
  /** e.g. `Heart`. */
  name: z.string(),
  /** BCP 47 tag of the accent, e.g. `en-US`. */
  language: z.string(),
  /** e.g. `English (US)`. */
  languageLabel: z.string(),
  gender: z.enum(["female", "male"]),
  recommended: z.boolean(),
});
export type LocalTtsVoice = z.infer<typeof LocalTtsVoice>;

/** One downloadable Kokoro model; the download fields cover every file it needs. */
export const LocalTtsModel = z.object({
  id: KokoroModelId,
  label: z.string(),
  hint: z.string(),
  precision: z.enum(["fp32", "int8"]),
  recommended: z.boolean(),
  ...downloadFields,
});
export type LocalTtsModel = z.infer<typeof LocalTtsModel>;

/** `GET /api/voice/tts-local`: local Kokoro text to speech on this machine. */
export const LocalTtsStatus = z.object({
  supported: z.boolean(),
  platform: z.string(),
  unsupportedReason: z.string().nullable(),
  /** The speech runtime (sherpa-onnx with ONNX Runtime, CPU only). */
  runtime: LocalSttRuntime,
  models: z.array(LocalTtsModel),
  /** Voices the installed text frontend can speak (English only). */
  voices: z.array(LocalTtsVoice),
  /** Folder holding the models. */
  location: z.string(),
  /** Bytes the runtime and every downloaded Kokoro file take on disk, partial files included. */
  diskBytes: z.int().nonnegative(),
  /** The model loaded in memory right now (it unloads after a few idle minutes). */
  loaded: KokoroModelId.nullable(),
});
export type LocalTtsStatus = z.infer<typeof LocalTtsStatus>;

export const LocalTtsModelParams = z.object({ id: KokoroModelId });
export type LocalTtsModelParams = z.infer<typeof LocalTtsModelParams>;

/**
 * `POST /api/tts/local`: synthesise `text` with the Kokoro model chosen in Settings, on the
 * CPU of the CodeDen server, never a cloud engine. The response streams as each sentence is
 * ready: frames of a little-endian uint32 byte length followed by that many bytes of 16-bit
 * little-endian mono PCM at `LOCAL_TTS_SAMPLE_RATE`. `quickStart` makes the first frame
 * short, for the first chunk of a reading.
 */
export const LocalTtsRequest = z.object({
  text: z.string().min(1).max(LOCAL_TTS_MAX_CHARS),
  /** Defaults to `settings.voice.readAloud.local.voice`. */
  voice: z.string().min(1).max(40).optional(),
  speed: z.number().min(LOCAL_TTS_MIN_SPEED).max(LOCAL_TTS_MAX_SPEED).optional(),
  quickStart: z.boolean().optional(),
});
export type LocalTtsRequest = z.infer<typeof LocalTtsRequest>;
