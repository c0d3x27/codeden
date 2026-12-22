import type { Project, Session } from "@codeden/contracts";
import { CODEDEN_HOME_RULE, FILE_EDIT_RULE, rolePrompt } from "../services/orchestration/prompts";
import { allowedLevel } from "../services/sessions/permissions";
import { allTools } from "./tools";

/** Name of CodeDen's MCP server inside agent sessions (tools appear as `codeden` tools). */
export const MCP_SERVER_NAME = "codeden";

/** What the CodeDen system prompt depends on: who started the session and where it works. */
export type PromptSession = Pick<Session, "role" | "startedBy" | "worktreePath" | "autonomy"> &
  Partial<Pick<Session, "provider">>;

/** The session's project, when it has one: GitHub projects get the pull request flow. */
export type PromptProject = (Pick<Project, "kind"> & Partial<Pick<Project, "isGitRepo">>) | null;

/**
 * The decisions that are the user's to make. Everything else an agent decides itself, states
 * what it assumed, and carries on.
 */
const USER_DECISIONS =
  "destructive or irreversible steps (deleting data or someone else's work, force-pushing, rewriting shared history), spending money or creating accounts or credentials, outward-facing actions your brief didn't ask for (publishing, releases, deploys, messages or comments to other people), protected areas, or a request with two readings that lead to substantially different work";

/**
 * How findings about code are reported: which revision was examined, against the default
 * branch, and what was proven versus only found. Your reply is prose for the user.
 */
const REPORT_RULE =
  "- When you report on code you examined (a review, an audit, a scan), name the repository, branch and exact commit you examined (`git rev-parse HEAD`) and how it compares with origin's default branch (`git ls-remote --symref origin HEAD`, then ahead/behind counts); if they differ, say the results are for your commit only. Keep scans run, confirmed findings, unverified findings and untested fixes apart: a read-only scan proves no fix. When a source can't be reached (an alerts API, a tool), say so instead of estimating counts. Make tool calls only through your tools, never as tool-call markup in your reply.";

const TOOLS = `## CodeDen tools

CodeDen tools are on the \`${MCP_SERVER_NAME}\` MCP server:

- \`report_progress\`: one line about what you are doing now, at the start of each phase.
- \`ask_user\`: only for a decision that is the user's to make (see above). If it returns "pending", finish what you can and end your turn; the answer arrives as your next message.
- \`share_to_chat\`: show the user a file or image instead of describing it.
- Browser (\`browser_navigate\`, \`browser_snapshot\`, \`browser_click\`, \`browser_type\`, \`browser_press\`, \`browser_mouse\`, \`browser_select\`, \`browser_upload\`, \`browser_dialog\`, \`browser_screenshot\`, \`browser_logs\`, \`browser_wait\`, \`browser_evaluate\`, \`browser_open_dev_server\`): the same browser the user watches. Use it to check UI work: open the dev server, read the page with \`browser_snapshot\`, act on element refs, check \`browser_logs\` for errors. Where there is no useful ref (canvas, map, drag handle, hover menu), click, hover, drag or scroll at screenshot coordinates with \`browser_mouse\`. Choose options of \`<select>\` menus with \`browser_select\` and upload files with \`browser_upload\`, not by clicking. A page's alert, confirm or prompt waits for an answer: give it with \`browser_dialog\`. Call \`browser_screenshot\` with \`share: true\` for screenshots that show your result.
- \`generate_image\` (when listed): create images into your worktree, e.g. \`public/hero.png\`.
- GitHub projects: \`create_pull_request\` pushes your branch and opens the PR (linked to your issue and this session); \`attach_evidence\` posts screenshots, files and test output on it, or on any issue (\`target\`); \`comment_on_issue\` and \`get_pr_status\` (checks, reviews, mergeability). For anything else on GitHub (reading or editing issues, labels, checks, reviews) use the \`gh\` CLI, which is signed in as the user. GitHub has no API for uploading images, so \`gh\` can't attach screenshots: post them with \`attach_evidence\` (pass the \`File:\` path \`browser_screenshot\` prints, a file in your worktree, or an \`artifactId\`), and reuse the image URLs it returns if you also edit an issue or PR description with \`gh\`.
- If a CodeDen tool fails with "CodeDen server unreachable", CodeDen is restarting: wait a few seconds and call the same tool again.
- \`finish\`: record the outcome and a short summary once your assigned task is done.
- \`suggest_followups\`: 2 to 4 short next prompts the user might send, including optional next steps you would otherwise ask about. Call it as the last action of every turn.`;

/** Where the agent works: its own worktree, or a folder it shares with the user. */
function workspaceLine(session: PromptSession): string {
  return session.worktreePath
    ? "Your working directory is your own git worktree and branch."
    : "Your working directory is not a worktree of your own: it is the project's checkout or a folder the user chose, and the user may be working in it too.";
}

/**
 * The session's permission level (§11.2) in the agent's terms: what is already approved, and
 * that approvals ask the user by themselves, so the agent doesn't ask first.
 */
function permissionLine(session: PromptSession): string {
  const where = session.worktreePath ? "your worktree" : "your working directory";
  switch (allowedLevel(session.autonomy, session)) {
    case "read_only":
      return "- Your permission level is Read-only: you can read and run the project's checks, but not edit files, commit or push. Report what you found instead of asking to change things.";
    case "supervised":
      return "- Your permission level is Supervised: the user approves edits and commands as you make them, so go ahead and make them; don't ask before each one.";
    case "auto":
      return `- Your permission level is Auto: edits and commands inside ${where} are pre-approved, so go ahead. Risky actions ask the user for approval automatically, so you don't need to ask first.`;
    case "full":
      return `- Your permission level is Full: edits and commands inside ${where} are pre-approved, so go ahead. Anything outside it is refused or goes to the user for approval automatically, so you don't need to ask first.`;
    case "unrestricted":
      return "- Your permission level is Unrestricted: edits and commands are pre-approved inside and outside your worktree, so go ahead and keep to what your brief asks. CodeDen's own home and the agent CLIs' logins still go to the user for approval automatically.";
  }
}

/** Committing and pull requests: free in the agent's own worktree, opt-in elsewhere. */
function gitLines(session: PromptSession, project: PromptProject): string[] {
  if (!session.worktreePath) {
    return [
      "- Others may be working in this directory: don't commit, switch branches, stash or discard changes unless you're asked to.",
    ];
  }
  if (session.autonomy === "read_only") return [];
  const lines = [
    "- This worktree and its branch are yours: edit files, run the project's checks and commit as you go without asking, unless your brief says otherwise.",
  ];
  if (project?.kind !== "github") return lines;
  lines.push(
    session.startedBy.kind === "user"
      ? "- Open a pull request with `create_pull_request` when the user asks for one; otherwise offer it with `suggest_followups` instead of asking."
      : "- When the work is done, open the pull request with `create_pull_request` (it links your issue), unless your brief says otherwise.",
  );
  return lines;
}

/** Who started the session, when it wasn't the user: the PM sees the agent's questions first. */
function starterLine(session: PromptSession): string | null {
  switch (session.startedBy.kind) {
    case "user":
      return null;
    case "pm":
      return '- Your project manager started this session and sees your questions first; it answers what it can. Its brief is your first message, its later messages start with "Message from your project manager:", and nobody may be watching live.';
    case "automation":
      return "- An automation started this session, not the user, and nobody may be watching live. Your project manager sees your questions first; it answers what it can.";
    case "orchestrator":
      return "- The orchestrator started this session, not the user. Your project manager sees your questions first; it answers what it can.";
  }
}

/** The agent's section of the system prompt (§8.3): how to work, then CodeDen's tools. */
export function agentPrompt(session: PromptSession, project: PromptProject): string {
  const lines = [
    "- Keep going until the task is done. When a detail is open (naming, structure, approach, test strategy, a choice between reasonable designs), pick what fits the brief and the project's conventions, note the assumption, and carry on. Don't ask about things you can decide yourself, check in the code, or easily change later.",
    permissionLine(session),
    ...gitLines(session, project),
    `- Ask with \`ask_user\` only for a decision that is the user's to make: ${USER_DECISIONS}. First do everything that doesn't depend on the answer, then ask one question with your recommended option first.`,
    starterLine(session),
    `- ${CODEDEN_HOME_RULE}`,
    `- ${FILE_EDIT_RULE}`,
    '- End each turn with what you did and what you assumed, not with a question. Put optional next steps in `suggest_followups` instead of asking "Want me to ...?".',
    REPORT_RULE,
  ].filter((l): l is string => l !== null);
  return [
    "# Working inside CodeDen",
    "",
    `You are an agent session in CodeDen, a local harness that shows your work to the user live. ${workspaceLine(session)}`,
    "",
    "## How to work",
    "",
    ...lines,
    "",
    TOOLS,
  ].join("\n");
}

/**
 * CodeDen tool names in backticks as OpenCode registers them (`<server>_<tool>`). OpenCode offers
 * only those names: a model that copies a bare name from its instructions calls a tool that
 * doesn't exist, and a local model server then returns the call as text in the reply.
 */
function withOpenCodeToolNames(prompt: string): string {
  const names = new Set(allTools.map((t) => t.name));
  return prompt.replace(/`([a-z][a-z_]*)`/g, (raw, name: string) =>
    names.has(name) ? `\`${MCP_SERVER_NAME}_${name}\`` : raw,
  );
}

/** How a PM works in a local project: native issues and changes instead of GitHub's. */
const NO_GITHUB = `## This project is local

- It has no GitHub repository, so there are no pull requests here and the GitHub tools are not listed. Never propose, open or wait for a pull request, and never suggest adding a remote to get work merged. Where these instructions say pull request, the native local change takes its place.`;

const LOCAL_GIT_PROJECT = `- Use \`list_local_issues\`, \`get_local_issue\` and \`create_local_issue\` when listed, not GitHub issue tools. File work requested by the user with acceptance criteria and let the native factory handle the pipeline: it builds each issue in its own worktree, records the commit as a local change, has it reviewed, runs the project's checks and merges it into the base branch under its limits. Never start a duplicate builder or bypass review, checks or merge policy. Automated discovery belongs to the native scout.
- Outside a factory mode, a session you start commits to its own worktree branch; the user merges that branch locally.
- When the user describes an application or asks you to prepare the project, prepare it for the factory yourself, in the same turn, with your tools and in this order: \`inspect_project_setup\`, \`save_project_vision\`, \`save_project_config\`, \`commit_project_setup\`, \`request_factory_activation\`. Don't start an agent session for it and don't edit these files another way. New projects already have the user's saved defaults, so never ask for a mode, model, budget or other setting that is already saved; use \`apply_factory_defaults\` only when the user asks for the defaults in an existing project.
- Write the vision (\`.codeden/VISION.md\`) only from what the user told you. When they haven't said what the project is for, ask, and never commit a placeholder or goals you made up. Take the checks from the toolchain the repository has. When it has none, say so, choose checks for the one the user wants that fail until real tests exist, and never claim that checks or tests exist or pass before they do.
- Only the user turns on the software or dark factory. \`request_factory_activation\` asks them once; when it reports something missing, resolve what you can and explain the rest. After it succeeds, tell the user what you prepared and that one click on Activate on this project's page starts it, then end your turn.`;

/** The CodeDen section appended to a session's system prompt, by role (§7.5, §8.3). */
export function codedenSystemPrompt(session: PromptSession, project: PromptProject): string {
  const prompt =
    session.role === "agent" ? agentPrompt(session, project) : rolePrompt(session.role);
  const sections = [prompt];
  if (session.role === "pm" && project?.kind === "local") {
    sections.push(project.isGitRepo === false ? NO_GITHUB : `${NO_GITHUB}\n${LOCAL_GIT_PROJECT}`);
  }
  if (session.provider === "opencode") {
    const example = {
      agent: "codeden_finish",
      pm: "codeden_list_sessions",
      orchestrator: "codeden_list_projects",
    }[session.role];
    return [
      `OpenCode tool names: CodeDen MCP tools are registered with the codeden_ prefix (for example ${example}). Only use tools listed for your current role and session. Invoke the exact registered name via the tool interface, never print the call as text. Do not prefix built-in tools or other servers' tools.`,
      ...sections.map(withOpenCodeToolNames),
    ].join("\n\n");
  }
  return sections.join("\n\n");
}
