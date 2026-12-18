import { describe, expect, it } from "vitest";
import {
  EventEnvelope,
  LocalChangeRevision,
  LocalCheckRecoveryRequest,
  LocalIssueRef,
  LocalMergeCompletion,
  LocalMergeRecoveryRequest,
  LocalReviewRetryRequest,
  LocalRevisionRequestedPayload,
} from "../src";

describe("local forge contracts", () => {
  const ref = { backend: "local", projectId: "p1", number: 1 };

  it("uses project-scoped local references without a GitHub URL", () => {
    expect(LocalIssueRef.parse(ref)).toEqual(ref);
    expect(LocalIssueRef.safeParse({ ...ref, backend: "github" }).success).toBe(false);
    expect(LocalIssueRef.safeParse({ ...ref, number: 0 }).success).toBe(false);
  });

  it("round-trips an issue event and validates immutable change revisions", () => {
    const at = "2026-11-07T10:00:00.000Z";
    const actor = { kind: "owner" };
    const envelope = {
      seq: 1,
      ts: at,
      type: "local.issue.updated",
      sessionId: null,
      payload: {
        actor,
        issue: {
          ref,
          title: "Test locally",
          body: "No remote",
          labels: ["factory"],
          state: "open",
          author: actor,
          createdAt: at,
          updatedAt: at,
        },
      },
    };
    expect(EventEnvelope.parse(JSON.parse(JSON.stringify(envelope)))).toEqual(envelope);
    const revision = { ref, generation: 1, baseSha: "a".repeat(40), headSha: "b".repeat(40) };
    expect(LocalChangeRevision.parse(revision)).toEqual(revision);
    const request = {
      revision,
      builderSessionId: "builder",
      priorTurnCount: 1,
      cause: "review",
      requestedAt: at,
    };
    expect(LocalRevisionRequestedPayload.parse({ request })).toEqual({ request });
    const requested = {
      seq: 2,
      ts: at,
      type: "local.revision.requested",
      sessionId: null,
      payload: { request },
    };
    expect(EventEnvelope.parse(JSON.parse(JSON.stringify(requested)))).toEqual(requested);
    expect(
      LocalRevisionRequestedPayload.safeParse({ request: { ...request, priorTurnCount: 0 } })
        .success,
    ).toBe(false);
    expect(LocalChangeRevision.safeParse({ ...revision, headSha: "main" }).success).toBe(false);
    const completion = {
      attempt: {
        id: "merge1",
        revision,
        baseBranch: "main",
        mode: "manual",
        state: "merged",
        startedAt: at,
        finishedAt: at,
        detail: null,
      },
      issueClosed: true,
    };
    expect(LocalMergeCompletion.parse(JSON.parse(JSON.stringify(completion)))).toEqual(completion);
    const recovery = { attemptId: "merge1", expectedHead: revision.headSha, confirmed: true };
    expect(LocalMergeRecoveryRequest.parse(recovery)).toEqual(recovery);
    expect(LocalMergeRecoveryRequest.safeParse({ ...recovery, confirmed: false }).success).toBe(
      false,
    );
    const reviewRetry = { revision, reviewerSessionId: "reviewer", confirmed: true };
    expect(LocalReviewRetryRequest.parse(reviewRetry)).toEqual(reviewRetry);
    expect(LocalReviewRetryRequest.safeParse({ ...reviewRetry, confirmed: false }).success).toBe(
      false,
    );
    const check = { runId: "check1", expectedWorktreePath: null, confirmed: true };
    expect(LocalCheckRecoveryRequest.parse(check)).toEqual(check);
    expect(LocalCheckRecoveryRequest.safeParse({ ...check, confirmed: false }).success).toBe(false);
  });
});
