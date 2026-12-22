import { describe, expect, it } from "vitest";
import { contextReading } from "@/lib/context-usage";

describe("contextReading", () => {
  it("shows nothing until both figures are reported", () => {
    expect(contextReading(null)).toBeNull();
    expect(contextReading({})).toBeNull();
    expect(contextReading({ contextTokens: 1000 })).toBeNull();
    expect(contextReading({ contextWindow: 200_000 })).toBeNull();
  });

  it("reads 0% as a real figure", () => {
    expect(contextReading({ contextTokens: 0, contextWindow: 200_000 })).toMatchObject({
      percent: 0,
      level: "ok",
    });
  });

  it("colours by level at 60% and 85%", () => {
    const at = (used: number) => contextReading({ contextTokens: used, contextWindow: 100 })?.level;
    expect(at(59)).toBe("ok");
    expect(at(60)).toBe("warning");
    expect(at(84)).toBe("warning");
    expect(at(85)).toBe("critical");
  });

  it("clamps over 100% and labels the figures", () => {
    expect(contextReading({ contextTokens: 250_000, contextWindow: 200_000 })).toMatchObject({
      percent: 100,
      level: "critical",
      label: "250K / 200K tokens",
    });
  });
});
