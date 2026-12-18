import { describe, expect, it } from "vitest";
import {
  ApprovedAutonomy,
  AutomationAction,
  AutomationFileFrontmatter,
  AutomationLevel,
  AutonomyLevel,
  CODEDEN_CREDENTIAL_FILES,
  CODEDEN_MCP_CONFIG_DIR,
  INVALID_COPY_SUFFIX,
  ProviderCapabilities,
  SessionOptions,
  Settings,
} from "../src";

describe("permission levels (§11.2)", () => {
  it("adds read_only below the existing levels, keeping the old ones valid", () => {
    expect(AutonomyLevel.options).toEqual([
      "read_only",
      "supervised",
      "auto",
      "full",
      "unrestricted",
    ]);
    for (const level of AutonomyLevel.options) {
      expect(AutonomyLevel.parse(JSON.parse(JSON.stringify(level)))).toBe(level);
    }
    expect(AutonomyLevel.safeParse("readonly").success).toBe(false);
  });

  it("adds unrestricted after full, never as the default, and stored levels still load", () => {
    expect(Settings.parse({}).autonomy.default).toBe("auto");
    for (const level of ["full", "unrestricted"] as const) {
      const stored = JSON.parse(JSON.stringify(Settings.parse({ autonomy: { default: level } })));
      expect(Settings.parse(stored).autonomy.default).toBe(level);
    }
    const opts = SessionOptions.parse({
      sessionId: "s1",
      role: "agent",
      cwd: "/repo",
      autonomy: "unrestricted",
    });
    expect(SessionOptions.parse(JSON.parse(JSON.stringify(opts)))).toEqual(opts);
  });

  it("refuses unrestricted in every automation definition, with a clear error (#695)", () => {
    const refused = [
      AutomationAction.safeParse({ type: "start_session", prompt: "x", autonomy: "unrestricted" }),
      AutomationAction.safeParse({ type: "triage", policy: { autonomy: "unrestricted" } }),
      AutomationFileFrontmatter.safeParse({
        name: "x",
        trigger: { type: "manual" },
        autonomy: "unrestricted",
      }),
      ApprovedAutonomy.safeParse("unrestricted"),
    ];
    for (const result of refused) {
      expect(JSON.stringify(result.error?.issues)).toMatch(/Automations can't run Unrestricted/);
    }
    const action = AutomationAction.parse({ type: "start_session", prompt: "x", autonomy: "full" });
    expect(AutomationAction.parse(JSON.parse(JSON.stringify(action)))).toEqual(action);
    expect(AutomationLevel.options).toEqual(["read_only", "supervised", "auto", "full"]);
  });

  it("round-trips session options at read_only", () => {
    const opts = SessionOptions.parse({
      sessionId: "s1",
      role: "agent",
      cwd: "/repo",
      autonomy: "read_only",
    });
    expect(SessionOptions.parse(JSON.parse(JSON.stringify(opts)))).toEqual(opts);
  });

  it("round-trips the session's own branch, and leaves it out by default", () => {
    const base = { sessionId: "s1", role: "agent", cwd: "/repo", autonomy: "auto" } as const;
    expect(SessionOptions.parse(base).ownBranch).toBeUndefined();
    const opts = SessionOptions.parse({ ...base, ownBranch: "codeden/fix-login-ab12" });
    expect(SessionOptions.parse(JSON.parse(JSON.stringify(opts)))).toEqual(opts);
    expect(opts.ownBranch).toBe("codeden/fix-login-ab12");
    expect(SessionOptions.safeParse({ ...base, ownBranch: "" }).success).toBe(false);
  });

  it("round-trips CodeDen's home for the credential-file rule, and leaves it out by default", () => {
    const base = { sessionId: "s1", role: "agent", cwd: "/repo", autonomy: "full" } as const;
    expect(SessionOptions.parse(base).codedenHome).toBeUndefined();
    const opts = SessionOptions.parse({ ...base, codedenHome: "/home/me/.codeden" });
    expect(SessionOptions.parse(JSON.parse(JSON.stringify(opts)))).toEqual(opts);
    expect(opts.codedenHome).toBe("/home/me/.codeden");
    expect(SessionOptions.safeParse({ ...base, codedenHome: "" }).success).toBe(false);
    expect(CODEDEN_CREDENTIAL_FILES).toEqual([
      "install-token",
      "runner/runner.json",
      "remote-access.json",
    ]);
    // Copies of a damaged file are named with it; the policy guards credential copies by it.
    expect(INVALID_COPY_SUFFIX).toBe(".invalid-");
    // Sessions' MCP configs (bearer tokens) sit in the runner's own folder, guarded as a whole.
    expect(CODEDEN_MCP_CONFIG_DIR).toBe("runner/mcp");
  });

  it("round-trips the session's own artifacts folder, and leaves it out by default", () => {
    const base = { sessionId: "s1", role: "agent", cwd: "/repo", autonomy: "auto" } as const;
    expect(SessionOptions.parse(base).artifactsDir).toBeUndefined();
    const opts = SessionOptions.parse({ ...base, artifactsDir: "/home/me/.codeden/artifacts/s1" });
    expect(SessionOptions.parse(JSON.parse(JSON.stringify(opts)))).toEqual(opts);
    expect(opts.artifactsDir).toBe("/home/me/.codeden/artifacts/s1");
    expect(SessionOptions.safeParse({ ...base, artifactsDir: "" }).success).toBe(false);
  });

  it("treats the readOnly capability as optional", () => {
    const caps = {
      resume: true,
      steer: false,
      interrupt: true,
      approvals: true,
      userQuestions: false,
      subagents: false,
      rollback: false,
      fork: false,
      images: false,
      planMode: false,
      reasoningEffort: false,
      mcp: true,
      skills: false,
    };
    expect(ProviderCapabilities.parse(caps).readOnly).toBeUndefined();
    const withFlag = ProviderCapabilities.parse({ ...caps, readOnly: true });
    expect(ProviderCapabilities.parse(JSON.parse(JSON.stringify(withFlag)))).toEqual(withFlag);
  });
});
