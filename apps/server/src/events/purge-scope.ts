import type { ProjectPurgeScope, RawEventEnvelope } from "@codeden/contracts";

type Entry = Pick<RawEventEnvelope, "type" | "payload" | "sessionId">;

function field(value: unknown, ...keys: string[]): unknown {
  let current = value;
  for (const key of keys) {
    if (!current || typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

function member(ids: readonly string[], value: unknown): boolean {
  return typeof value === "string" && ids.includes(value);
}

/**
 * Explicit ownership, not a search of transcript text or arbitrary JSON values.
 * Mixed ordering/notice events are rewritten only at the identity-array boundary.
 * Used both for the deliberate log erasure and for late event admission.
 */
export function filterPurgedEvent<T extends Entry>(event: T, scope: ProjectPurgeScope): T | null {
  const { type, payload, sessionId } = event;
  if (type === "project.purge.updated") return event;
  if (member(scope.sessionIds, sessionId)) return null;
  const project = (value: unknown) => value === scope.projectId;
  const session = (value: unknown) => member(scope.sessionIds, value);
  const automation = (value: unknown) => member(scope.automationIds, value);
  const runner = (value: unknown) => member(scope.runnerIds, value);
  const notice = (value: unknown) => member(scope.noticeIds, value);
  const owned = (value: unknown) =>
    project(field(value, "projectId")) || session(field(value, "sessionId"));
  const value = (...keys: string[]) => field(payload, ...keys);
  const entity = (key: string) => owned(value(key));

  switch (type) {
    case "project.created":
    case "project.updated":
      return project(value("project", "id")) ? null : event;
    case "project.notes.updated":
    case "project.archived":
      return project(value("projectId")) ? null : event;
    case "projects.reordered":
    case "notice.delivered":
    case "notice.returned": {
      const key = type === "projects.reordered" ? "projectIds" : "noticeIds";
      const ids = value(key);
      if (!Array.isArray(ids)) return event;
      const kept = ids.filter((id) => !(key === "projectIds" ? project(id) : notice(id)));
      if (kept.length === ids.length) return event;
      if (kept.length === 0) return null;
      return { ...event, payload: { ...(payload as object), [key]: kept } };
    }
    case "session.created":
    case "session.updated":
      return entity("session") || session(value("session", "id")) ? null : event;
    case "session.setup":
    case "message.dequeued":
    case "message.edited":
      return owned(payload) ? null : event;
    case "message.queued":
      return entity("message") ? null : event;
    case "checkpoint.created":
      return entity("checkpoint") ? null : event;
    case "inbox.created":
    case "inbox.updated":
      return entity("item") ? null : event;
    case "artifact.created":
      return entity("artifact") ? null : event;
    case "automation.saved":
      return automation(value("automation", "id")) ||
        project(value("automation", "target", "projectId"))
        ? null
        : event;
    case "automation.deleted":
      return automation(value("automationId")) ? null : event;
    case "automation.updated":
      return owned(payload) || automation(value("automationId")) ? null : event;
    case "automation_run.updated":
      return entity("run") || automation(value("run", "automationId")) ? null : event;
    case "notice.created":
      return entity("notice") || notice(value("notice", "id")) ? null : event;
    case "conflict.created":
      return entity("conflict") ? null : event;
    case "runner.registered":
      return entity("runner") || runner(value("runner", "id")) ? null : event;
    case "runner.deleted":
    case "runner.connected":
    case "runner.disconnected":
    case "runner.draining":
      return runner(value("id")) ? null : event;
    case "github.synced":
      return owned(payload) ? null : event;
    case "issue.opened":
    case "issue.updated":
    case "issue.labeled":
    case "issue.commented":
      return entity("issue") ? null : event;
    case "pr.opened":
    case "pr.updated":
    case "pr.review_requested":
    case "pr.checks_passed":
    case "pr.checks_failed":
    case "pr.merged":
    case "pr.closed":
    case "review.submitted":
      return entity("pr") || owned(payload) ? null : event;
    case "local.issue.updated":
      return project(value("issue", "ref", "projectId")) ? null : event;
    case "local.issue.commented":
      return project(value("comment", "issue", "projectId")) ? null : event;
    case "local.change.published":
    case "local.change.reviewed":
    case "local.revision.requested":
    case "local.checks.updated":
    case "local.merge.updated": {
      const key =
        type === "local.change.published"
          ? "change"
          : type === "local.change.reviewed"
            ? "review"
            : type === "local.revision.requested"
              ? "request"
              : type === "local.checks.updated"
                ? "run"
                : "attempt";
      return project(value(key, "revision", "ref", "projectId")) ? null : event;
    }
    case "factory.loop.updated":
      return entity("loop") ? null : event;
    case "factory.item.updated":
      return entity("item") ? null : event;
    case "factory.digest.created":
      return entity("digest") ? null : event;
    case "factory.lesson.updated":
      return entity("lesson") ? null : event;
    default:
      return event;
  }
}
