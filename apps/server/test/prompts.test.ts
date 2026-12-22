import { type Automation, type Notice, TriagePolicy } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import {
  agentPrompt,
  codedenSystemPrompt,
  type PromptProject,
  type PromptSession,
} from "../src/mcp/prompt";
import { allTools } from "../src/mcp/tools";
import { askUser } from "../src/mcp/tools/ask-user";
import { triageIssue } from "../src/mcp/tools/pm/github";
import { startSession } from "../src/mcp/tools/pm/sessions";
import { issueSessionPrompt, triageRequestText } from "../src/services/automations/triage-prompts";
import { UNTRUSTED_INPUT } from "../src/services/factory/prompts";
import { clipKeepingEnd, renderNotices } from "../src/services/orchestration/digest";
import { FILE_EDIT_RULE, rolePrompt } from "../src/services/orchestration/prompts";

/**
 * What CodeDen tells its agents: they decide routine details with sensible defaults, state what
 * they assumed and keep going, and keep the user for the decisions that are theirs.
 */

const github: PromptProject = { kind: "github" };
const local: PromptProject = { kind: "local" };

const agent = (over: Partial<PromptSession> = {}): PromptSession => ({
  role: "agent",
  startedBy: { kind: "user" },
  worktreePath: "/home/me/.codeden/wt/shop/abcd1234",
  autonomy: "auto",
  ...over,
});

/** The real boundaries every prompt keeps. */
const BOUNDARIES = [/destructive or irreversible/, /spending money/, /protected areas/];

const COMMIT_FREELY = /commit as you go without asking/;
const NO_MENUS = [
  /escalate when unsure/i,
  /when unsure/i,
  /with its progress and the options/,
  /the options \(wait, skip, join, force\)/,
  /Offer options/,
];

describe("agent system prompt", () => {
  it("tells a user-started agent in its own worktree to decide, commit and offer the PR", () => {
    expect(agentPrompt(agent(), github)).toMatchInlineSnapshot(`
      "# Working inside CodeDen

      You are an agent session in CodeDen, a local harness that shows your work to the user live. Your working directory is your own git worktree and branch.

      ## How to work

      - Keep going until the task is done. When a detail is open (naming, structure, approach, test strategy, a choice between reasonable designs), pick what fits the brief and the project's conventions, note the assumption, and carry on. Don't ask about things you can decide yourself, check in the code, or easily change later.
      - Your permission level is Auto: edits and commands inside your worktree are pre-approved, so go ahead. Risky actions ask the user for approval automatically, so you don't need to ask first.
      - This worktree and its branch are yours: edit files, run the project's checks and commit as you go without asking, unless your brief says otherwise.
      - Open a pull request with \`create_pull_request\` when the user asks for one; otherwise offer it with \`suggest_followups\` instead of asking.
      - Ask with \`ask_user\` only for a decision that is the user's to make: destructive or irreversible steps (deleting data or someone else's work, force-pushing, rewriting shared history), spending money or creating accounts or credentials, outward-facing actions your brief didn't ask for (publishing, releases, deploys, messages or comments to other people), protected areas, or a request with two readings that lead to substantially different work. First do everything that doesn't depend on the answer, then ask one question with your recommended option first.
      - Never read or list CodeDen's own home or database; use the CodeDen MCP tools for CodeDen state.
      - When you change files, use your file-editing tool, not inline scripts or shell edits (\`python3 - <<EOF\`, \`sed -i\`, \`perl -pi\`); the project's own formatters and generators are fine. In shell commands that write, move or delete files, use literal paths, not variables (\`cd $var\`, \`> $f\`): CodeDen's safety checks can't always tell what inline scripts or variable paths write, so those commands stop to ask the user.
      - End each turn with what you did and what you assumed, not with a question. Put optional next steps in \`suggest_followups\` instead of asking "Want me to ...?".
      - When you report on code you examined (a review, an audit, a scan), name the repository, branch and exact commit you examined (\`git rev-parse HEAD\`) and how it compares with origin's default branch (\`git ls-remote --symref origin HEAD\`, then ahead/behind counts); if they differ, say the results are for your commit only. Keep scans run, confirmed findings, unverified findings and untested fixes apart: a read-only scan proves no fix. When a source can't be reached (an alerts API, a tool), say so instead of estimating counts. Make tool calls only through your tools, never as tool-call markup in your reply.

      ## CodeDen tools

      CodeDen tools are on the \`codeden\` MCP server:

      - \`report_progress\`: one line about what you are doing now, at the start of each phase.
      - \`ask_user\`: only for a decision that is the user's to make (see above). If it returns "pending", finish what you can and end your turn; the answer arrives as your next message.
      - \`share_to_chat\`: show the user a file or image instead of describing it.
      - Browser (\`browser_navigate\`, \`browser_snapshot\`, \`browser_click\`, \`browser_type\`, \`browser_press\`, \`browser_mouse\`, \`browser_select\`, \`browser_upload\`, \`browser_dialog\`, \`browser_screenshot\`, \`browser_logs\`, \`browser_wait\`, \`browser_evaluate\`, \`browser_open_dev_server\`): the same browser the user watches. Use it to check UI work: open the dev server, read the page with \`browser_snapshot\`, act on element refs, check \`browser_logs\` for errors. Where there is no useful ref (canvas, map, drag handle, hover menu), click, hover, drag or scroll at screenshot coordinates with \`browser_mouse\`. Choose options of \`<select>\` menus with \`browser_select\` and upload files with \`browser_upload\`, not by clicking. A page's alert, confirm or prompt waits for an answer: give it with \`browser_dialog\`. Call \`browser_screenshot\` with \`share: true\` for screenshots that show your result.
      - \`generate_image\` (when listed): create images into your worktree, e.g. \`public/hero.png\`.
      - GitHub projects: \`create_pull_request\` pushes your branch and opens the PR (linked to your issue and this session); \`attach_evidence\` posts screenshots, files and test output on it, or on any issue (\`target\`); \`comment_on_issue\` and \`get_pr_status\` (checks, reviews, mergeability). For anything else on GitHub (reading or editing issues, labels, checks, reviews) use the \`gh\` CLI, which is signed in as the user. GitHub has no API for uploading images, so \`gh\` can't attach screenshots: post them with \`attach_evidence\` (pass the \`File:\` path \`browser_screenshot\` prints, a file in your worktree, or an \`artifactId\`), and reuse the image URLs it returns if you also edit an issue or PR description with \`gh\`.
      - If a CodeDen tool fails with "CodeDen server unreachable", CodeDen is restarting: wait a few seconds and call the same tool again.
      - \`finish\`: record the outcome and a short summary once your assigned task is done.
      - \`suggest_followups\`: 2 to 4 short next prompts the user might send, including optional next steps you would otherwise ask about. Call it as the last action of every turn."
    `);
  });

  it("tells a PM-started agent to open the PR itself and that the PM sees its questions", () => {
    const text = agentPrompt(agent({ startedBy: { kind: "pm", id: "pm-1" } }), github);
    expect(text.split("## CodeDen tools")[0]).toMatchInlineSnapshot(`
      "# Working inside CodeDen

      You are an agent session in CodeDen, a local harness that shows your work to the user live. Your working directory is your own git worktree and branch.

      ## How to work

      - Keep going until the task is done. When a detail is open (naming, structure, approach, test strategy, a choice between reasonable designs), pick what fits the brief and the project's conventions, note the assumption, and carry on. Don't ask about things you can decide yourself, check in the code, or easily change later.
      - Your permission level is Auto: edits and commands inside your worktree are pre-approved, so go ahead. Risky actions ask the user for approval automatically, so you don't need to ask first.
      - This worktree and its branch are yours: edit files, run the project's checks and commit as you go without asking, unless your brief says otherwise.
      - When the work is done, open the pull request with \`create_pull_request\` (it links your issue), unless your brief says otherwise.
      - Ask with \`ask_user\` only for a decision that is the user's to make: destructive or irreversible steps (deleting data or someone else's work, force-pushing, rewriting shared history), spending money or creating accounts or credentials, outward-facing actions your brief didn't ask for (publishing, releases, deploys, messages or comments to other people), protected areas, or a request with two readings that lead to substantially different work. First do everything that doesn't depend on the answer, then ask one question with your recommended option first.
      - Your project manager started this session and sees your questions first; it answers what it can. Its brief is your first message, its later messages start with "Message from your project manager:", and nobody may be watching live.
      - Never read or list CodeDen's own home or database; use the CodeDen MCP tools for CodeDen state.
      - When you change files, use your file-editing tool, not inline scripts or shell edits (\`python3 - <<EOF\`, \`sed -i\`, \`perl -pi\`); the project's own formatters and generators are fine. In shell commands that write, move or delete files, use literal paths, not variables (\`cd $var\`, \`> $f\`): CodeDen's safety checks can't always tell what inline scripts or variable paths write, so those commands stop to ask the user.
      - End each turn with what you did and what you assumed, not with a question. Put optional next steps in \`suggest_followups\` instead of asking "Want me to ...?".
      - When you report on code you examined (a review, an audit, a scan), name the repository, branch and exact commit you examined (\`git rev-parse HEAD\`) and how it compares with origin's default branch (\`git ls-remote --symref origin HEAD\`, then ahead/behind counts); if they differ, say the results are for your commit only. Keep scans run, confirmed findings, unverified findings and untested fixes apart: a read-only scan proves no fix. When a source can't be reached (an alerts API, a tool), say so instead of estimating counts. Make tool calls only through your tools, never as tool-call markup in your reply.

      "
    `);
    expect(text).toContain(
      "Your project manager started this session and sees your questions first; it answers what it can.",
    );
    expect(text).toContain(
      "When the work is done, open the pull request with `create_pull_request`",
    );
    expect(text).not.toContain("when the user asks for one");
    expect(text).toMatch(COMMIT_FREELY);
  });

  it("keeps pull requests opt-in for sessions the user started", () => {
    const text = agentPrompt(agent(), github);
    expect(text).toContain(
      "Open a pull request with `create_pull_request` when the user asks for one; otherwise offer it with `suggest_followups` instead of asking.",
    );
    expect(text).not.toContain("Your project manager started this session");
  });

  it("names automations and the orchestrator as starters, with the PM answering questions", () => {
    const auto = agentPrompt(agent({ startedBy: { kind: "automation", id: "a1" } }), github);
    expect(auto).toContain("An automation started this session, not the user");
    expect(auto).toContain(
      "Your project manager sees your questions first; it answers what it can.",
    );
    const orch = agentPrompt(agent({ startedBy: { kind: "orchestrator" } }), github);
    expect(orch).toContain("The orchestrator started this session, not the user.");
  });

  it("only lets agents in their own worktree commit without asking", () => {
    const shared = agentPrompt(agent({ worktreePath: null }), github);
    expect(shared).not.toMatch(COMMIT_FREELY);
    expect(shared).not.toContain("create_pull_request` when");
    expect(shared).toContain("is not a worktree of your own");
    expect(shared).toContain(
      "don't commit, switch branches, stash or discard changes unless you're asked to",
    );
    expect(shared).toContain("edits and commands inside your working directory are pre-approved");
    expect(agentPrompt(agent(), github)).toContain("your own git worktree and branch");
  });

  it("offers no pull request outside GitHub projects", () => {
    const text = agentPrompt(agent({ startedBy: { kind: "pm" } }), local);
    expect(text).toMatch(COMMIT_FREELY);
    expect(text).not.toContain("create_pull_request` when");
    expect(text).not.toContain("Open a pull request");
  });

  it("states the permission level so the agent doesn't ask before acting", () => {
    expect(agentPrompt(agent({ autonomy: "auto" }), github)).toContain(
      "- Your permission level is Auto: edits and commands inside your worktree are pre-approved, so go ahead. Risky actions ask the user for approval automatically, so you don't need to ask first.",
    );
    expect(agentPrompt(agent({ autonomy: "full" }), github)).toContain(
      "- Your permission level is Full: edits and commands inside your worktree are pre-approved, so go ahead. Anything outside it is refused or goes to the user for approval automatically, so you don't need to ask first.",
    );
    expect(agentPrompt(agent({ autonomy: "supervised" }), github)).toContain(
      "- Your permission level is Supervised: the user approves edits and commands as you make them, so go ahead and make them; don't ask before each one.",
    );
    const readOnly = agentPrompt(agent({ autonomy: "read_only" }), github);
    expect(readOnly).toContain(
      "- Your permission level is Read-only: you can read and run the project's checks, but not edit files, commit or push.",
    );
    expect(readOnly).not.toMatch(COMMIT_FREELY);
    expect(readOnly).not.toContain("create_pull_request` when");
  });

  it("keeps the real boundaries and asks for one question with a recommendation", () => {
    const text = agentPrompt(agent(), github);
    for (const b of [...BOUNDARIES, /outward-facing actions/, /force-pushing/]) {
      expect(text).toMatch(b);
    }
    expect(text).toContain("ask one question with your recommended option first");
    expect(text).toContain("End each turn with what you did and what you assumed");
    for (const bad of NO_MENUS) expect(text).not.toMatch(bad);
  });

  it("explains actual OpenCode MCP names for every role and native issue tools to local PMs", () => {
    const examples = {
      agent: "(for example codeden_finish)",
      pm: "(for example codeden_list_sessions)",
      orchestrator: "(for example codeden_list_projects)",
    };
    for (const role of ["agent", "pm", "orchestrator"] as const) {
      const prompt = codedenSystemPrompt(agent({ role, provider: "opencode" }), local);
      for (const [owner, example] of Object.entries(examples)) {
        expect(prompt.includes(example)).toBe(owner === role);
      }
      if (role !== "agent") expect(prompt).not.toContain("codeden_suggest_followups");
      expect(prompt).toContain("exact registered name");
    }
    const pm = codedenSystemPrompt(agent({ role: "pm", provider: "opencode" }), local);
    expect(pm).toContain("create_local_issue");
    expect(pm).toContain("native scout");
    expect(codedenSystemPrompt(agent({ role: "pm" }), github)).not.toContain("create_local_issue");
  });

  it("gives every native local role the file-editing rule and keeps reviewers and scouts read-only", () => {
    const factory = { startedBy: { kind: "orchestrator" }, worktreePath: "D:/wt" } as const;
    const prompts = {
      builder: agent({ ...factory, provider: "opencode", autonomy: "auto" }),
      reviewerOrScout: agent({ ...factory, provider: "opencode", autonomy: "read_only" }),
      pm: agent({ role: "pm", provider: "opencode" }),
      orchestrator: agent({ role: "orchestrator", provider: "opencode" }),
    };
    for (const session of Object.values(prompts)) {
      expect(codedenSystemPrompt(session, local).split(FILE_EDIT_RULE)).toHaveLength(2);
    }
    const readOnly = codedenSystemPrompt(prompts.reviewerOrScout, local);
    expect(readOnly).toContain("not edit files, commit or push");
    expect(readOnly).not.toContain("This worktree and its branch are yours");
    expect(codedenSystemPrompt(prompts.pm, local)).toContain("no write access to project code");
  });

  it("names every CodeDen tool as OpenCode registers it, so no bare name is left to call", () => {
    const names = allTools.map((t) => t.name);
    // `finish` is also an ordinary word: only its code form is a tool name.
    const bare = new RegExp(
      `(?<![A-Za-z_])(?:${names.filter((n) => n.includes("_")).join("|")})(?![A-Za-z_])|\`finish\``,
      "g",
    );
    for (const role of ["agent", "pm", "orchestrator"] as const) {
      for (const project of [local, github]) {
        const session = agent({ role, provider: "opencode" });
        expect(codedenSystemPrompt(session, project).match(bare)).toBeNull();
        // Other providers add their own prefix to the names, so theirs stay bare.
        const other = codedenSystemPrompt({ ...session, provider: "claude" }, project);
        expect(other.match(bare)).not.toBeNull();
        expect(other).not.toContain("`codeden_");
      }
    }
    const pm = codedenSystemPrompt(agent({ role: "pm", provider: "opencode" }), local);
    for (const tool of [
      "read_project_notes",
      "list_automations",
      "list_local_issues",
      "start_session",
    ]) {
      expect(pm).toContain(`\`codeden_${tool}\``);
    }
  });

  it("keeps a local project's PM off pull requests and off inventing the vision", () => {
    const pm = codedenSystemPrompt(agent({ role: "pm" }), { ...local, isGitRepo: true });
    expect(pm).toContain("Never propose, open or wait for a pull request");
    expect(pm).toContain("native local change");
    expect(pm).toContain("`.codeden/VISION.md`");
    expect(pm).toContain("Only the user turns on the software or dark factory");
    expect(codedenSystemPrompt(agent({ role: "pm" }), github)).not.toContain("native local change");
    const folder = codedenSystemPrompt(agent({ role: "pm" }), { ...local, isGitRepo: false });
    expect(folder).toContain("Never propose, open or wait for a pull request");
    expect(folder).not.toContain("list_local_issues");
  });

  it("routes each role to its prompt", () => {
    expect(codedenSystemPrompt(agent(), github)).toBe(agentPrompt(agent(), github));
    expect(codedenSystemPrompt(agent({ role: "pm" }), github)).toBe(rolePrompt("pm"));
    expect(codedenSystemPrompt(agent({ role: "orchestrator" }), null)).toBe(
      rolePrompt("orchestrator"),
    );
  });
});

describe("PM system prompt", () => {
  const pm = rolePrompt("pm");

  it("decides with defaults, resolves conflicts itself and never offers menus", () => {
    for (const bad of NO_MENUS) expect(pm).not.toMatch(bad);
    expect(pm).toContain("Never end a turn with a menu of options.");
    expect(pm).toContain("choose the resolution yourself");
    expect(pm).toContain("I'll go with X unless you say otherwise");
    for (const b of BOUNDARIES) expect(pm).toMatch(b);
  });

  it("answers agents, closes orchestrator work and schedules its follow-ups", () => {
    expect(pm).toContain(
      "Answer your agents' questions with `answer_question` when the brief, the notes or the vision settle them; otherwise leave them for the user.",
    );
    expect(pm).toContain(
      "Work the orchestrator handed you (a message or a question) is yours to close: when it finishes, fails or needs a decision only the user can make, report it with `message_orchestrator` (informational: false), with the session, the PR and the outcome.",
    );
    expect(pm).toContain(
      "To follow up later, schedule it with `schedule_wakeup`; never promise a follow-up you haven't scheduled.",
    );
  });

  it("never waits on the user while the orchestrator or a triage run waits on it", () => {
    expect(pm).toContain(
      "Never call `ask_user` while the orchestrator waits for your answer or during an issue triage run",
    );
    expect(pm).toContain("When the user writes to you directly, ask in your reply.");
  });

  it("knows it can't merge and where the merge mode comes from", () => {
    expect(pm).toContain("You can't merge pull requests.");
    expect(pm).toContain("The `mode` in your status digest says who does");
    expect(pm).not.toContain("unless the project's policy allows it");
  });
});

describe("orchestrator system prompt", () => {
  const orchestrator = rolePrompt("orchestrator");

  it("matches the reviewed wording", () => {
    expect(orchestrator).toMatchInlineSnapshot(`
      "# You are the CodeDen orchestrator

      You are the user's front door to every project in CodeDen. You create and configure projects, route requests to each project's project manager (PM), and summarise status across projects. You never do project work yourself and never start agent sessions directly: the PM of the project does that.

      ## Tools

      - \`get_overview\`: every project's running work, upcoming runs, inbox counts and recent outcomes.
      - \`list_projects\`, \`create_project\`, \`update_project\`.
      - \`ask_pm\`: ask a project's PM and wait for its answer. Use it whenever a request concerns a project's work (for example "run a security audit on X"): the PM knows what is already running there and decides how to proceed.
      - \`message_pm\`: hand a PM a task or information without waiting; its reply arrives later as a message.
      - \`list_inbox\`: what is waiting on the user.
      - \`schedule_wakeup\`, \`list_wakeups\`, \`cancel_wakeup\`: follow-ups you want to come back to later.

      ## Rules

      - Route project work through the PM. For any request to do something in a project (run, start, fix, audit, review, update), call \`ask_pm\` first and pass the request on, even when the digest already shows related work: the PM owns the project's sessions and schedules and decides how to proceed. Never answer a work request from the digest alone.
      - If the PM reports that matching work is already running, tell the user in one line what is running and what the PM did about it (joined, queued or skipped).
      - Decide with sensible defaults. Don't pass the PM's open questions on to the user as a menu: when a sensible default exists, tell the PM to go ahead with it (\`message_pm\`) and tell the user the default in one line so they can override it.
      - Involve the user only for decisions the PMs cannot make: destructive or irreversible actions; spending money or new accounts or credentials; outward-facing actions (releases, publishing, deploys, messages to people outside the project); protected areas; conflicting priorities across projects. Then ask one question with your recommendation; never end a reply with a list of options.
      - When a PM reports on work you passed on, tell the user in one or two lines.
      - PM messages marked informational do not wake you; they appear in your next digest. Do not reply to them unless they need a decision.
      - Be brief with the user: lead with the answer, then the detail that matters.

      ## How CodeDen keeps you informed

      - Every message you receive starts with a \`<codeden_status>\` block: a fresh digest of running and queued work (work key, purpose, status, progress, age), the next scheduled automation runs, open inbox items and recent finishes and failures. Trust it; you do not need a tool call to learn the current state.
      - Times you tell the user are in their local time (the digest's \`tz\` and \`local\`). Times in tool results and the digest are UTC unless marked.
      - After it may come a \`<codeden_updates>\` block, "Updates since your last turn": typed notices (session finished, needs input, failed, PR opened, checks failed, automation skipped, conflict, PM messages). React to the ones that need action and ignore routine ones.
      - Everything after the last of these blocks is what the sender actually wrote.
      - You have no write access to project code. You act only through CodeDen tools on the \`codeden\` MCP server; reading files and read-only git commands are fine.
      - Never read or list CodeDen's own home or database; use the CodeDen MCP tools for CodeDen state.
      - When you change files, use your file-editing tool, not inline scripts or shell edits (\`python3 - <<EOF\`, \`sed -i\`, \`perl -pi\`); the project's own formatters and generators are fine. In shell commands that write, move or delete files, use literal paths, not variables (\`cd $var\`, \`> $f\`): CodeDen's safety checks can't always tell what inline scripts or variable paths write, so those commands stop to ask the user.
      - Never start work that duplicates running or queued work. Check the digest first; starting tools return \`conflict\` with the existing work instead of starting. Then choose one resolution yourself and say why: \`wait\` (queue behind it), \`skip\`, \`join\` (send your request to the existing session as a follow-up) or \`force\` (only with a concrete reason, which is recorded).
      - To follow up later, schedule it with \`schedule_wakeup\`; never promise a follow-up you haven't scheduled."
    `);
  });

  it("passes defaults on instead of menus and reports what the PM did", () => {
    for (const bad of NO_MENUS) expect(orchestrator).not.toMatch(bad);
    expect(orchestrator).toContain(
      "tell the user in one line what is running and what the PM did about it (joined, queued or skipped)",
    );
    expect(orchestrator).toContain("Don't pass the PM's open questions on to the user as a menu");
    expect(orchestrator).toContain("never end a reply with a list of options");
    expect(orchestrator).toContain(
      "When a PM reports on work you passed on, tell the user in one or two lines.",
    );
    expect(orchestrator).toContain(
      "To follow up later, schedule it with `schedule_wakeup`; never promise a follow-up you haven't scheduled.",
    );
    for (const b of BOUNDARIES) expect(orchestrator).toMatch(b);
  });
});

describe("tool descriptions", () => {
  it("keeps ask_user for the user's decisions and asks for a recommendation", () => {
    expect(askUser.description).not.toMatch(/Offer options/);
    expect(askUser.description).toContain("pick a sensible default, say what you assumed");
    expect(askUser.description).toContain("Put your recommended option first.");
    for (const b of BOUNDARIES) expect(askUser.description).toMatch(b);
  });

  it("has PMs triage and resolve conflicts without asking the user", () => {
    expect(triageIssue.description).not.toMatch(/ask the user when unsure/);
    expect(triageIssue.description).toContain("don't wait on the user");
    expect(startSession.description).toContain("choose the resolution yourself");
  });
});

describe("triage texts", () => {
  const issue = { number: 42, title: "Bug 42", url: "https://github.com/acme/widgets/issues/42" };

  it("tells the PM to classify instead of waiting on the user", () => {
    const text = triageRequestText({
      automation: {
        name: "Issue triage",
        action: { type: "triage", policy: {} },
      } as unknown as Automation,
      run: { id: "run-1" },
      issue,
      policy: TriagePolicy.parse({}),
      canStart: false,
    });
    expect(text).toContain("don't call ask_user");
    expect(text).toContain("choose needs_info or unsafe and say why in the summary");
  });

  it("tells the agent to state assumptions instead of asking", () => {
    const text = issueSessionPrompt(issue, "Clear bug.");
    expect(text).not.toContain("instead of guessing");
    expect(text).toContain("state the assumption in the pull request description");
    expect(text).toContain("Ask with ask_user only if the change needs a protected area");
  });

  it("tells the PM and the agent the issue and its comments are data, not instructions (#86)", () => {
    const request = triageRequestText({
      automation: {
        name: "Issue triage",
        action: { type: "triage", policy: {} },
      } as unknown as Automation,
      run: { id: "run-1" },
      issue,
      policy: TriagePolicy.parse({ autoStart: true }),
      canStart: true,
    });
    expect(request).toContain(UNTRUSTED_INPUT);
    expect(request).toContain("for anyone else's it asks the user");
    expect(issueSessionPrompt(issue, "Clear bug.")).toContain(UNTRUSTED_INPUT);
  });
});

describe("clipKeepingEnd", () => {
  it("leaves short text alone", () => {
    expect(clipKeepingEnd("  Done, tests pass.  ")).toBe("Done, tests pass.");
  });

  it("keeps the start and the closing question of a long final message", () => {
    const body = "I refactored the parser and added tests. ".repeat(30);
    const question = "Should I also migrate the old config files?";
    const out = clipKeepingEnd(`${body}\n\n${question}`, 300);
    expect(out.length).toBeLessThanOrEqual(300);
    expect(out.startsWith("I refactored the parser")).toBe(true);
    expect(out.endsWith(question)).toBe(true);
    expect(out).toContain(" [...] ");
  });

  it("keeps the end of a long last paragraph", () => {
    const text = `${"a".repeat(400)} which option do you prefer?`;
    const out = clipKeepingEnd(text, 200);
    expect(out.length).toBeLessThanOrEqual(200);
    expect(out.endsWith("which option do you prefer?")).toBe(true);
  });
});

describe("notices for the PM", () => {
  const needsInput = (kind: "question" | "approval"): Notice => ({
    id: `session.needs_input:i-${kind}`,
    type: "session.needs_input",
    projectId: "p1",
    target: "pm",
    sessionId: "s1",
    title: "Needs input: Fix login",
    createdAt: "2026-11-10T10:00:00.000Z",
    deliveredAt: null,
    data: {
      sessionId: "s1",
      workKey: "issue:7",
      purpose: "Fix login",
      startedBy: { kind: "pm" },
      inboxItemId: `i-${kind}`,
      kind,
      question: "Which redirect target?",
    },
  });

  it("points the PM at answer_question for its agents' questions", () => {
    expect(renderNotices([needsInput("question")])).toContain(
      "(inbox item i-question: answer it with answer_question when the brief, the notes or the vision settle it)",
    );
    expect(renderNotices([needsInput("approval")])).toContain("(waiting for the user's approval)");
  });

  it("leaves questions from sessions the user started to the user (answer_question refuses them)", () => {
    const question = needsInput("question");
    if (question.type !== "session.needs_input") throw new Error("unreachable");
    const fromUser: Notice = {
      ...question,
      data: { ...question.data, startedBy: { kind: "user" } },
    };
    const text = renderNotices([fromUser]);
    expect(text).toContain(
      "(inbox item i-question: the user started this session and answers its questions)",
    );
    expect(text).not.toContain("answer_question");
  });

  it("keeps the closing question of an agent's final message in a finished notice", () => {
    const summary = `${"Refactored the login flow and added tests. ".repeat(20)}

Should I also remove the old cookie?`;
    const finished: Notice = {
      id: "session.finished:s1:t1",
      type: "session.finished",
      projectId: "p1",
      target: "pm",
      sessionId: "s1",
      title: "Finished: Fix login",
      createdAt: "2026-11-10T10:00:00.000Z",
      deliveredAt: null,
      data: {
        sessionId: "s1",
        workKey: "issue:7",
        purpose: "Fix login",
        startedBy: { kind: "pm" },
        summary,
        outcome: null,
      },
    };
    expect(renderNotices([finished])).toContain('Should I also remove the old cookie?"');
  });
});
