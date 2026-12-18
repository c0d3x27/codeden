import { z } from "zod";
import { CheckResult } from "./checks";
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

/** Provenance from a verified committed source excerpt, never agent-supplied identity. */
export const LocalScoutEvidence = z.object({
  path: z.string().min(1).max(500),
  excerpt: z.string().trim().min(12).max(500),
});
export const LocalScoutFinding = LocalScoutEvidence.extend({
  title: z.string().trim().min(3).max(200),
  summary: z.string().trim().min(1).max(4000),
  acceptanceCriteria: z.array(z.string().trim().min(1).max(500)).min(1).max(12),
});
export const LocalScoutReport = z.object({
  findings: z.array(LocalScoutFinding).max(10),
});
export type LocalScoutReport = z.infer<typeof LocalScoutReport>;

/** One persisted round, with intent recorded before dispatch and a single report. */
export const LocalScoutRound = z.object({
  id: Id,
  sequence: z.int().positive().optional(),
  baseSha: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/),
  model: z.string().min(1),
  startedAt: Timestamp,
  finishedAt: Timestamp.nullable(),
  state: z.enum(["running", "completed", "aborted"]),
  report: LocalScoutReport.nullable(),
  reportedBy: Id.nullable(),
  filed: z.int().nonnegative(),
  detail: z.string().nullable(),
});
export type LocalScoutRound = z.infer<typeof LocalScoutRound>;

export const LocalIssue = LocalIssueDraft.extend({
  ref: LocalIssueRef,
  state: LocalIssueState,
  author: LocalForgeActor,
  /** Set by the server only when an authenticated PM files work on a user-led turn. */
  ownerRequested: z.literal(true).optional(),
  createdAt: Timestamp,
  updatedAt: Timestamp,
  replaces: z.int().positive().optional(),
  supersededBy: z.int().positive().optional(),
  discovery: LocalScoutEvidence.extend({
    roundId: Id,
    baseSha: LocalScoutRound.shape.baseSha,
  }).optional(),
});
export type LocalIssue = z.infer<typeof LocalIssue>;

/** A deliberate owner recovery creates a fresh issue, never replays an old assignment. */
export const LocalIssueReplacementRequest = z.object({
  expectedUpdatedAt: Timestamp,
  reason: z.string().trim().min(1).max(1000),
  confirmed: z.literal(true),
});
export type LocalIssueReplacementRequest = z.infer<typeof LocalIssueReplacementRequest>;
export const LocalIssueReplacement = z.object({
  previous: LocalIssue,
  replacement: LocalIssue,
});
export type LocalIssueReplacement = z.infer<typeof LocalIssueReplacement>;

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

/** A local change will be reviewed against immutable Git object IDs, not branch names. */
export const LocalChangeRef = z.object({
  backend: z.literal("local"),
  projectId: Id,
  number: z.int().positive(),
});
export type LocalChangeRef = z.infer<typeof LocalChangeRef>;

const GitObjectId = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);
export const LocalChangeRevision = z.object({
  ref: LocalChangeRef,
  generation: z.int().positive(),
  baseSha: GitObjectId,
  headSha: GitObjectId,
});
export type LocalChangeRevision = z.infer<typeof LocalChangeRevision>;

/** A proposed change is a pair of existing local branch tips captured by the server. */
export const LocalChangeDraft = z.object({
  issueNumber: z.int().positive(),
  headBranch: z.string().min(1).max(1024),
  title: z.string().trim().min(1).max(200),
  body: z.string().max(65536),
});
export type LocalChangeDraft = z.infer<typeof LocalChangeDraft>;

export const LocalChange = LocalChangeDraft.extend({
  revision: LocalChangeRevision,
  baseBranch: z.string().min(1),
  author: LocalForgeActor,
  createdAt: Timestamp,
  updatedAt: Timestamp,
});
export type LocalChange = z.infer<typeof LocalChange>;

export const LocalChangeReview = z.object({
  revision: LocalChangeRevision,
  reviewer: LocalForgeActor,
  verdict: z.enum(["approve", "request_changes"]),
  body: z.string().trim().min(1).max(65536),
  createdAt: Timestamp,
});
export type LocalChangeReview = z.infer<typeof LocalChangeReview>;

/** Durable dispatch intent; an ambiguous delivery is never automatically repeated. */
export const LocalRevisionRequest = z.object({
  revision: LocalChangeRevision,
  builderSessionId: Id,
  priorTurnCount: z.int().positive(),
  cause: z.enum(["review", "checks"]),
  requestedAt: Timestamp,
});
export type LocalRevisionRequest = z.infer<typeof LocalRevisionRequest>;
export const LocalRevisionRequestedPayload = z.object({ request: LocalRevisionRequest });

export const LocalChangePublishedPayload = z.object({ change: LocalChange });
export const LocalChangeReviewedPayload = z.object({ review: LocalChangeReview });

/** A server-run check suite, tied to the exact published generation and commit pair. */
export const LocalCheckRun = z.object({
  id: Id,
  revision: LocalChangeRevision,
  state: z.enum(["running", "passed", "failed", "unavailable", "recovered"]),
  results: z.array(CheckResult),
  /** Persisted before checkout creation; retained until cleanup is verified. */
  worktreePath: z.string().nullable(),
  startedAt: Timestamp,
  finishedAt: Timestamp.nullable(),
  detail: z.string().nullable(),
});
export type LocalCheckRun = z.infer<typeof LocalCheckRun>;

export const LocalChecksUpdatedPayload = z.object({ run: LocalCheckRun });

/** A merge intent is durable before Git is allowed to update the checkout. */
export const LocalMergeAttempt = z.object({
  id: Id,
  revision: LocalChangeRevision,
  baseBranch: z.string().min(1),
  mode: z.enum(["manual", "automatic"]),
  state: z.enum(["prepared", "merged", "uncertain", "aborted"]),
  startedAt: Timestamp,
  finishedAt: Timestamp.nullable(),
  detail: z.string().nullable(),
});
export type LocalMergeAttempt = z.infer<typeof LocalMergeAttempt>;

/** Result of an owner-authorized exact-revision completion. */
export const LocalMergeCompletion = z.object({
  attempt: LocalMergeAttempt,
  issueClosed: z.boolean(),
});
export type LocalMergeCompletion = z.infer<typeof LocalMergeCompletion>;

export const LocalMergeUpdatedPayload = z.object({ attempt: LocalMergeAttempt });

/** Owner confirms that external processes are stopped and supplies the actual base checkout SHA. */
export const LocalMergeRecoveryRequest = z.object({
  attemptId: Id,
  expectedHead: GitObjectId,
  confirmed: z.literal(true),
});
export type LocalMergeRecoveryRequest = z.infer<typeof LocalMergeRecoveryRequest>;

/** Owner confirms old check processes have stopped; retained checkout must already be absent. */
export const LocalCheckRecoveryRequest = z.object({
  runId: Id,
  expectedWorktreePath: z.string().nullable(),
  confirmed: z.literal(true),
});
export type LocalCheckRecoveryRequest = z.infer<typeof LocalCheckRecoveryRequest>;

/** Status of the saved vision compared with the selected local base commit. */
export const LocalVisionStatus = z.object({
  path: z.string(),
  baseSha: GitObjectId.nullable(),
  state: z.enum(["committed", "uncommitted", "missing", "unavailable"]),
  detail: z.string().nullable(),
});
export type LocalVisionStatus = z.infer<typeof LocalVisionStatus>;

export const LocalVisionCommitRequest = z.object({
  expectedPath: z.string().min(1),
  expectedBaseSha: GitObjectId,
  expectedContents: z.string().min(1).max(200_001),
  confirmed: z.literal(true),
});
export type LocalVisionCommitRequest = z.infer<typeof LocalVisionCommitRequest>;

/** Owner API request bodies never accept an actor or a foreign project ID. */
export const LocalIssueCommentRequest = z.object({
  body: z.string().trim().min(1).max(65536),
});
export type LocalIssueCommentRequest = z.infer<typeof LocalIssueCommentRequest>;

export const LocalForgeSnapshot = z.object({
  backend: z.literal("local"),
  issues: z.array(LocalIssue),
  changes: z.array(LocalChange),
  merges: z.array(LocalMergeAttempt),
});
export type LocalForgeSnapshot = z.infer<typeof LocalForgeSnapshot>;

/** The review's identity comes from the authenticated session, never its input. */
export const LocalReviewSubmission = z.object({
  revision: LocalChangeRevision,
  verdict: LocalChangeReview.shape.verdict,
  body: LocalChangeReview.shape.body,
});
export type LocalReviewSubmission = z.infer<typeof LocalReviewSubmission>;

/** Explicit owner retry of the same immutable assignment; not a verdict or merge request. */
export const LocalReviewRetryRequest = z.object({
  revision: LocalChangeRevision,
  reviewerSessionId: Id,
  confirmed: z.literal(true),
});
export type LocalReviewRetryRequest = z.infer<typeof LocalReviewRetryRequest>;

export const LocalReviewRetryResponse = z.object({ reviewerSessionId: Id });
export type LocalReviewRetryResponse = z.infer<typeof LocalReviewRetryResponse>;

/** Durable summary of the last native pipeline step, without synthetic GitHub fields. */
export const LocalPipelineStep = z.object({
  state: z.enum(["idle", "stopped", "building", "reviewing", "checking", "blocked", "ready"]),
  issue: LocalIssueRef.nullable(),
  detail: z.string(),
});
export type LocalPipelineStep = z.infer<typeof LocalPipelineStep>;

/** Native factory status: real local objects, never fabricated GitHub records. */
export const LocalFactoryStatus = z.object({
  previewAvailable: z.boolean(),
  activationAvailable: z.boolean().optional(),
  pipeline: LocalPipelineStep.nullable(),
  scout: LocalScoutRound.nullable().optional(),
  scoutSessionId: Id.nullable().optional(),
  assignments: z
    .array(
      z.object({
        issueNumber: z.int().positive(),
        builderSessionId: Id.nullable(),
        reviewerSessionId: Id.nullable(),
        reviewRetryAvailable: z.boolean().optional(),
      }),
    )
    .optional(),
  issues: z.array(LocalIssue),
  changes: z.array(
    z.object({
      change: LocalChange,
      reviews: z.array(LocalChangeReview),
      check: LocalCheckRun.nullable(),
    }),
  ),
  merges: z.array(LocalMergeAttempt),
  unfinishedChecks: z.boolean(),
  recoverableChecks: z.array(LocalCheckRun).default([]),
});
export type LocalFactoryStatus = z.infer<typeof LocalFactoryStatus>;
