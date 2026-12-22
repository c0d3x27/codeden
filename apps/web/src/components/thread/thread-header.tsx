import type { ForkOrigin, Session } from "@codeden/contracts";
import { useMutation } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  Archive,
  ArchiveRestore,
  ArrowRightLeft,
  Bot,
  ClipboardCopy,
  Copy,
  FileDown,
  GitBranch,
  GitFork,
  HardDrive,
  Maximize2,
  MoreHorizontal,
  PanelRight,
  RotateCcw,
  ScanSearch,
  Square,
  SquareTerminal,
  Workflow,
  X,
} from "lucide-react";
import { memo } from "react";
import { toast } from "sonner";
import { StatusDot } from "@/components/common/status-dot";
import { ReadOnlyBadge } from "@/components/orchestration/role-badge";
import { useStartFresh } from "@/components/orchestration/start-fresh";
import { MobileNavButton } from "@/components/shell/mobile-nav";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { SessionContextChip } from "@/components/usage/context-chip";
import { SessionCostChip } from "@/components/usage/session-cost";
import { useClient } from "@/lib/api";
import { copyWithFeedback } from "@/lib/copy";
import { forkOriginLabel, isHandoff, isReview } from "@/lib/fork-origin";
import { statusLabel, statusTone } from "@/lib/format";
import { useProject, useSession } from "@/lib/queries";
import { MARKDOWN_HINT, useSessionActions } from "@/lib/session-actions";
import { hasRightPanel } from "@/lib/session-workspace";
import { formatCombo, shortcut } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";
import { useViewport } from "@/lib/viewport";
import { getDraft, newSessionDraftKey, useComposerStore } from "@/stores/composer";
import { useLayoutStore } from "@/stores/layout";
import { SessionGithubBadges } from "./session-github-badges";

function Chip({
  icon,
  children,
  title,
  className,
}: {
  icon: React.ReactNode;
  children: React.ReactNode;
  title?: string;
  className?: string;
}) {
  return (
    <span
      title={title}
      className={cn(
        "inline-flex h-6 max-w-44 items-center gap-1.5 rounded-md border border-border/80 px-2 text-2xs text-muted-foreground [&_svg]:size-3",
        className,
      )}
    >
      {icon}
      <span className="truncate font-mono">{children}</span>
    </span>
  );
}

/** Where a forked, handed-off or reviewing session came from, linking to the source session. */
function ForkedFromChip({ origin, className }: { origin: ForkOrigin; className?: string }) {
  const source = useSession(origin.sessionId);
  const title = source ? (source.title ?? source.purpose) : "another session";
  const label = forkOriginLabel(origin);
  return (
    <Link
      to="/sessions/$sessionId"
      params={{ sessionId: origin.sessionId }}
      title={`${label.from} ${title}`}
      className={cn(
        "inline-flex h-6 max-w-44 items-center gap-1.5 rounded-md border border-border/80 px-2 text-2xs text-muted-foreground hover:border-primary/40 hover:text-foreground [&_svg]:size-3",
        className,
      )}
    >
      {isReview(origin) ? <ScanSearch /> : isHandoff(origin) ? <ArrowRightLeft /> : <GitFork />}
      <span className="truncate">
        {label.chip} {title}
      </span>
    </Link>
  );
}

/**
 * Top bar of a thread: title, status, branch, cost and icon actions with tooltips. The status
 * is spelled out only when it needs you (waiting, failed) or the session is archived; the dot
 * says the rest, with the word in its tooltip. The worktree and the rest of the session's
 * facts are in Session details. The model and the permission level live under the message box
 * (the composer), not here, so they aren't shown twice.
 */
export const ThreadHeader = memo(function ThreadHeader({
  session,
  running,
}: {
  session: Session;
  running: boolean;
}) {
  const client = useClient();
  const workspace = useMutation({
    mutationFn: (action: "finish" | "restore" | "wake" | "pin" | "unpin") =>
      client.workspaceAction({ sessionId: session.workspace?.owner ?? session.id, action }),
    onSuccess: (r) => (r.ok ? toast.success(r.message) : toast.error(r.message)),
    onError: (e) => toast.error(e.message),
  });
  const hasWorkspace = !!(session.workspace || session.worktreePath);
  const storageLabel = session.workspace?.dormant
    ? "On demand"
    : session.workspace?.paused
      ? "Paused"
      : session.worktreeRemovedAt
        ? "Released"
        : session.workspace?.pinned
          ? "Pinned"
          : session.status === "running"
            ? "Running"
            : "On disk";
  const project = useProject(session.projectId);
  const layout = useLayoutStore();
  const { sheetPanels, phone } = useViewport();
  const panelOpen = sheetPanels ? layout.rightSheetOpen : !layout.focusMode && layout.rightOpen;
  const stop = useMutation({
    mutationFn: () => client.interrupt(session.id),
    onSuccess: () => toast("Turn stopped"),
  });
  // Stop, archive and unarchive are shared with the sidebar's session row menu.
  const actions = useSessionActions(session);
  // The orchestrator and the PMs start over instead of being archived (§8.1).
  const fresh = useStartFresh(session, running);

  const tone = statusTone[session.status];
  const loud = tone === "waiting" || tone === "failed" || Boolean(session.archivedAt);
  const title =
    session.role === "orchestrator"
      ? "Orchestrator"
      : session.role === "pm"
        ? "Project manager"
        : (session.title ?? session.purpose);

  return (
    <header className="@container flex h-[var(--page-bar)] shrink-0 items-center gap-2 border-b border-border px-3 sm:px-5">
      <MobileNavButton />
      {session.role === "agent" ? (
        <span title={statusLabel[session.status]} className="flex">
          <StatusDot status={session.status} />
        </span>
      ) : (
        <Bot data-role={session.role} className="size-4 shrink-0 text-primary" aria-hidden />
      )}
      <div className="flex min-w-0 shrink items-baseline gap-2 overflow-hidden sm:min-w-[10rem]">
        {project && session.role !== "orchestrator" && (
          <Link
            to="/projects/$projectId"
            params={{ projectId: project.id }}
            className="hidden shrink-0 text-[13px] text-muted-foreground hover:text-foreground @[48rem]:inline"
          >
            {project.name} <span className="text-muted-foreground/50">/</span>
          </Link>
        )}
        <h1
          title={title}
          className="min-w-0 truncate text-[15px] @[34rem]:text-base font-semibold tracking-tight"
        >
          {title}
        </h1>
        {loud && (
          <span
            className={cn(
              "shrink-0 text-2xs",
              tone === "waiting"
                ? "text-status-waiting"
                : tone === "failed"
                  ? "text-status-failed"
                  : "text-muted-foreground",
            )}
          >
            {session.archivedAt ? "Archived" : statusLabel[session.status]}
          </span>
        )}
      </div>

      <div className="ml-1 hidden min-w-0 shrink items-center gap-1.5 overflow-hidden @[36rem]:flex">
        {session.workspace?.waiting && (
          <Link
            to="/settings/$section"
            params={{ section: "storage" }}
            className="truncate text-xs text-amber-600"
            title={session.workspace.waiting.reason}
          >
            {session.workspace.waiting.reason}
          </Link>
        )}
        {hasWorkspace && (
          <Link
            className="shrink-0 rounded-full border px-2 py-1 text-2xs text-muted-foreground hover:bg-accent"
            to="/settings/$section"
            params={{ section: "storage" }}
          >
            {session.workspace?.backend ?? "local"} · {storageLabel}
          </Link>
        )}
        {session.branch && (
          <Chip
            className="hidden @[54rem]:inline-flex"
            icon={<GitBranch />}
            title={`Base: ${session.baseBranch ?? "main"}`}
          >
            {session.branch}
          </Chip>
        )}
        {session.forkedFrom && (
          <ForkedFromChip origin={session.forkedFrom} className="hidden @[48rem]:inline-flex" />
        )}
        <SessionCostChip sessionId={session.id} className="hidden @[40rem]:inline-flex" />
        <SessionContextChip session={session} />
        {/* Agents show their model and permissions under the message box; the PM and the
            orchestrator have no permission picker there, so their read-only badge stays. */}
        {session.role !== "agent" && <ReadOnlyBadge />}
        <SessionGithubBadges session={session} className="hidden @[44rem]:inline-flex" />
      </div>

      <div className="ml-auto flex shrink-0 items-center gap-0.5">
        {running && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                size="icon-sm"
                variant="ghost"
                className="text-muted-foreground hover:text-status-failed"
                onClick={() => stop.mutate()}
                disabled={stop.isPending}
                aria-label="Stop turn"
              >
                <Square className="size-3 fill-current" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              Stop the turn · {formatCombo(shortcut("stop").combo)} or{" "}
              {formatCombo(shortcut("stopEsc").combo)}
            </TooltipContent>
          </Tooltip>
        )}
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              className={cn(
                "text-muted-foreground",
                !layout.focusMode && layout.drawerOpen && "bg-accent text-foreground",
                // Phones use the panel's Terminal tab instead of the bottom drawer.
                phone && "hidden",
              )}
              onClick={() => layout.toggleDrawer()}
              aria-label="Toggle terminal"
            >
              <SquareTerminal />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Terminal · Ctrl J</TooltipContent>
        </Tooltip>
        {hasRightPanel(session) && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                className={cn("text-muted-foreground", panelOpen && "bg-accent text-foreground")}
                onClick={() => layout.toggleRight(!panelOpen)}
                aria-label="Toggle right panel"
              >
                <PanelRight />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Right panel · Ctrl \</TooltipContent>
          </Tooltip>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              className="text-muted-foreground"
              aria-label="More"
            >
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-60">
            {!phone && (
              <DropdownMenuItem onSelect={layout.toggleFocus}>
                <Maximize2 />
                {layout.focusMode ? "Exit focus mode" : "Focus mode"}
                <span className="ml-auto text-xs text-muted-foreground">Alt Shift F</span>
              </DropdownMenuItem>
            )}
            {session.branch && (
              <DropdownMenuItem
                onSelect={() => void copyWithFeedback(session.branch ?? "", "Branch copied")}
              >
                <Copy /> Copy branch name
              </DropdownMenuItem>
            )}
            {session.projectId && session.pr?.state === "merged" && (
              <DropdownMenuItem asChild>
                <Link
                  to="/projects/$projectId/new"
                  params={{ projectId: session.projectId }}
                  onClick={() => {
                    if (!session.projectId) return;
                    const key = newSessionDraftKey(session.projectId),
                      store = useComposerStore.getState(),
                      current = getDraft(store, key).text;
                    store.setText(
                      key,
                      (current ? `${current}\n` : "") +
                        "Follow up on " +
                        (session.title ?? session.purpose) +
                        " (" +
                        session.pr?.url +
                        ", session " +
                        session.id +
                        "). ",
                    );
                    store.focus();
                  }}
                >
                  <GitFork />
                  Continue from latest {project?.defaultBranch ?? "main"}
                </Link>
              </DropdownMenuItem>
            )}
            {hasWorkspace && (
              <>
                <DropdownMenuItem asChild>
                  <Link to="/settings/$section" params={{ section: "storage" }}>
                    <HardDrive />
                    Storage & runners
                  </Link>
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled={workspace.isPending}
                  onSelect={() => workspace.mutate(session.workspace?.pinned ? "unpin" : "pin")}
                >
                  {session.workspace?.pinned ? "Unpin" : "Pin"} workspace
                </DropdownMenuItem>
                {session.workspace?.paused ? (
                  <DropdownMenuItem onSelect={() => workspace.mutate("wake")}>
                    Resume runner
                  </DropdownMenuItem>
                ) : session.worktreeRemovedAt ? (
                  <DropdownMenuItem onSelect={() => workspace.mutate("restore")}>
                    Restore checkout
                  </DropdownMenuItem>
                ) : (
                  session.worktreePath && (
                    <DropdownMenuItem
                      disabled={workspace.isPending || session.workspace?.pinned}
                      onSelect={() => workspace.mutate("finish")}
                    >
                      Finish and release
                    </DropdownMenuItem>
                  )
                )}
                <DropdownMenuSeparator />
              </>
            )}
            <DropdownMenuItem onSelect={actions.copyMarkdown}>
              <ClipboardCopy />
              <span className="flex min-w-0 flex-col">
                Copy as Markdown
                <span className="text-2xs text-muted-foreground">{MARKDOWN_HINT}</span>
              </span>
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={actions.downloadMarkdown}>
              <FileDown />
              <span className="flex min-w-0 flex-col">
                Download as Markdown
                <span className="text-2xs text-muted-foreground">{MARKDOWN_HINT}</span>
              </span>
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => layout.openRightTab("details")}>
              <Bot /> Session details
            </DropdownMenuItem>
            {actions.canFork && (
              <DropdownMenuItem
                disabled={actions.forkBlocked !== null}
                title={actions.forkBlocked ?? undefined}
                onSelect={actions.fork}
              >
                <GitFork />
                <span className="flex min-w-0 flex-col">
                  Fork session
                  <span className="text-2xs text-muted-foreground">
                    {actions.forkBlocked ?? "Try another approach in a new worktree"}
                  </span>
                </span>
              </DropdownMenuItem>
            )}
            {actions.canHandoff && (
              <DropdownMenuItem
                disabled={actions.handoffBlocked !== null}
                title={actions.handoffBlocked ?? undefined}
                onSelect={() => actions.handoff()}
              >
                <ArrowRightLeft />
                <span className="flex min-w-0 flex-col">
                  Hand off…
                  <span className="text-2xs text-muted-foreground">
                    {actions.handoffBlocked ?? "Continue in a new session, on any provider"}
                  </span>
                </span>
              </DropdownMenuItem>
            )}
            {actions.canReview && (
              <DropdownMenuItem
                disabled={actions.reviewBlocked !== null}
                title={actions.reviewBlocked ?? undefined}
                onSelect={() => actions.review()}
              >
                <ScanSearch />
                <span className="flex min-w-0 flex-col">
                  Review with another agent…
                  <span className="text-2xs text-muted-foreground">
                    {actions.reviewBlocked ?? "A read-only second opinion on its changes"}
                  </span>
                </span>
              </DropdownMenuItem>
            )}
            {actions.canMakeAutomation && (
              <DropdownMenuItem onSelect={actions.makeAutomation}>
                <Workflow /> Make an automation…
              </DropdownMenuItem>
            )}
            {fresh.available && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  disabled={fresh.blocked !== null}
                  title={fresh.blocked ?? undefined}
                  onSelect={fresh.open}
                >
                  <RotateCcw />
                  <span className="flex min-w-0 flex-col">
                    Start fresh…
                    <span className="text-2xs text-muted-foreground">
                      {fresh.blocked ?? "Archive this conversation and begin a new one"}
                    </span>
                  </span>
                </DropdownMenuItem>
              </>
            )}
            {session.role === "agent" && (
              <>
                <DropdownMenuSeparator />
                {actions.archived ? (
                  <DropdownMenuItem onSelect={actions.unarchive}>
                    <ArchiveRestore /> Unarchive
                  </DropdownMenuItem>
                ) : (
                  <DropdownMenuItem onSelect={actions.archive}>
                    <Archive /> Archive session
                  </DropdownMenuItem>
                )}
                {/* Only while a turn runs or a question is open, like the sidebar's row menu:
                    stopping a finished session would overwrite its outcome. */}
                {actions.canStop && (
                  <DropdownMenuItem variant="destructive" onSelect={actions.stop}>
                    <X /> Stop session
                  </DropdownMenuItem>
                )}
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
        {fresh.dialog}
      </div>
    </header>
  );
});
