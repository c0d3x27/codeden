import { describe, expect, it } from "vitest";
import { CustomModel, defaultSettings, ModelRef, Settings, speechExcerpt } from "../src";

describe("Settings.providers.disabled", () => {
  it("defaults to none, round-trips provider ids and rejects malformed ones", () => {
    expect(defaultSettings().providers.disabled).toEqual([]);
    const parsed = Settings.parse({ providers: { disabled: ["cursor", "antigravity"] } });
    expect(parsed.providers.disabled).toEqual(["cursor", "antigravity"]);
    expect(Settings.parse(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed);
    expect(() => Settings.parse({ providers: { disabled: ["Not A Provider"] } })).toThrow();
  });
});

describe("Settings.models", () => {
  it("defaults to no favourites or hidden models, so older settings files still parse", () => {
    expect(defaultSettings().models).toEqual({ favorites: [], hidden: {}, custom: {} });
    const older = { providers: { agent: { provider: "codex", model: "default" } } };
    expect(Settings.parse(older).models).toEqual({ favorites: [], hidden: {}, custom: {} });
    // Saved with favourites only, before hidden models existed.
    const withFavorites = { models: { favorites: [{ provider: "claude", model: "opus" }] } };
    expect(Settings.parse(withFavorites).models.hidden).toEqual({});
    // Saved before custom models existed.
    const withHidden = { models: { favorites: [], hidden: { codex: ["gpt-5.5-terra"] } } };
    expect(Settings.parse(withHidden).models.custom).toEqual({});
  });

  it("round-trips custom model ids by provider, with optional labels", () => {
    const custom = {
      claude: [{ id: "claude-opus-6-preview", label: "Opus 6 preview" }, { id: "my-proxy-model" }],
      codex: [],
    };
    const parsed = Settings.parse({ models: { custom } });
    expect(parsed.models.custom).toEqual(custom);
    expect(Settings.parse(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed);
    // Ids and labels are trimmed.
    expect(CustomModel.parse({ id: "  x-1 ", label: " X " })).toEqual({ id: "x-1", label: "X" });
  });

  it("rejects empty, duplicate and malformed custom models", () => {
    expect(CustomModel.safeParse({ id: "   " }).success).toBe(false);
    expect(CustomModel.safeParse({ id: "x", label: "" }).success).toBe(false);
    expect(() =>
      Settings.parse({ models: { custom: { codex: [{ id: "a" }, { id: "a" }] } } }),
    ).toThrow(/unique/);
    expect(() =>
      Settings.parse({ models: { custom: { "Not A Provider": [{ id: "x" }] } } }),
    ).toThrow();
  });

  it("round-trips favourites as provider and model pairs, in order", () => {
    const favorites = [
      { provider: "codex", model: "gpt-6.1-sol" },
      { provider: "claude", model: "opus" },
    ];
    const parsed = Settings.parse({ models: { favorites } });
    expect(parsed.models.favorites).toEqual(favorites);
    expect(Settings.parse(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed);
  });

  it("round-trips hidden model ids by provider", () => {
    const hidden = { codex: ["gpt-5.5-terra", "gpt-5.6-luna-mini"], claude: [] };
    const parsed = Settings.parse({ models: { hidden } });
    expect(parsed.models.hidden).toEqual(hidden);
    expect(Settings.parse(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed);
  });

  it("rejects malformed entries", () => {
    expect(ModelRef.safeParse({ provider: "codex", model: "" }).success).toBe(false);
    expect(ModelRef.safeParse({ provider: "Not A Provider", model: "x" }).success).toBe(false);
    expect(() => Settings.parse({ models: { favorites: [{ model: "opus" }] } })).toThrow();
    expect(() => Settings.parse({ models: { hidden: { codex: [""] } } })).toThrow();
    expect(() => Settings.parse({ models: { hidden: { "Not A Provider": ["x"] } } })).toThrow();
  });
});

describe("Settings.voice.readAloud.content", () => {
  it("defaults to a TL;DR, so settings files from before it existed still load", () => {
    const old = Settings.parse({
      voice: { readAloud: { enabled: true, engine: "elevenlabs" } },
      utilityModel: { jobs: { readAloudSummary: false } },
    });
    expect(old.voice.readAloud.content).toBe("summary");
    expect(old.voice.readAloud.engine).toBe("elevenlabs");
    expect(old.utilityModel.jobs.readAloudSummary).toBe(false);
    expect(defaultSettings().voice.readAloud.content).toBe("summary");
    expect(old.voice.readAloud.announceSpeaker).toBe(true);
  });

  it("round-trips both modes and rejects others", () => {
    for (const content of ["summary", "full"] as const) {
      const parsed = Settings.parse({ voice: { readAloud: { content } } });
      expect(Settings.parse(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed);
      expect(parsed.voice.readAloud.content).toBe(content);
    }
    expect(() => Settings.parse({ voice: { readAloud: { content: "everything" } } })).toThrow();
    const quiet = Settings.parse({ voice: { readAloud: { announceSpeaker: false } } });
    expect(Settings.parse(JSON.parse(JSON.stringify(quiet))).voice.readAloud.announceSpeaker).toBe(
      false,
    );
  });
});

describe("Settings.voice.manualReadAloud", () => {
  it("defaults to on, 1x and skipping code, so settings files from before it still load", () => {
    // A settings file written before the option existed, with finished-turn read-aloud off.
    const old = Settings.parse({
      voice: { readAloud: { enabled: false, engine: "browser", voice: null } },
    });
    expect(old.voice.manualReadAloud).toEqual({ enabled: true, rate: 1, skipCode: true });
    expect(old.voice.readAloud.enabled).toBe(false);
    expect(defaultSettings().voice.manualReadAloud.enabled).toBe(true);
  });

  it("round-trips its values and keeps the rate within 0.75x to 2x", () => {
    const parsed = Settings.parse({
      voice: { manualReadAloud: { enabled: false, rate: 1.5, skipCode: false } },
    });
    expect(Settings.parse(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed);
    expect(parsed.voice.manualReadAloud).toEqual({ enabled: false, rate: 1.5, skipCode: false });
    expect(
      Settings.parse({ voice: { manualReadAloud: { rate: 0.75 } } }).voice.manualReadAloud.rate,
    ).toBe(0.75);
    expect(
      Settings.parse({ voice: { manualReadAloud: { rate: 2 } } }).voice.manualReadAloud.rate,
    ).toBe(2);
    expect(() => Settings.parse({ voice: { manualReadAloud: { rate: 0.5 } } })).toThrow();
    expect(() => Settings.parse({ voice: { manualReadAloud: { rate: 2.5 } } })).toThrow();
  });
});

describe("speechExcerpt", () => {
  it("keeps whole leading sentences that fit", () => {
    expect(speechExcerpt("One. Two is here! Three?", 20)).toBe("One. Two is here!");
    expect(speechExcerpt("One. Two. Three.", 100, 2)).toBe("One. Two.");
  });

  it("cuts a single over-long sentence at a word with an ellipsis", () => {
    const out = speechExcerpt(`${"word ".repeat(100)}end.`, 50);
    expect(out.length).toBeLessThanOrEqual(50);
    expect(out.endsWith("word...")).toBe(true);
  });
});

describe("Settings.sessions", () => {
  it("turns PR feedback on by default, so settings files from before it existed still load", () => {
    expect(defaultSettings().sessions).toEqual({ prFeedback: true, autoRetry: true });
    expect(Settings.parse({ worktrees: { cleanup: false } }).sessions.prFeedback).toBe(true);
    // Saved before automatic retries existed.
    expect(Settings.parse({ sessions: { prFeedback: false } }).sessions.autoRetry).toBe(true);
  });

  it("round-trips the switch", () => {
    const off = Settings.parse({ sessions: { prFeedback: false } });
    expect(Settings.parse(JSON.parse(JSON.stringify(off)))).toEqual(off);
    expect(off.sessions.prFeedback).toBe(false);
    expect(Settings.safeParse({ sessions: { prFeedback: "yes" } }).success).toBe(false);
  });
});

describe("Settings.utilityModel.allowFallback", () => {
  it("preserves fallback for existing settings and round-trips strict selection", () => {
    expect(defaultSettings().utilityModel.allowFallback).toBe(true);
    expect(
      Settings.parse({ utilityModel: { provider: "opencode" } }).utilityModel.allowFallback,
    ).toBe(true);
    const strict = Settings.parse({
      utilityModel: { provider: "opencode", model: "local/test-model", allowFallback: false },
    });
    expect(strict.utilityModel.allowFallback).toBe(false);
    expect(Settings.parse(JSON.parse(JSON.stringify(strict)))).toEqual(strict);
    expect(Settings.safeParse({ utilityModel: { allowFallback: "false" } }).success).toBe(false);
  });
});

describe("Settings.attachments", () => {
  it("defaults to 100 MB, takes up to 500 MB, and still parses settings saved before it", () => {
    expect(defaultSettings().attachments).toEqual({ maxFileMb: 100 });
    const raised = Settings.parse({ attachments: { maxFileMb: 500 } });
    expect(raised.attachments.maxFileMb).toBe(500);
    expect(Settings.parse(JSON.parse(JSON.stringify(raised)))).toEqual(raised);
    for (const maxFileMb of [0, 501, 1.5]) {
      expect(Settings.safeParse({ attachments: { maxFileMb } }).success).toBe(false);
    }
  });
});
