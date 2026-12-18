import type { FactoryPreview, PreviewAction } from "@codeden/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowUpRight,
  GitBranch,
  LoaderCircle,
  MonitorPlay,
  Play,
  RotateCw,
  Square,
} from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { useClient } from "@/lib/api";
import { platform } from "@/lib/platform";

const label: Record<FactoryPreview["phase"], string> = {
  idle: "Stopped",
  syncing: "Syncing with GitHub",
  ready: "Ready to start",
  installing: "Setting up",
  starting: "Starting server",
  running: "Running",
  failed: "Stopped",
};

/** The same project process on the board, floor and project page. Closing the
 * dialog leaves the app running. Output stays out of snapshots and storage. */
export function AppPreviewButton({
  projectId,
  compact = false,
}: {
  projectId: string;
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const client = useClient();
  const cache = useQueryClient();
  const queryKey = ["local-preview", projectId];
  const status = useQuery({
    queryKey,
    queryFn: () => client.factory.preview(projectId),
    gcTime: 0,
    refetchInterval: open ? 1250 : 15_000,
  });
  const action = useMutation({
    mutationFn: (req: PreviewAction) => client.factory.preview(projectId, req),
    onSuccess: (data) => cache.setQueryData(queryKey, data),
  });
  const state = status.data;
  const busy = state && ["syncing", "installing", "starting"].includes(state.phase);
  const running = state?.phase === "running";
  const start = state?.phase === "ready" ? state.plan : null;
  const url = state?.url;
  const error = action.error?.message ?? status.error?.message ?? state?.error;
  const title = running ? "Local app" : "Test app";
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next && state?.phase === "idle") action.mutate({ action: "prepare" });
      }}
    >
      <DialogTrigger asChild>
        <Button
          variant={compact ? "ghost" : "outline"}
          size={compact ? "icon-sm" : "sm"}
          aria-label={title}
          title={title}
        >
          {busy ? (
            <LoaderCircle className="animate-spin motion-reduce:animate-none" />
          ) : (
            <MonitorPlay className={running ? "text-emerald-500" : undefined} />
          )}
          {!compact && title}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <MonitorPlay className="size-4 text-primary" /> Test app locally
          </DialogTitle>
          <DialogDescription>
            Run the merged app in a separate checkout on this computer. It follows GitHub and
            restarts after merges, even when this window is closed.
          </DialogDescription>
        </DialogHeader>
        {state && (
          <div className="space-y-3">
            <div className="rounded-xl border bg-muted/30 p-3">
              <div className="flex items-center gap-2 text-xs">
                <GitBranch className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="truncate font-medium">{state.branch}</span>
                {state.sha && (
                  <code className="text-muted-foreground" title={state.sha}>
                    {state.sha.slice(0, 7)}
                  </code>
                )}
                <span className="ml-auto flex shrink-0 items-center gap-1.5">
                  {busy ? (
                    <LoaderCircle className="size-3.5 animate-spin motion-reduce:animate-none" />
                  ) : (
                    <span
                      className={
                        running
                          ? "size-1.5 rounded-full bg-emerald-500"
                          : "size-1.5 rounded-full bg-muted-foreground/60"
                      }
                    />
                  )}
                  {label[state.phase]}
                </span>
              </div>
              {url && (
                <button
                  type="button"
                  className="mt-3 flex w-full cursor-pointer items-center justify-between rounded-lg border bg-background px-3 py-2 font-mono text-xs hover:text-primary"
                  onClick={() => platform.openExternal(url)}
                >
                  {url}
                  <ArrowUpRight className="size-4" />
                </button>
              )}
              {state.plan && (
                <div className="mt-3 space-y-1.5 border-t pt-3 text-xs">
                  {start && state.plan.setup.length > 0 && (
                    <div className="flex gap-2">
                      <span className="w-12 shrink-0 text-muted-foreground">Setup</span>
                      <code className="wrap-anywhere whitespace-pre-wrap">
                        {state.plan.setup.join("\n")}
                      </code>
                    </div>
                  )}
                  <div className="flex gap-2">
                    <span className="w-12 shrink-0 text-muted-foreground">Run</span>
                    <code className="wrap-anywhere">{state.plan.command}</code>
                  </div>
                  {state.plan.cwd !== "." && (
                    <p className="wrap-anywhere text-muted-foreground">From {state.plan.cwd}</p>
                  )}
                </div>
              )}
            </div>
            {start && (
              <p className="text-xs leading-relaxed text-muted-foreground">
                Only start a project you trust. Its commands and future merged code run locally with
                your permissions. Your original branch updates only when clean and safe to
                fast-forward.
              </p>
            )}
            {running && !url && (
              <p className="text-xs text-muted-foreground">
                Listening for a local address. If the app does not print one, set devServer.port in
                .codeden/project.json.
              </p>
            )}
            {state.localNote && <p className="text-xs text-muted-foreground">{state.localNote}</p>}
            {state.output && (
              <details className="text-xs" open={state.phase === "failed"}>
                <summary className="cursor-pointer text-muted-foreground">Server output</summary>
                <pre className="mt-2 max-h-48 overflow-auto rounded-lg bg-muted p-3 whitespace-pre-wrap wrap-anywhere">
                  {state.output}
                </pre>
              </details>
            )}
          </div>
        )}
        {error && (
          <p role="alert" className="text-xs text-status-failed">
            {error}
          </p>
        )}
        <DialogFooter>
          {(running || busy) && (
            <Button
              size="sm"
              variant="outline"
              disabled={action.isPending}
              onClick={() => action.mutate({ action: "stop" })}
            >
              <Square />
              Stop
            </Button>
          )}
          {running && (
            <Button
              size="sm"
              variant="outline"
              disabled={action.isPending}
              onClick={() => action.mutate({ action: "refresh" })}
            >
              <RotateCw />
              Sync and restart
            </Button>
          )}
          {url && (
            <Button size="sm" onClick={() => platform.openExternal(url)}>
              Open app
              <ArrowUpRight />
            </Button>
          )}
          {start && (
            <Button
              size="sm"
              disabled={action.isPending}
              onClick={() => action.mutate({ action: "start", planId: start.id })}
            >
              <Play />
              Start app
            </Button>
          )}
          {!running && !busy && !start && (
            <Button
              size="sm"
              disabled={action.isPending}
              onClick={() => action.mutate({ action: "prepare" })}
            >
              <RotateCw />
              {error ? "Try again" : "Prepare app"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
