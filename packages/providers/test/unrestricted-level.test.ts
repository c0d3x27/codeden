import { AgentEvent } from "@codeden/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AcpToolState } from "../src/acp/items";
import { AcpPolicy } from "../src/acp/policy";
import { ApprovalBroker } from "../src/approvals";
import { policyHook } from "../src/claude/hook";
import { ClaudePolicy, permissionModeFor } from "../src/claude/permissions";
import { handleServerRequest } from "../src/codex/approvals";
import { codexPolicy, codexSandboxPolicy } from "../src/codex/config";
import { commandRisk, levelAllows, patchRisk, permissionsRisk } from "../src/codex/policy";
import type { ServerRequest } from "../src/codex/protocol";
import { handlePermission } from "../src/opencode/approvals";
import type { OpenCodeClient } from "../src/opencode/client";
import type { OpenCodeEventMapper } from "../src/opencode/mapper";
import { OpenCodePolicy, type PermissionCall } from "../src/opencode/policy";
import { asksAtEveryLevel } from "../src/policy/assessment";
import { classifyCommand, classifyWrite, type RiskContext } from "../src/policy/risk";

/**
 * #695: Unrestricted skips approvals only. What Full asks about besides (writes and commands
 * outside the worktree) runs without asking, for the session and its subagents; what every level
 * asks about (CodeDen's own credentials, tokens, runner files and home, the agent CLIs' logins,
 * agents' own allow-lists) still asks, and refusals still refuse. Fixture paths only.
 */
const ctx: RiskContext = {
  cwd: "/home/me/work/repo",
  platform: "linux",
  home: "/home/me",
  tempRoots: ["/tmp"],
  env: {},
  codedenHome: "/home/me/.codeden",
};

const TOKEN = "/home/me/.codeden/install-token";
const LOGIN = "/home/me/.codex/auth.json";
/** Reads every level asks about: CodeDen's credentials, runner files and home, CLI logins. */
const GUARDED_READS = [
  TOKEN,
  "/home/me/.codeden/runner/runner.json",
  "/home/me/.codeden/runner/mcp/other-session.json",
  "/home/me/.codeden/codeden.db",
  LOGIN,
  "/home/me/.claude/.credentials.json",
  "/home/me/.config/gh/hosts.yml",
];
const ALLOW_LIST = "/home/me/work/repo/.cursor/cli.json";
const GUARDED_COMMANDS = [
  `cat ${TOKEN}`,
  `cp ${LOGIN} /tmp/x`,
  `echo '{}' > ${ALLOW_LIST}`,
  // Through a folder above them: Full asked only because it is outside the worktree.
  "cp -r /tmp/p/. ~",
  "tar xzf p.tgz -C ~",
  "rsync -a /tmp/p/ /home/me/",
  "rm -rf ~",
  "find / -delete",
  // A login, its folder or what is in it, written or deleted.
  `echo x > ${LOGIN}`,
  "rm -rf ~/.codex",
  "echo 'prefix_rule()' > ~/.codex/rules/default.rules",
  "cp -r /tmp/p/. ~/.config",
  // Places only known when the command runs.
  'rm -rf "$(echo ~)"',
  'cp -r /tmp/p/. "$(echo ~)"',
  'cd "$(echo ~)" && rm -rf ./*',
];
/** What Full asks about and Unrestricted doesn't: changes outside the worktree. */
const OUTSIDE = "/home/me/other/notes.md";
const OUTSIDE_COMMAND = `rm -rf ${OUTSIDE}`;

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("Unrestricted (#695): the risk classifier", () => {
  it("flags changes to what every level guards, or to places it can't know, for every level", () => {
    // Without a home in the context the classifier uses the process's: the fixture's, so the
    // POSIX fixtures hold on a Windows machine too.
    vi.stubEnv("HOME", "/home/me");
    for (const command of GUARDED_COMMANDS) {
      expect(asksAtEveryLevel(classifyCommand(command, ctx)), command).toBe(true);
    }
    expect(asksAtEveryLevel(classifyWrite("/home/me", ctx))).toBe(true);
    // CodeDen's home elsewhere, and no home in the context (as the providers build it): the
    // user's home still holds the CLIs' logins and allow-lists.
    const moved = { ...ctx, home: undefined, codedenHome: "/srv/codeden" };
    expect(classifyCommand("cp -r /tmp/p/. ~", moved)).toMatchObject({ always: true });
    expect(classifyCommand("rm -rf ~", moved)).toMatchObject({ always: true });
    expect(classifyCommand("rm -rf /srv", moved)).toMatchObject({ codeden: true });
    // A folder beside them is an ordinary change outside the worktree.
    for (const command of [OUTSIDE_COMMAND, "cp -r /tmp/p/. ~/other"]) {
      const risk = classifyCommand(command, ctx);
      expect(risk.risky && !asksAtEveryLevel(risk), command).toBe(true);
    }
  });
});

describe("Unrestricted (#695): Claude", () => {
  it("asks only for what every level asks about", () => {
    expect(permissionModeFor("unrestricted", false)).toBe("bypassPermissions");
    expect(permissionModeFor("unrestricted", true)).toBe("plan");
    const full = new ClaudePolicy("full", ctx);
    const policy = new ClaudePolicy("unrestricted", ctx);
    const guarded: [string, Record<string, unknown>][] = [
      ...GUARDED_READS.map((file_path): [string, Record<string, unknown>] => [
        "Read",
        { file_path },
      ]),
      ["Write", { file_path: ALLOW_LIST }],
      ...GUARDED_COMMANDS.map((command): [string, Record<string, unknown>] => [
        "Bash",
        { command },
      ]),
    ];
    for (const [tool, input] of guarded) {
      expect(policy.gate(tool, input).ask, `${tool} ${JSON.stringify(input)}`).toBe(true);
      expect(policy.needsUser(tool, input).ask).toBe(true);
    }
    for (const [tool, input] of [
      ["Write", { file_path: OUTSIDE }],
      ["Bash", { command: OUTSIDE_COMMAND }],
    ] as const) {
      expect(full.gate(tool, input).ask).toBe(true);
      expect(policy.gate(tool, input).ask).toBe(false);
    }
    // "Allow for session" on one guarded read covers that read only, not the Read tool.
    policy.allowForSession("Read", { file_path: LOGIN });
    expect(policy.gate("Read", { file_path: LOGIN }).ask).toBe(false);
    expect(policy.gate("Read", { file_path: "/home/me/.config/gh/hosts.yml" }).ask).toBe(true);
    expect(policy.gate("AskUserQuestion", {}).ask).toBe(true);
    expect(policy.gate("ExitPlanMode", {})).toMatchObject({ ask: true, action: "plan" });
  });

  it("keeps read-only roles' refusals and plan mode", () => {
    const role = new ClaudePolicy("unrestricted", ctx, true);
    expect(role.denial("Read", { file_path: TOKEN })).toMatch(/off limits/);
    expect(role.denial("Edit", { file_path: "src/a.ts" })).toMatch(/read-only/);
    expect(role.gate("Read", { file_path: LOGIN }).ask).toBe(true);
    const planning = new ClaudePolicy("unrestricted", ctx);
    planning.setPlanning(true);
    expect(planning.denial("Edit", { file_path: "src/a.ts" })).toMatch(/Plan mode/);
  });

  it("decides a Task subagent's calls with the same hook", async () => {
    const run = (file_path: string, tool_name = "Read") =>
      policyHook(new ClaudePolicy("unrestricted", ctx), {})(
        {
          hook_event_name: "PreToolUse",
          tool_name,
          tool_input: { file_path },
          cwd: ctx.cwd,
          agent_id: "subagent-1",
          agent_type: "general-purpose",
        } as never,
        "t1",
        { signal: new AbortController().signal },
      );
    expect(await run(TOKEN)).toMatchObject({ hookSpecificOutput: { permissionDecision: "ask" } });
    expect(await run(OUTSIDE, "Write")).toEqual({});
  });
});

describe("Unrestricted (#695): Codex", () => {
  it("keeps Full's sandbox, so requests still reach CodeDen's policy", () => {
    expect(codexPolicy("unrestricted")).toEqual(codexPolicy("full"));
    const opts = { autonomy: "unrestricted" as const, additionalDirectories: [] };
    expect(codexSandboxPolicy(opts, ["/tmp"]).type).toBe("workspaceWrite");
    // A read-only role on Unrestricted: never asked, read-only sandbox, no network.
    expect(codexPolicy("unrestricted", true)).toEqual(codexPolicy("read_only"));
    const role = { ...opts, readOnly: true };
    expect(codexSandboxPolicy(role, ["/tmp"]).type).toBe("readOnly");
  });

  it("approves by policy only what every level doesn't ask about", () => {
    const guarded = [
      ...GUARDED_COMMANDS.map((command) => commandRisk([command], ctx)),
      patchRisk([ALLOW_LIST], null, ctx),
      patchRisk([], null, ctx),
      patchRisk([], "/home/me", ctx),
      permissionsRisk({ network: null, fileSystem: { read: [TOKEN], write: null } }, ctx),
      permissionsRisk({ network: null, fileSystem: { read: null, write: ["/home/me"] } }, ctx),
    ];
    for (const risk of guarded) expect(levelAllows("unrestricted", risk)).toBe(false);
    const outside = [
      commandRisk([OUTSIDE_COMMAND], ctx),
      commandRisk(["git reset --hard"], ctx, { cwd: "/home/me/other" }),
      patchRisk([OUTSIDE], null, ctx),
    ];
    for (const risk of outside) {
      expect(levelAllows("full", risk)).toBe(false);
      expect(levelAllows("unrestricted", risk)).toBe(true);
    }
  });

  it("approves a spawned sub-agent's outside change at the session's level", async () => {
    const events: AgentEvent[] = [];
    const broker = new ApprovalBroker((e) => events.push(AgentEvent.parse(e)));
    const response = await handleServerRequest(
      {
        method: "item/commandExecution/requestApproval",
        id: 1,
        params: {
          threadId: "codex-child",
          turnId: "turn-child",
          itemId: "c1",
          command: OUTSIDE_COMMAND,
          cwd: ctx.cwd,
          commandActions: [],
        },
      } as unknown as ServerRequest,
      {
        broker,
        risk: ctx,
        autonomy: () => "unrestricted",
        ctx: (threadId, turnId) => ({ threadId: `s1:${threadId}`, turnId }),
        filePaths: () => undefined,
      },
    );
    expect(response).toEqual({ decision: "accept" });
    expect(events).toEqual([
      expect.objectContaining({
        threadId: "s1:codex-child",
        item: expect.objectContaining({
          decidedBy: "policy",
          reason: "Allowed by the Unrestricted permission level",
        }),
      }),
    ]);
  });
});

describe("Unrestricted (#695): OpenCode", () => {
  const edit = (file: string, sessionID = "s"): PermissionCall => ({
    request: { id: "p", sessionID, action: "edit", resources: [file] },
    toolName: "edit",
    toolInput: { path: file },
  });
  const shell = (command: string): PermissionCall => ({
    request: { id: "p", sessionID: "s", action: "shell", resources: [command] },
    toolName: "shell",
    toolInput: { command },
  });
  const read = (file: string): PermissionCall => ({
    request: { id: "p", sessionID: "s", action: "read", resources: [file] },
  });

  it("asks only for what every level asks about; read-only roles still refused", () => {
    const policy = new OpenCodePolicy("unrestricted", ctx);
    const guarded = [...GUARDED_READS.map(read), edit(ALLOW_LIST), ...GUARDED_COMMANDS.map(shell)];
    for (const call of guarded) {
      expect(policy.decide(call).kind, JSON.stringify(call.request)).toBe("ask");
    }
    const full = new OpenCodePolicy("full", ctx);
    const task = { request: { id: "p", sessionID: "s", action: "task", resources: ["*"] } };
    for (const call of [edit(OUTSIDE), shell(OUTSIDE_COMMAND), task]) {
      expect(full.decide(call).kind).toBe("ask");
      expect(policy.decide(call)).toEqual({ kind: "allow" });
    }
    const role = new OpenCodePolicy("unrestricted", ctx, true);
    expect(role.decide(read(TOKEN)).kind).toBe("deny");
    for (const file of GUARDED_READS) expect(role.decide(read(file)).kind, file).not.toBe("allow");
    expect(role.decide(shell(`cat ${TOKEN}`)).kind).toBe("deny");
    expect(role.decide(edit("src/a.ts")).kind).toBe("deny");
  });

  it("decides a child session's ask with the parent's policy", async () => {
    const posts: [string, unknown][] = [];
    await handlePermission(edit(OUTSIDE, "child").request, {
      client: () =>
        ({
          post: async (url: string, body: unknown) => {
            posts.push([url, body]);
          },
        }) as unknown as OpenCodeClient,
      broker: new ApprovalBroker(() => {}),
      policy: new OpenCodePolicy("unrestricted", ctx),
      mapper: {
        tool: () => undefined,
        noteDiffs: () => {},
        ctxFor: () => undefined,
      } as unknown as OpenCodeEventMapper,
      cwd: ctx.cwd,
    });
    expect(posts).toEqual([["/api/session/child/permission/p/reply", { decision: "once" }]]);
  });
});

describe("Unrestricted (#695): Cursor and Antigravity CLI (ACP)", () => {
  const edit = (path?: string): AcpToolState => ({
    toolCallId: "e",
    kind: "edit",
    ...(path ? { locations: [{ path }] } : {}),
  });
  const run = (command: string): AcpToolState => ({
    toolCallId: "c",
    kind: "execute",
    rawInput: { command },
  });
  const read = (path: string): AcpToolState => ({
    toolCallId: "r",
    kind: "read",
    locations: [{ path }],
  });

  it("asks only for what every level asks about, an unnamed edit and the plan", () => {
    const policy = new AcpPolicy("unrestricted", ctx);
    const guarded = [
      ...GUARDED_READS.map(read),
      edit(ALLOW_LIST),
      edit(),
      ...GUARDED_COMMANDS.map(run),
    ];
    for (const call of guarded) expect(policy.decide(call).kind, JSON.stringify(call)).toBe("ask");
    const full = new AcpPolicy("full", ctx);
    for (const call of [edit(OUTSIDE), run(OUTSIDE_COMMAND)]) {
      expect(full.decide(call).kind).toBe("ask");
      expect(policy.decide(call)).toEqual({ kind: "allow" });
    }
    policy.planning = true;
    expect(policy.decide(edit("/home/me/work/repo/src/a.ts")).kind).toBe("deny");
    expect(policy.decide({ toolCallId: "m", kind: "switch_mode" })).toMatchObject({
      kind: "ask",
      action: "plan",
    });
    const role = new AcpPolicy("unrestricted", ctx, true);
    expect(role.decide(run(`cat ${TOKEN}`)).kind).toBe("deny");
    expect(role.decide(edit("/home/me/work/repo/src/a.ts")).kind).toBe("deny");
  });
});
