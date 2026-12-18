import { z } from "zod";
import { Id, Timestamp } from "./common";

/** Local references are project-scoped; they never contain a synthetic GitHub URL. */
export const LocalIssueRef = z.object({
  backend: z.literal("local"),
  projectId: Id,
  number: z.int().positive(),
});
export type LocalIssueRef = z.infer<typeof LocalIssueRef>;

/** The caller must derive the actor from its authenticated owner or session context. */
export const LocalForgeActor = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("owner") }),
  z.object({ kind: z.literal("session"), sessionId: Id }),
]);
export type LocalForgeActor = z.infer<typeof LocalForgeActor>;

export const LocalIssueState = z.enum(["open", "closed"]);
export const LocalIssueDraft = z.object({
  title: z.string().trim().min(1).max(200),
  body: z.string().max(65536),
  labels: z.array(z.string().trim().min(1).max(80)).max(50),
});
export type LocalIssueDraft = z.infer<typeof LocalIssueDraft>;

export const LocalIssuePatch = LocalIssueDraft.partial().extend({
  state: LocalIssueState.optional(),
});
export type LocalIssuePatch = z.infer<typeof LocalIssuePatch>;

export const LocalIssue = LocalIssueDraft.extend({
  ref: LocalIssueRef,
  state: LocalIssueState,
  author: LocalForgeActor,
  /** Set by the server only when an authenticated PM files work on a user-led turn. */
  ownerRequested: z.literal(true).optional(),
  createdAt: Timestamp,
  updatedAt: Timestamp,
});
export type LocalIssue = z.infer<typeof LocalIssue>;

export const LocalIssueComment = z.object({
  id: Id,
  issue: LocalIssueRef,
  author: LocalForgeActor,
  body: z.string().trim().min(1).max(65536),
  createdAt: Timestamp,
});
export type LocalIssueComment = z.infer<typeof LocalIssueComment>;

export const LocalIssueUpdatedPayload = z.object({
  issue: LocalIssue,
  actor: LocalForgeActor,
});
export const LocalIssueCommentedPayload = z.object({ comment: LocalIssueComment });

/** Owner API request bodies never accept an actor or a foreign project ID. */
export const LocalIssueCommentRequest = z.object({
  body: z.string().trim().min(1).max(65536),
});
export type LocalIssueCommentRequest = z.infer<typeof LocalIssueCommentRequest>;

export const LocalForgeSnapshot = z.object({
  backend: z.literal("local"),
  issues: z.array(LocalIssue),
});
export type LocalForgeSnapshot = z.infer<typeof LocalForgeSnapshot>;
