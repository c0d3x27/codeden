import { type FactoryStatus, isFactorySession, type Session } from "@codeden/contracts";
import { Link } from "@tanstack/react-router";
import { Activity } from "lucide-react";
import { isActive } from "@/lib/format";
import type { ViewPipeline } from "./stages";

/**
 * The project's running agent sessions the factory doesn't own: the PM's, yours, automations'.
 * Factory sessions are those its loop started and those its items point at.
 */
export function outsideSessions(
  sessions: readonly Session[],
  projectId: string,
  owned: ReadonlySet<string>,
): Session[] {
  return sessions.filter(
    (s) =>
      s.projectId === projectId &&
      s.role === "agent" &&
      isActive(s.status) &&
      !owned.has(s.id) &&
      !isFactorySession(s),
  );
}

/** Whether the pipeline has a card in a lane where work moves: Building, Reviewing, Merge queue. */
function hasActiveCards(pipeline: ViewPipeline): boolean {
  const { building, reviewing, merge } = pipeline.stages;
  return building.length + reviewing.length + merge.length > 0;
}

/**
 * One line above the board when the factory has nothing in progress but other agent sessions
 * run in the project, so an empty pipeline doesn't read as an idle project. Links to the
 * project page, whose Now list shows them.
 */
export function OutsideWork({
  f,
  pipeline,
  count,
}: {
  f: FactoryStatus;
  pipeline: ViewPipeline;
  count: number;
}) {
  if (count === 0 || hasActiveCards(pipeline)) return null;
  return (
    <p
      className="flex items-center gap-1.5 px-1 text-2xs text-muted-foreground"
      data-testid="factory-view-outside-work"
    >
      <Activity className="size-3 shrink-0" aria-hidden />
      <span>
        No factory work in progress · {count} other {count === 1 ? "session" : "sessions"} running
        in this project ·{" "}
        <Link
          to="/projects/$projectId"
          params={{ projectId: f.projectId }}
          className="text-primary hover:underline"
        >
          View project
        </Link>
      </span>
    </p>
  );
}
