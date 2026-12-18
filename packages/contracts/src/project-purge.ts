import { z } from "zod";
import { Id } from "./common";

/** Durable purge fence. The completed record retains only opaque identities, not content. */
export const ProjectPurgeScope = z.object({
  projectId: Id,
  sessionIds: z.array(Id),
  automationIds: z.array(Id),
  noticeIds: z.array(Id),
  runnerIds: z.array(Id),
});
export type ProjectPurgeScope = z.infer<typeof ProjectPurgeScope>;

export const ProjectPurgeTarget = z.object({
  path: z.string().min(1),
  kind: z.enum(["project", "worktree", "artifacts"]),
  identity: z.string().min(1),
});
export type ProjectPurgeTarget = z.infer<typeof ProjectPurgeTarget>;

export const ProjectPurgeRecord = ProjectPurgeScope.extend({
  state: z.enum(["pending", "complete"]),
  /** Only a pending operation retains filesystem identities for safe retry. */
  targets: z.array(ProjectPurgeTarget).optional(),
});
export type ProjectPurgeRecord = z.infer<typeof ProjectPurgeRecord>;

/** Read-only inventory, obtained from the registered project, not client paths. */
export const ProjectPurgePreview = z.object({
  projectId: Id,
  name: z.string(),
  path: z.string(),
  confirmation: z.string(),
  fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
  sessions: z.int().nonnegative(),
  artifacts: z.int().nonnegative(),
  automations: z.int().nonnegative(),
  events: z.int().nonnegative(),
  worktrees: z.array(z.string()),
  targets: z.array(ProjectPurgeTarget),
  blockers: z.array(z.string()),
  pending: z.boolean(),
});
export type ProjectPurgePreview = z.infer<typeof ProjectPurgePreview>;

/** Confirmation binds this operation to the exact reviewed inventory. */
export const ProjectPurgeRequest = z.object({
  confirmation: z.string().min(1),
  fingerprint: ProjectPurgePreview.shape.fingerprint,
  processesStopped: z.literal(true),
});
export type ProjectPurgeRequest = z.infer<typeof ProjectPurgeRequest>;
