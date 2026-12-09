import type { FollowupSuggestion, Session } from "@codeden/contracts";
import { useMutation } from "@tanstack/react-query";
import { ChevronDown, CircleDot, ListPlus, Sparkles, X } from "lucide-react";
import { memo } from "react";
import { toast } from "sonner";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useClient } from "@/lib/api";
import { useSnapshotData } from "@/lib/queries";
import type { OpenFollowup } from "@/lib/transcript/timeline";
import { useComposerStore } from "@/stores/composer";
import { useFollowupsStore } from "@/stores/followups";

/** An issue from a suggestion: its label (or the prompt's first line) as the title. */
function issueOf(s: FollowupSuggestion) {
  const firstLine = s.prompt.split("\n")[0]?.trim() || s.prompt;
  return {
    title: (s.label ?? firstLine).slice(0, 256),
    body: `${s.prompt}\n\n_Suggested as a follow-up in a CodeDen session._`,
  };
}

/**
 * Follow-up chips above the composer (§7.5). Each suggestion stays until it is used or dismissed,
 * so picking one never drops the others. A click fills the composer (or sends, with the setting);
 * its menu queues it after the current turn, opens it as an issue on a GitHub project (where the
 * factory or the PM takes it on as backlog), or dismisses it.
 */
export const FollowupChips = memo(function FollowupChips({
  session,
  followups,
}: {
  session: Session;
  followups: OpenFollowup[];
}) {
  const client = useClient();
  const sendOnClick = useSnapshotData((s) => s.settings.followups.sendOnClick, false);
  const github = useSnapshotData(
    (s) => s.projects.find((p) => p.id === session.projectId)?.kind === "github",
    false,
  );
  const setText = useComposerStore((s) => s.setText);
  const focus = useComposerStore((s) => s.focus);
  const markDone = useFollowupsStore((s) => s.markDone);
  const done = (key: string) => markDone(session.id, key);

  const send = useMutation({
    // `send` queues behind a running turn too, one turn at a time.
    mutationFn: ({ prompt, mode }: { prompt: string; mode: "send" | "queue" }) =>
      client.sendMessage(session.id, { text: prompt }, mode),
    onError: (e) => toast.error("Couldn't send the follow-up", { description: e.message }),
  });
  const issue = useMutation({
    mutationFn: ({ suggestion }: { key: string; suggestion: FollowupSuggestion }) =>
      client.github.createIssue(session.projectId ?? "", issueOf(suggestion)),
    onSuccess: (created, { key }) => {
      done(key);
      toast.success(`Issue #${created.number} opened`, {
        action: { label: "Open", onClick: () => window.open(created.url, "_blank", "noopener") },
      });
    },
    onError: (e) => toast.error("Couldn't open the issue", { description: e.message }),
  });

  if (followups.length === 0) return null;
  return (
    <div className="mx-auto flex w-full max-w-[46rem] flex-wrap items-center gap-1.5 px-6 pb-2">
      <Sparkles className="mr-0.5 size-3.5 text-primary/70" />
      {followups.map(({ key, suggestion: s }) => (
        <div
          key={key}
          className="flex h-7 max-w-72 items-center rounded-full border border-border bg-card/70 text-xs text-muted-foreground shadow-xs transition-colors hover:border-primary/40"
        >
          <button
            type="button"
            title={s.prompt}
            onClick={() => {
              done(key);
              if (sendOnClick) send.mutate({ prompt: s.prompt, mode: "send" });
              else {
                setText(session.id, s.prompt);
                focus();
              }
            }}
            className="h-full min-w-0 truncate rounded-l-full pr-1.5 pl-3 hover:text-foreground"
          >
            {s.label ?? s.prompt}
          </button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label={`More for "${s.label ?? s.prompt}"`}
                className="flex h-full items-center rounded-r-full border-l border-border/60 pr-2 pl-1 hover:text-foreground"
              >
                <ChevronDown className="size-3" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-60">
              <DropdownMenuItem
                onSelect={() => {
                  done(key);
                  send.mutate({ prompt: s.prompt, mode: "queue" });
                }}
              >
                <ListPlus />
                <span className="flex min-w-0 flex-col">
                  Queue it
                  <span className="text-2xs text-muted-foreground">
                    Runs after the current turn, one at a time
                  </span>
                </span>
              </DropdownMenuItem>
              {github && session.projectId && (
                <DropdownMenuItem
                  disabled={issue.isPending}
                  onSelect={() => issue.mutate({ key, suggestion: s })}
                >
                  <CircleDot />
                  <span className="flex min-w-0 flex-col">
                    Open as an issue
                    <span className="text-2xs text-muted-foreground">
                      Backlog for later: nothing runs now
                    </span>
                  </span>
                </DropdownMenuItem>
              )}
              <DropdownMenuItem onSelect={() => done(key)}>
                <X /> Dismiss
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      ))}
    </div>
  );
}, sameChips);

/** The same session and the same suggestions on offer: a new transcript delta changes neither. */
function sameChips(
  a: { session: Session; followups: OpenFollowup[] },
  b: { session: Session; followups: OpenFollowup[] },
): boolean {
  return (
    a.session === b.session &&
    a.followups.length === b.followups.length &&
    a.followups.every(
      (f, i) => f.key === b.followups[i]?.key && f.suggestion === b.followups[i]?.suggestion,
    )
  );
}
