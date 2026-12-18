import { describe, expect, it } from "vitest";
import { EventEnvelope, LocalIssueRef } from "../src";

describe("local forge contracts", () => {
  const ref = { backend: "local", projectId: "p1", number: 1 };

  it("uses project-scoped local references without a GitHub URL", () => {
    expect(LocalIssueRef.parse(ref)).toEqual(ref);
    expect(LocalIssueRef.safeParse({ ...ref, backend: "github" }).success).toBe(false);
    expect(LocalIssueRef.safeParse({ ...ref, number: 0 }).success).toBe(false);
  });

  it("round-trips an authenticated issue event", () => {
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
  });
});
