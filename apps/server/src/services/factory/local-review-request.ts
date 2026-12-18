import type { LocalChange, LocalChangeRevision, StartSessionRequestInit } from "@codeden/contracts";
import { conflict } from "../errors";
import type { AgentChoice } from "./agent-choice";

/** The exact generation is part of the durable session identity, not just its prompt. */
export function localReviewKey(revision: LocalChangeRevision): string {
  return `factory:local:review:${revision.ref.number}:${revision.generation}:${revision.headSha}`;
}

/** OpenCode exposes MCP tools as <server>_<tool>, not their bare registry names. */
export function localReviewToolName(provider: string): string {
  if (provider === "opencode") return "codeden_factory_submit_local_review";
  return "factory_submit_local_review";
}

export function localReviewRequest(
  change: LocalChange,
  agent: AgentChoice,
): StartSessionRequestInit {
  if (!agent.model || agent.model === "default" || agent.provider === "auto") {
    throw conflict("Choose an explicit review provider and model", "local_model_required");
  }
  const { revision } = change;
  const tool = localReviewToolName(agent.provider);
  return {
    projectId: revision.ref.projectId,
    provider: agent.provider,
    model: agent.model,
    effort: agent.effort ?? undefined,
    speed: agent.speed ?? undefined,
    autonomy: "read_only",
    workKey: localReviewKey(revision),
    workspace: { mode: "worktree", baseRef: revision.headSha, fetch: false },
    purpose: `Local factory review: ${change.title}`.slice(0, 300),
    title: `Review: ${change.title}`.slice(0, 200),
    input: {
      from: "factory",
      attachments: [],
      text: [
        "Independently review this exact local revision in your own read-only worktree.",
        `Compare ${revision.baseSha} to ${revision.headSha}. Check the implementation, tests, security, acceptance criteria and unintended changes. Do not edit files, fetch, push or merge. Do not approve on uncertainty.`,
        `Issue #${change.issueNumber}: ${change.title}`,
        change.body,
        `Before your final reply, invoke the actual ${tool} tool with the exact revision below, verdict and a concise body (prefer under 100 words). Include blocking findings with file:line and checks or gaps. Never print tool-call markup as text. Confirm the tool returned success; a prose verdict is not a submission. The server runs independent checks and owns the merge decision.`,
        `Revision: ${JSON.stringify(revision)}`,
      ].join("\n\n"),
    },
  };
}
