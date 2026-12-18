import { Link } from "@tanstack/react-router";
import { CalendarClock, ChevronDown, CircleCheck, Inbox, Radio } from "lucide-react";
import { useState } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { useUpcomingRuns } from "@/lib/automations";
import { ageShort, isActive, statusLabel, until } from "@/lib/format";
import { useSnapshot } from "@/lib/queries";
import { cn } from "@/lib/utils";
import { useViewport } from "@/lib/viewport";
import { useLayoutStore } from "@/stores/layout";

const groups = [
  { id: "needs", label: "Needs you", icon: Inbox },
  { id: "running", label: "In progress", icon: Radio },
  { id: "recent", label: "Completed", icon: CircleCheck },
  { id: "next", label: "Coming up", icon: CalendarClock },
] as const;
type Group = (typeof groups)[number]["id"];
const row =
  "flex min-h-11 min-w-0 items-center justify-between gap-3 rounded-lg px-3 py-2 text-[13px] hover:bg-accent focus-visible:bg-accent";
function Detail({ title, summary, meta }: { title: string; summary: string; meta: string }) {
  return (
    <>
      <div className="min-w-0">
        <div className="truncate font-medium">{title}</div>
        <div className="truncate text-xs text-muted-foreground">{summary}</div>
      </div>
      <span className="shrink-0 text-xs text-muted-foreground">{meta}</span>
    </>
  );
}

/** A single expanded section keeps the chat and composer in reach on small screens. */
export function WorkOverview() {
  const { data } = useSnapshot();
  const upcoming = useUpcomingRuns();
  const [active, setActive] = useState<Group | null>(null);
  const focus = useLayoutStore((s) => s.focusMode);
  const { drawerNav } = useViewport();
  if (focus && !drawerNav) return null;
  if (!data) return <Skeleton className="mx-auto my-2 h-10 w-4/5" />;
  const projects = new Map(data.projects.map((p) => [p.id, p.name]));
  const project = (id: string | null) => (id ? (projects.get(id) ?? "Project") : "Workspace");
  const needs = data.inbox
    .filter((i) => i.status === "open")
    .sort((a, b) => Number(b.priority === "high") - Number(a.priority === "high"));
  const sessions = data.sessions.filter((s) => s.role === "agent" && !s.archivedAt);
  const running = sessions.filter((s) => isActive(s.status) && s.status !== "waiting");
  const recent = sessions
    .filter((s) => s.status === "completed")
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
    .slice(0, 5);
  const next = upcoming.data?.filter((r) => !r.skipped) ?? [];
  if (!data.projects.length && !needs.length && !running.length && !next.length) return null;
  const counts = {
    needs: needs.length,
    running: running.length,
    recent: recent.length,
    next: next.length,
  };
  const messages = {
    needs: "Your inbox is clear.",
    running: "No agents are working right now.",
    recent: "Finished sessions will appear here.",
    next: upcoming.isLoading
      ? "Loading the schedule…"
      : upcoming.isError
        ? "Couldn't load the schedule."
        : "No upcoming runs.",
  };
  return (
    <section aria-label="Workspace overview" className="@container shrink-0 border-b bg-muted/15">
      <div className="mx-auto grid max-w-[48rem] grid-cols-2 gap-1 px-3 py-2 @[32rem]:grid-cols-4">
        {groups.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            onClick={() => setActive(active === id ? null : id)}
            aria-expanded={active === id}
            className={cn(
              "flex min-h-9 items-center gap-2 rounded-lg px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground pointer-coarse:min-h-11",
              active === id && "bg-accent text-foreground",
              id === "needs" && counts.needs > 0 && "text-status-waiting",
            )}
          >
            <Icon className="size-4" />
            {label}
            <span className="ml-auto tabular-nums">
              {id === "next" && !upcoming.data ? "–" : counts[id]}
            </span>
            <ChevronDown
              className={cn(
                "size-3 shrink-0 motion-safe:transition-transform",
                active === id && "rotate-180",
              )}
            />
          </button>
        ))}
      </div>
      {active && (
        <div
          key={active}
          className="workspace-enter mx-auto max-h-[26dvh] max-w-[48rem] overflow-y-auto px-3 pb-2 scroll-thin"
        >
          {!counts[active] && (
            <p className="px-3 py-2 text-sm text-muted-foreground">{messages[active]}</p>
          )}
          {active === "needs" &&
            needs.map((i) => (
              <Link className={row} key={i.id} to="/inbox" search={{ item: i.id }}>
                <Detail
                  title={i.title}
                  summary={project(i.projectId)}
                  meta={ageShort(i.createdAt)}
                />
              </Link>
            ))}
          {(active === "running" || active === "recent") &&
            (active === "running" ? running : recent).map((s) => (
              <Link
                key={s.id}
                className={row}
                to="/sessions/$sessionId"
                params={{ sessionId: s.id }}
              >
                <Detail
                  title={s.title ?? s.purpose}
                  summary={[project(s.projectId), s.progress?.text, s.pr && `PR #${s.pr.number}`]
                    .filter(Boolean)
                    .join(" · ")}
                  meta={active === "recent" ? ageShort(s.updatedAt) : statusLabel[s.status]}
                />
              </Link>
            ))}
          {active === "next" &&
            next.map((r) =>
              r.projectId ? (
                <Link
                  key={[r.projectId, r.automationId, r.at].join("/")}
                  className={row}
                  to="/projects/$projectId/automations/$automationId"
                  params={{ projectId: r.projectId, automationId: r.automationId }}
                >
                  <Detail title={r.name} summary={project(r.projectId)} meta={until(r.at)} />
                </Link>
              ) : (
                <div key={r.automationId + r.at} className={row}>
                  <Detail title={r.name} summary="Workspace" meta={until(r.at)} />
                </div>
              ),
            )}
        </div>
      )}
    </section>
  );
}
