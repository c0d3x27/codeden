import {
  LocalChange,
  LocalChangeDraft,
  type LocalChangeRef,
  LocalChangeReview,
  type LocalChangeRevision,
  type LocalForgeActor,
  LocalRevisionRequest,
} from "@codeden/contracts";
import { and, asc, eq, sql } from "drizzle-orm";
import type { Db } from "../../db/client";
import { events, sessions } from "../../db/schema";
import type { EventStore } from "../../events/store";
import { conflict, forbidden, notFound } from "../errors";
import type { Exec } from "../exec";
import { assertLocalActor, localProject } from "./local-access";
import type { LocalIssues } from "./local-issues";
import { captureLocalRevision } from "./local-revision";

function sameActor(a: LocalForgeActor, b: LocalForgeActor): boolean {
  return a.kind === "owner"
    ? b.kind === "owner"
    : b.kind === "session" && a.sessionId === b.sessionId;
}

export function sameRevision(a: LocalChangeRevision, b: LocalChangeRevision): boolean {
  return (
    a.ref.projectId === b.ref.projectId &&
    a.ref.number === b.ref.number &&
    a.generation === b.generation &&
    a.baseSha === b.baseSha &&
    a.headSha === b.headSha
  );
}

/**
 * Local publication and independent review, before factory routing is enabled.
 * Nothing pushes, merges, or marks checks green. The merge gate must re-read Git
 * and check actual test results, not rely on an approval alone.
 */
export class LocalChanges {
  constructor(
    private readonly db: Db,
    private readonly store: EventStore,
    private readonly issues: LocalIssues,
    private readonly exec: Exec,
    private readonly now: () => Date = () => new Date(),
  ) {}

  list(projectId: string): LocalChange[] {
    localProject(this.db, projectId, false);
    const rows = this.db
      .select({ payload: events.payload })
      .from(events)
      .where(
        and(
          eq(events.type, "local.change.published"),
          sql`json_extract(${events.payload}, '$.change.revision.ref.projectId') = ${projectId}`,
        ),
      )
      .orderBy(asc(events.seq))
      .all();
    const latest = new Map<number, LocalChange>();
    for (const row of rows) {
      const change = LocalChange.parse((row.payload as { change: unknown }).change);
      latest.set(change.revision.ref.number, change);
    }
    return [...latest.values()].sort((a, b) => a.revision.ref.number - b.revision.ref.number);
  }

  get(ref: LocalChangeRef): LocalChange {
    const change = this.list(ref.projectId).find((c) => c.revision.ref.number === ref.number);
    if (!change) throw notFound("Local change not found", "local_change_not_found");
    return change;
  }

  async publish(
    projectId: string,
    draft: LocalChangeDraft,
    actor: LocalForgeActor,
    expected?: { baseSha: string; headSha: string },
  ) {
    const project = assertLocalActor(this.db, projectId, actor);
    const data = LocalChangeDraft.parse(draft);
    this.assertIssue(projectId, data.issueNumber);
    if (actor.kind === "session") this.assertSessionBranch(actor.sessionId, data.headBranch);
    const captured = await captureLocalRevision(this.exec, project, data.headBranch);
    if (
      expected &&
      (expected.baseSha !== captured.baseSha || expected.headSha !== captured.headSha)
    ) {
      throw conflict("The verified checkout changed during publication", "stale_change");
    }
    const current = assertLocalActor(this.db, projectId, actor);
    if (current.path !== project.path || current.defaultBranch !== captured.baseBranch) {
      throw conflict("Project changed while publishing the revision", "stale_change");
    }
    if (actor.kind === "session") this.assertSessionBranch(actor.sessionId, data.headBranch);
    this.assertIssue(projectId, data.issueNumber);
    const all = this.list(projectId);
    const existing = all.find((c) => c.headBranch === data.headBranch);
    if (
      existing &&
      (!sameActor(existing.author, actor) || existing.issueNumber !== data.issueNumber)
    ) {
      throw conflict("This branch belongs to another change", "change_branch_in_use");
    }
    if (
      existing &&
      existing.baseBranch === captured.baseBranch &&
      existing.revision.baseSha === captured.baseSha &&
      existing.revision.headSha === captured.headSha
    ) {
      return existing;
    }
    const number = existing?.revision.ref.number ?? (all.at(-1)?.revision.ref.number ?? 0) + 1;
    const at = this.now().toISOString();
    const change = LocalChange.parse({
      ...data,
      revision: {
        ref: { backend: "local", projectId, number },
        generation: (existing?.revision.generation ?? 0) + 1,
        baseSha: captured.baseSha,
        headSha: captured.headSha,
      },
      baseBranch: captured.baseBranch,
      author: actor,
      createdAt: existing?.createdAt ?? at,
      updatedAt: at,
    });
    this.store.append([{ type: "local.change.published", sessionId: null, payload: { change } }]);
    return change;
  }

  review(
    revision: LocalChangeRevision,
    actor: LocalForgeActor,
    verdict: LocalChangeReview["verdict"],
    body: string,
  ): LocalChangeReview {
    assertLocalActor(this.db, revision.ref.projectId, actor);
    const change = this.get(revision.ref);
    if (!sameRevision(change.revision, revision)) {
      throw conflict("The reviewed revision is stale", "stale_change");
    }
    if (sameActor(change.author, actor)) {
      throw forbidden("A change cannot be reviewed by its author", "self_review");
    }
    const review = LocalChangeReview.parse({
      revision,
      reviewer: actor,
      verdict,
      body,
      createdAt: this.now().toISOString(),
    });
    this.store.append([{ type: "local.change.reviewed", sessionId: null, payload: { review } }]);
    return review;
  }

  reviews(ref: LocalChangeRef): LocalChangeReview[] {
    this.get(ref);
    return this.db
      .select({ payload: events.payload })
      .from(events)
      .where(
        and(
          eq(events.type, "local.change.reviewed"),
          sql`json_extract(${events.payload}, '$.review.revision.ref.projectId') = ${ref.projectId}`,
          sql`json_extract(${events.payload}, '$.review.revision.ref.number') = ${ref.number}`,
        ),
      )
      .orderBy(asc(events.seq))
      .all()
      .map((row) => LocalChangeReview.parse((row.payload as { review: unknown }).review));
  }

  /** Only the latest verdict per reviewer on this exact revision counts. */
  currentReviews(ref: LocalChangeRef): LocalChangeReview[] {
    const change = this.get(ref);
    const latest = new Map<string, LocalChangeReview>();
    for (const review of this.reviews(ref)) {
      if (!sameRevision(review.revision, change.revision)) continue;
      const key =
        review.reviewer.kind === "owner" ? "owner" : `session:${review.reviewer.sessionId}`;
      latest.set(key, review);
    }
    return [...latest.values()];
  }

  /** All requested rounds survive a restart and are counted, even if delivery was ambiguous. */
  revisionRequests(ref: LocalChangeRef): LocalRevisionRequest[] {
    this.get(ref);
    return this.db
      .select({ payload: events.payload })
      .from(events)
      .where(
        and(
          eq(events.type, "local.revision.requested"),
          sql`json_extract(${events.payload}, '$.request.revision.ref.projectId') = ${ref.projectId}`,
          sql`json_extract(${events.payload}, '$.request.revision.ref.number') = ${ref.number}`,
        ),
      )
      .orderBy(asc(events.seq))
      .all()
      .map((row) => LocalRevisionRequest.parse((row.payload as { request: unknown }).request));
  }

  pendingRevision(ref: LocalChangeRef): LocalRevisionRequest | undefined {
    const change = this.get(ref);
    return this.revisionRequests(ref).find((r) => sameRevision(r.revision, change.revision));
  }

  recordRevisionRequest(request: LocalRevisionRequest): void {
    const data = LocalRevisionRequest.parse(request);
    const change = this.get(data.revision.ref);
    if (
      !sameRevision(change.revision, data.revision) ||
      change.author.kind !== "session" ||
      change.author.sessionId !== data.builderSessionId ||
      this.pendingRevision(data.revision.ref)
    ) {
      throw conflict("Local revision request is stale or already recorded", "stale_change");
    }
    this.store.append([
      { type: "local.revision.requested", sessionId: null, payload: { request: data } },
    ]);
  }

  private assertIssue(projectId: string, number: number): void {
    const issue = this.issues.get({ backend: "local", projectId, number });
    if (issue.state !== "open") throw conflict("The issue is closed", "local_issue_closed");
  }

  private assertSessionBranch(sessionId: string, branch: string): void {
    const session = this.db.select().from(sessions).where(eq(sessions.id, sessionId)).get();
    if (!session || session.branch !== branch || !session.worktreePath) {
      throw forbidden("Publish only the session's own worktree branch", "wrong_change_branch");
    }
  }
}
