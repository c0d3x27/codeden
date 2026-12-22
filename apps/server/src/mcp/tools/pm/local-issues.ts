import { LocalIssueDraft } from "@codeden/contracts";
import { z } from "zod";
import type { AppServices } from "../../../services/container";
import { defineTool, type ToolAvailabilityContext, ToolError } from "../../define";
import { userAskedThisTurn } from "./issue-trust";

/** Native issue tools are scoped to the project's authenticated PM, never a builder or scout. */
export function inLocalProject(services: AppServices, caller?: ToolAvailabilityContext): boolean {
  if (!caller) return true;
  if (!caller.projectId || !caller.sessionId) return false;
  try {
    const project = services.projects.get(caller.projectId);
    const session = services.sessionRepo.get(caller.sessionId);
    return (
      project.kind === "local" &&
      project.isGitRepo &&
      project.execution.backend === "local" &&
      !project.archivedAt &&
      session.projectId === project.id &&
      session.role === "pm" &&
      !session.archivedAt
    );
  } catch {
    return false;
  }
}

export const listLocalIssues = defineTool({
  name: "list_local_issues",
  description: "List this project's native local issues (open by default), without GitHub.",
  roles: ["pm"],
  scope: "project",
  alwaysLoad: true,
  isAvailable: inLocalProject,
  input: z.object({
    state: z.enum(["open", "closed", "all"]).optional(),
    limit: z.int().min(1).max(100).optional(),
  }),
  handler: async ({ state = "open", limit = 100 }, { services, projectId }) => {
    const issues = services.factory.localForge.issues
      .list(projectId)
      .filter((issue) => state === "all" || issue.state === state);
    return { count: issues.length, issues: issues.slice(0, limit) };
  },
});

export const getLocalIssue = defineTool({
  name: "get_local_issue",
  description: "Read a native local issue, including its body, status, provenance and comments.",
  roles: ["pm"],
  scope: "project",
  alwaysLoad: true,
  isAvailable: inLocalProject,
  input: z.object({ number: z.int().positive() }),
  handler: async ({ number }, { services, projectId }) => {
    const ref = { backend: "local", projectId, number } as const;
    const ledger = services.factory.localForge.issues;
    return { issue: ledger.get(ref), comments: ledger.comments(ref) };
  },
});

export const createLocalIssue = defineTool({
  name: "create_local_issue",
  description:
    "File user-requested work in this project's native local issue ledger. Include concrete requirements and acceptance criteria. The native factory handles assignment, review, checks and merging under its existing limits; do not start a parallel agent for the same issue. Only use when the user's own message requested the work. On automated turns, discovery belongs to the evidence-verified scout. An existing open issue with the same title is returned instead of duplicating it.",
  roles: ["pm"],
  scope: "project",
  alwaysLoad: true,
  isAvailable: inLocalProject,
  input: LocalIssueDraft.extend({
    body: z.string().trim().min(1).max(65536),
    labels: LocalIssueDraft.shape.labels.default([]),
  }),
  handler: async (draft, { services, projectId, sessionId, caller }) => {
    if (!sessionId || !inLocalProject(services, { projectId, sessionId })) {
      throw new ToolError("A native local project PM is required.");
    }
    if (!userAskedThisTurn(services, { caller, sessionId })) {
      throw new ToolError("Only a user-directed PM turn may create native issues.");
    }
    const ledger = services.factory.localForge.issues;
    const titleKey = (title: string) => title.trim().replace(/\s+/g, " ").toLowerCase();
    const existing = ledger
      .list(projectId)
      .find((issue) => issue.state === "open" && titleKey(issue.title) === titleKey(draft.title));
    if (existing) return { created: false, issue: existing };
    const issue = ledger.createForOwnerRequest(projectId, draft, sessionId);
    return { created: true, issue };
  },
});
