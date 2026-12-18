import { randomUUID } from "node:crypto";
import {
  type LocalForgeActor,
  LocalIssue,
  LocalIssueComment,
  LocalIssueDraft,
  LocalIssuePatch,
  type LocalIssueRef,
} from "@codeden/contracts";
import { and, asc, eq, sql } from "drizzle-orm";
import type { Db } from "../../db/client";
import { events, sessions } from "../../db/schema";
import type { EventStore } from "../../events/store";
import { forbidden, notFound } from "../errors";
import { assertLocalActor, localProject } from "./local-access";

/**
 * Native issue ledger. The existing SQLite event log is the durable source of truth.
 * Read the latest state for each issue on demand for now; add indexed projections before
 * enabling the factory loop. No GitHub service, network request, or synthetic URL.
 * Mutations are synchronous within the single server's event store.
 */
export class LocalIssues {
  constructor(
    private readonly db: Db,
    private readonly store: EventStore,
    private readonly now: () => Date = () => new Date(),
  ) {}

  list(projectId: string): LocalIssue[] {
    localProject(this.db, projectId, false);
    const rows = this.db
      .select({ payload: events.payload })
      .from(events)
      .where(
        and(
          eq(events.type, "local.issue.updated"),
          sql`json_extract(${events.payload}, '$.issue.ref.projectId') = ${projectId}`,
        ),
      )
      .orderBy(asc(events.seq))
      .all();
    const latest = new Map<number, LocalIssue>();
    for (const row of rows) {
      const issue = LocalIssue.parse((row.payload as { issue: unknown }).issue);
      latest.set(issue.ref.number, issue);
    }
    return [...latest.values()].sort((a, b) => a.ref.number - b.ref.number);
  }

  get(ref: LocalIssueRef): LocalIssue {
    const issue = this.list(ref.projectId).find((candidate) => candidate.ref.number === ref.number);
    if (!issue) throw notFound("Local issue not found", "local_issue_not_found");
    return issue;
  }

  create(projectId: string, draft: LocalIssueDraft, actor: LocalForgeActor): LocalIssue {
    return this.createIssue(projectId, draft, actor);
  }

  /** Only the PM tool may call this, after the server verifies its user-led turn. */
  createForOwnerRequest(projectId: string, draft: LocalIssueDraft, sessionId: string): LocalIssue {
    const actor = { kind: "session", sessionId } as const;
    assertLocalActor(this.db, projectId, actor);
    const session = this.db.select().from(sessions).where(eq(sessions.id, sessionId)).get();
    if (session?.role !== "pm" || session.archivedAt) {
      throw forbidden("An authenticated project PM is required", "local_issue_role");
    }
    return this.createIssue(projectId, draft, actor, true);
  }

  private createIssue(
    projectId: string,
    draft: LocalIssueDraft,
    actor: LocalForgeActor,
    ownerRequested?: true,
  ): LocalIssue {
    assertLocalActor(this.db, projectId, actor);
    const data = LocalIssueDraft.parse(draft);
    const all = this.list(projectId);
    const number = (all.at(-1)?.ref.number ?? 0) + 1;
    const at = this.now().toISOString();
    const issue = LocalIssue.parse({
      ...data,
      labels: [...new Set(data.labels)],
      ref: { backend: "local", projectId, number },
      state: "open",
      author: actor,
      ...(ownerRequested ? { ownerRequested } : {}),
      createdAt: at,
      updatedAt: at,
    });
    this.save(issue, actor);
    return issue;
  }

  update(ref: LocalIssueRef, patch: LocalIssuePatch, actor: LocalForgeActor): LocalIssue {
    assertLocalActor(this.db, ref.projectId, actor);
    const before = this.get(ref);
    const changes = LocalIssuePatch.parse(patch);
    const issue = LocalIssue.parse({
      ...before,
      ...changes,
      // Session edits cannot inherit the authorization of the original user request.
      ownerRequested: actor.kind === "owner" ? before.ownerRequested : undefined,
      labels: changes.labels === undefined ? before.labels : [...new Set(changes.labels)],
      updatedAt: this.now().toISOString(),
    });
    this.save(issue, actor);
    return issue;
  }

  comment(ref: LocalIssueRef, body: string, actor: LocalForgeActor): LocalIssueComment {
    assertLocalActor(this.db, ref.projectId, actor);
    const issue = this.get(ref);
    const comment = LocalIssueComment.parse({
      id: randomUUID(),
      issue: issue.ref,
      author: actor,
      body,
      createdAt: this.now().toISOString(),
    });
    this.store.append([{ type: "local.issue.commented", sessionId: null, payload: { comment } }]);
    return comment;
  }

  comments(ref: LocalIssueRef): LocalIssueComment[] {
    this.get(ref);
    return this.db
      .select({ payload: events.payload })
      .from(events)
      .where(
        and(
          eq(events.type, "local.issue.commented"),
          sql`json_extract(${events.payload}, '$.comment.issue.projectId') = ${ref.projectId}`,
          sql`json_extract(${events.payload}, '$.comment.issue.number') = ${ref.number}`,
        ),
      )
      .orderBy(asc(events.seq))
      .all()
      .map((row) => LocalIssueComment.parse((row.payload as { comment: unknown }).comment));
  }

  private save(issue: LocalIssue, actor: LocalForgeActor): void {
    this.store.append([
      { type: "local.issue.updated", sessionId: null, payload: { issue, actor } },
    ]);
  }
}
