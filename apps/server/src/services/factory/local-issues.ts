import { randomUUID } from "node:crypto";
import {
  type FactoryLoop,
  type LocalForgeActor,
  LocalIssue,
  LocalIssueComment,
  LocalIssueDraft,
  LocalIssuePatch,
  type LocalIssueRef,
  LocalIssueReplacementRequest,
  type LocalScoutRound,
} from "@codeden/contracts";
import { and, asc, eq, sql } from "drizzle-orm";
import type { Db } from "../../db/client";
import { events, sessions } from "../../db/schema";
import type { EventStore } from "../../events/store";
import { conflict, forbidden, notFound } from "../errors";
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
    if (before.supersededBy && changes.state === "open") {
      throw conflict("A superseded issue cannot be reopened", "local_issue_superseded");
    }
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

  /** The controller holds the stopped-project fence; both issues and the reason are atomic. */
  replace(ref: LocalIssueRef, request: LocalIssueReplacementRequest) {
    const actor = { kind: "owner" } as const;
    assertLocalActor(this.db, ref.projectId, actor);
    const data = LocalIssueReplacementRequest.parse(request);
    const before = this.get(ref);
    if (
      before.state !== "open" ||
      before.supersededBy ||
      before.updatedAt !== data.expectedUpdatedAt
    ) {
      throw conflict("Issue changed or is already closed", "stale_local_issue");
    }
    const number = (this.list(ref.projectId).at(-1)?.ref.number ?? 0) + 1;
    const at = this.now().toISOString();
    const previous = LocalIssue.parse({
      ...before,
      state: "closed",
      supersededBy: number,
      updatedAt: at,
    });
    const replacement = LocalIssue.parse({
      ...LocalIssueDraft.parse(before),
      ref: { ...ref, number },
      author: actor,
      state: "open",
      replaces: ref.number,
      createdAt: at,
      updatedAt: at,
    });
    const comment = LocalIssueComment.parse({
      id: randomUUID(),
      issue: ref,
      author: actor,
      body: `Replaced by local issue #${number}: ${data.reason}`,
      createdAt: at,
    });
    this.store.append([
      { type: "local.issue.updated", sessionId: null, payload: { issue: previous, actor } },
      { type: "local.issue.updated", sessionId: null, payload: { issue: replacement, actor } },
      { type: "local.issue.commented", sessionId: null, payload: { comment } },
    ]);
    return { previous, replacement };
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

  /** Commit the verified report and its new issues together, so restart cannot file twice. */
  finishScout(loop: FactoryLoop, round: LocalScoutRound, sessionId: string): void {
    const actor = { kind: "session", sessionId } as const;
    assertLocalActor(this.db, loop.projectId, actor);
    const all = this.list(loop.projectId);
    const titleKey = (title: string) => title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
    const titles = new Set(all.map((issue) => titleKey(issue.title)));
    const evidence = new Set(
      all.flatMap((issue) =>
        issue.discovery ? [JSON.stringify([issue.discovery.path, issue.discovery.excerpt])] : [],
      ),
    );
    let number = all.at(-1)?.ref.number ?? 0;
    const at = this.now().toISOString();
    const issues: LocalIssue[] = [];
    for (const finding of round.report?.findings ?? []) {
      const key = JSON.stringify([finding.path, finding.excerpt]);
      const title = titleKey(finding.title);
      if (!title || titles.has(title) || evidence.has(key)) continue;
      if (issues.length >= loop.tuning.maxIssuesPerRound) break;
      titles.add(title);
      evidence.add(key);
      issues.push(
        LocalIssue.parse({
          ref: { backend: "local", projectId: loop.projectId, number: ++number },
          title: finding.title,
          body: [
            finding.summary,
            `Source: ${finding.path} at ${round.baseSha}`,
            finding.excerpt,
            "Acceptance criteria:",
            ...finding.acceptanceCriteria.map((criterion) => `- ${criterion}`),
          ].join("\n\n"),
          labels: ["local-discovery"],
          author: actor,
          state: "open",
          createdAt: at,
          updatedAt: at,
          discovery: {
            roundId: round.id,
            baseSha: round.baseSha,
            path: finding.path,
            excerpt: finding.excerpt,
          },
        }),
      );
    }
    const completed: LocalScoutRound = {
      ...round,
      state: "completed",
      finishedAt: at,
      filed: issues.length,
      detail: issues.length ? "Verified local findings filed" : "No new verified findings",
    };
    this.store.append([
      ...issues.map((issue) => ({
        type: "local.issue.updated" as const,
        sessionId: null,
        payload: { issue, actor },
      })),
      {
        type: "factory.loop.updated",
        sessionId: null,
        payload: {
          loop: { ...loop, localScout: completed, state: "idle", updatedAt: at },
        },
      },
    ]);
  }

  private save(issue: LocalIssue, actor: LocalForgeActor): void {
    this.store.append([
      { type: "local.issue.updated", sessionId: null, payload: { issue, actor } },
    ]);
  }
}
