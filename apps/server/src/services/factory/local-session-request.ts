import type { LocalIssue, LocalIssueRef, StartSessionRequestInit } from "@codeden/contracts";
import { conflict } from "../errors";
import type { AgentChoice } from "./agent-choice";

/** Persistent identity: an issue number is meaningful only in its own project. */
export function localBuilderKey(ref: LocalIssueRef): string {
  return `factory:local:issue:${ref.number}`;
}

/** Keep GitHub issue fields absent: this is a native local issue, not a remote PR. */
export function localBuilderRequest(
  issue: LocalIssue,
  baseSha: string,
  vision: string,
  agent: AgentChoice,
): StartSessionRequestInit {
  if (
    issue.state !== "open" ||
    !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(baseSha) ||
    !agent.provider ||
    agent.provider === "auto" ||
    !agent.model ||
    agent.model === "default"
  ) {
    throw conflict(
      "Local assignment requires an open issue, pinned commit and explicit model",
      "local_assignment_invalid",
    );
  }
  return {
    projectId: issue.ref.projectId,
    provider: agent.provider,
    model: agent.model,
    autonomy: "auto",
    effort: agent.effort ?? undefined,
    speed: agent.speed ?? undefined,
    purpose: `Local factory: ${issue.title}`.slice(0, 300),
    title: issue.title.slice(0, 200),
    workKey: localBuilderKey(issue.ref),
    workspace: { mode: "worktree", baseRef: baseSha, fetch: false },
    input: {
      from: "factory",
      attachments: [],
      text: [
        `Implement native local issue #${issue.ref.number} from commit ${baseSha}.`,
        "Work only in your assigned worktree. Do not fetch, push, create a remote PR, change the base branch, or edit the factory policy to bypass checks.",
        "Implement a small change, include tests, run the configured checks if available, and commit your work locally. Report the result and remaining risks. The server handles publication, review and merging.",
        "Project vision:",
        vision,
        "Issue title:",
        issue.title,
        "Issue description:",
        issue.body,
      ].join("\n\n"),
    },
  };
}
