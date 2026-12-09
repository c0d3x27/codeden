import { describe, expect, it } from "vitest";
import { checksOf, PROJECT_CONFIG_FORMAT, parseProjectConfig } from "../src";

const parse = (value: unknown) => parseProjectConfig(JSON.stringify(value));

describe("parseProjectConfig", () => {
  it("reads a valid file without problems", () => {
    const { config, problems } = parse({
      setup: ["pnpm install"],
      devServer: { command: "pnpm dev", port: 5173 },
      defaultProvider: "codex",
      checks: ["pnpm typecheck", { command: "pnpm test", timeoutSec: 900 }],
    });
    expect(problems).toEqual([]);
    expect(checksOf(config)).toEqual([
      { command: "pnpm typecheck" },
      { command: "pnpm test", timeoutSec: 900 },
    ]);
  });

  it("reports an unknown key with the key it most likely meant, and keeps the rest", () => {
    const { config, problems } = parse({ setup: ["pnpm install"], check: "pnpm test" });
    expect(problems).toEqual(["check: unknown key, ignored; did you mean `checks`?"]);
    expect(config?.setup).toEqual(["pnpm install"]);
    expect(parse({ colour: 1 }).problems).toEqual(["colour: unknown key, ignored"]);
  });

  it("reports a wrong type and gives no config", () => {
    const { config, problems } = parse({ checks: "x" });
    expect(config).toBeNull();
    expect(problems[0]).toMatch(/^checks: .*expected array/);
    expect(problems.at(-1)).toMatch(/whole file is ignored/);
    expect(parseProjectConfig("{ checks: [] }").problems[0]).toMatch(/^not valid JSON/);
  });

  it("describes every key of the format", () => {
    for (const key of ["setup", "devServer", "defaultProvider", "checks"]) {
      expect(PROJECT_CONFIG_FORMAT).toContain(`\`${key}\``);
    }
  });
});
