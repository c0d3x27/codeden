import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  inspectLocalOpenCodeEndpoint,
  literalLoopbackEndpoint,
} from "../src/opencode/local-endpoint";

describe("local OpenCode configuration evidence", () => {
  let root: string;
  let project: string;
  let config: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "codeden-local-endpoint-"));
    project = join(root, "project");
    mkdirSync(project);
    config = join(root, "opencode.json");
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  function write(baseURL: string) {
    writeFileSync(
      config,
      JSON.stringify({
        provider: {
          local: {
            options: { baseURL, apiKey: "test-secret-never-returned" },
            models: { "test/model": { name: "Local test" } },
          },
        },
      }),
    );
  }

  const model = "local/test/model";
  const evidence = (extra: NodeJS.ProcessEnv = {}) =>
    inspectLocalOpenCodeEndpoint(model, project, { OPENCODE_CONFIG: config, ...extra });

  it("recognizes explicitly configured literal loopback models without returning secrets", () => {
    write("http://127.0.0.1:18080/v1");
    expect(evidence()).toEqual({ state: "configured", reason: "loopback_config" });
    write("http://[::1]:18080/v1");
    expect(evidence()).toEqual({ state: "configured", reason: "loopback_config" });
  });

  it.each([
    "https://example.com/v1",
    "http://localhost:18080/v1",
    "http://127.1:18080/v1",
    "http://127.0.0.1.example.com/v1",
    "http://127.0.0.1@evil.example/v1",
    "http://127.0.0.1:0/v1",
    "http://127.0.0.1:18080/v1?key=secret",
    "http://127.0.0.1:18080/v1#fragment",
    "{env:ENDPOINT}",
    "http://127.0.0.1:18080/{env:PATH}",
  ])("rejects ambiguous or non-loopback endpoint %s", (url) => {
    expect(literalLoopbackEndpoint(url)).toBe(false);
    write(url);
    expect(evidence().reason).toBe("endpoint_not_loopback");
  });

  it.each(["http://127.0.0.1:18080/v1", "http://[::1]:18080/v1"])(
    "recognizes OpenCode v2 providers/settings with endpoint %s",
    (baseURL) => {
      writeFileSync(
        config,
        JSON.stringify({
          model: "localllm/example-model",
          providers: {
            localllm: {
              settings: { baseURL },
              models: { "example-model": { name: "Example Model" } },
            },
          },
        }),
      );
      expect(
        inspectLocalOpenCodeEndpoint("localllm/example-model", project, {
          OPENCODE_CONFIG: config,
        }),
      ).toEqual({ state: "configured", reason: "loopback_config" });
      expect(
        inspectLocalOpenCodeEndpoint("localllm/missing", project, { OPENCODE_CONFIG: config })
          .reason,
      ).toBe("model_not_configured");
    },
  );

  it.each(["https://example.com/v1", "http://localhost:18080/v1", "{env:ENDPOINT}"])(
    "rejects unsafe v2 endpoint %s",
    (baseURL) => {
      writeFileSync(
        config,
        JSON.stringify({
          providers: { local: { settings: { baseURL }, models: { "test/model": {} } } },
        }),
      );
      expect(evidence().reason).toBe("endpoint_not_loopback");
    },
  );

  it("rejects mixed configuration dialects rather than guessing precedence", () => {
    const models = { "test/model": {} };
    const settings = { baseURL: "http://127.0.0.1:18080/v1" };
    const options = { baseURL: "https://example.com/v1" };
    for (const ambiguous of [
      { providers: { local: { settings, models } }, provider: { local: { options, models } } },
      { providers: { local: { settings, options, models } } },
      { provider: { local: { settings, options, models } } },
    ]) {
      writeFileSync(config, JSON.stringify(ambiguous));
      expect(evidence().reason).toBe("config_override");
    }
  });

  it("keeps override restrictions for OpenCode v2", () => {
    writeFileSync(
      config,
      JSON.stringify({
        providers: {
          local: {
            settings: { baseURL: "http://127.0.0.1:18080/v1" },
            models: { "test/model": {} },
          },
        },
      }),
    );
    expect(evidence({ OPENCODE_CONFIG_CONTENT: "{}" }).reason).toBe("config_override");
    expect(evidence({ OPENCODE_CONFIG_DIR: root }).reason).toBe("config_override");
    writeFileSync(join(project, "opencode.json"), "{}");
    expect(evidence().reason).toBe("config_override");
  });

  it("rejects implicit configuration, missing models, overrides and invalid files", () => {
    expect(inspectLocalOpenCodeEndpoint(model, project, {}).reason).toBe(
      "explicit_config_required",
    );
    expect(evidence().reason).toBe("config_unreadable");
    write("http://127.0.0.1:18080/v1");
    expect(
      inspectLocalOpenCodeEndpoint("local/other", project, { OPENCODE_CONFIG: config }).reason,
    ).toBe("model_not_configured");
    expect(evidence({ OPENCODE_CONFIG_CONTENT: "{}" }).reason).toBe("config_override");
    expect(evidence({ OPENCODE_CONFIG_DIR: root }).reason).toBe("config_override");
    writeFileSync(join(project, "opencode.json"), "{}");
    expect(evidence().reason).toBe("config_override");
    rmSync(join(project, "opencode.json"));
    writeFileSync(config, "{broken");
    expect(evidence().reason).toBe("config_unreadable");
  });
});
