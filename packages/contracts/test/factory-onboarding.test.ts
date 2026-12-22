import { describe, expect, it } from "vitest";
import {
  ActivateOnboardingRequest,
  applyDefaultLimits,
  FactoryDefaults,
  FactoryLimits,
  FactoryOnboardingRecord,
  limitsFromDefaults,
  ProjectOnboarding,
  Settings,
  tuningFromDefaults,
} from "../src";

const roundTrip = <T>(schema: { parse: (v: unknown) => T }, value: T) =>
  expect(schema.parse(JSON.parse(JSON.stringify(value)))).toEqual(value);
const at = "2026-12-22T10:00:00.000Z";

describe("factory defaults", () => {
  it("change nothing until the user sets them, in settings saved before they existed too", () => {
    const old = Settings.parse({ factory: { killSwitch: true } });
    expect(old.factory.defaults).toEqual(FactoryDefaults.parse({}));
    expect(limitsFromDefaults(old.factory.defaults)).toEqual(FactoryLimits.parse({}));
  });

  it("become a project's limits and agents, leaving every other limit alone", () => {
    const agent = { provider: "opencode", model: "local/model" };
    const defaults = FactoryDefaults.parse({
      mode: "dark_factory",
      builder: agent,
      reviewer: agent,
      scout: agent,
      dailyBudgetUsd: 10,
      maxConcurrentAgents: 1,
      autoMerge: true,
      maxMergesPerDay: null,
    });
    roundTrip(FactoryDefaults, defaults);
    const limits = FactoryLimits.parse({
      protectedPaths: ["src/pay/**"],
      dailyBudget: { tokens: 5 },
    });
    expect(applyDefaultLimits(limits, defaults)).toEqual({
      ...limits,
      maxConcurrentSessions: 1,
      autoMerge: true,
      maxMergesPerDay: null,
      dailyBudget: { tokens: 5, usd: 10 },
    });
    expect(tuningFromDefaults(defaults)).toMatchObject({
      builderProvider: "opencode",
      reviewerModel: "local/model",
      scoutModel: "local/model",
    });
    expect(FactoryDefaults.safeParse({ dailyBudgetUsd: 0 }).success).toBe(false);
    expect(FactoryDefaults.safeParse({ maxConcurrentAgents: 0 }).success).toBe(false);
  });

  it("keep five merges a day unless the user chose another limit or none", () => {
    expect(FactoryDefaults.parse({}).maxMergesPerDay).toBe(5);
    expect(FactoryLimits.parse({}).maxMergesPerDay).toBe(5);
    expect(limitsFromDefaults(FactoryDefaults.parse({ maxMergesPerDay: 40 }))).toEqual({
      ...FactoryLimits.parse({}),
      maxMergesPerDay: 40,
    });
    // null survives JSON, where Infinity would not.
    const unlimited = FactoryLimits.parse({ maxMergesPerDay: null });
    expect(FactoryLimits.parse(JSON.parse(JSON.stringify(unlimited)))).toEqual(unlimited);
    expect(FactoryLimits.safeParse({ maxMergesPerDay: -1 }).success).toBe(false);
    expect(FactoryLimits.safeParse({ maxMergesPerDay: 1.5 }).success).toBe(false);
  });
});

describe("project onboarding", () => {
  it("round-trips the saved record and what the card shows", () => {
    const proposal = {
      mode: "dark_factory" as const,
      headSha: "a".repeat(40),
      fingerprint: "f",
      summary: "Ready",
      sessionId: "s1",
      requestedAt: at,
    };
    roundTrip(
      FactoryOnboardingRecord,
      FactoryOnboardingRecord.parse({
        targetMode: "dark_factory",
        defaultsAppliedAt: at,
        proposal,
      }),
    );
    const agent = { provider: "opencode", model: "local/model" };
    roundTrip(ProjectOnboarding, {
      projectId: "p1",
      targetMode: "dark_factory",
      started: true,
      defaultsApplied: true,
      repository: {
        branch: "main",
        headSha: null,
        empty: true,
        trackedFiles: 0,
        files: [],
        otherChanges: [],
        hasRemote: false,
      },
      vision: { path: ".codeden/VISION.md", state: "missing", contents: null },
      config: {
        path: ".codeden/project.json",
        state: "missing",
        setup: [],
        checks: [],
        problems: [],
      },
      toolchains: [],
      settings: {
        limits: FactoryLimits.parse({}),
        agents: { builder: agent, reviewer: agent, scout: agent },
      },
      requirements: [{ id: "vision", label: "Vision", ok: false, detail: "Missing" }],
      ready: false,
      fingerprint: "f",
      proposal,
    });
  });

  it("activates only on an explicit confirmation of what was shown", () => {
    roundTrip(ActivateOnboardingRequest, { fingerprint: "f", confirmed: true });
    expect(ActivateOnboardingRequest.safeParse({ fingerprint: "f" }).success).toBe(false);
    expect(
      ActivateOnboardingRequest.safeParse({ fingerprint: "f", confirmed: false }).success,
    ).toBe(false);
  });
});
