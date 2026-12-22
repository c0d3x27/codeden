import type { Session } from "@codeden/contracts";
import { FoldVertical, Gauge } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useCompactSession } from "@/lib/compact-session";
import { CONTEXT_TEXT, contextReading } from "@/lib/context-usage";
import { ago } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useTranscriptsStore } from "@/stores/transcripts";

const COMPACT_HINT =
  "Summarize the conversation to free up context. The agent keeps a summary of the work so far.";

/**
 * "Compact now": the provider summarizes the conversation to free up context, as a turn of its
 * own. Shown only where the provider can (`capabilities.compact`); disabled with the reason while
 * it can't run.
 */
export function CompactNowButton({
  action,
  className,
}: {
  action: ReturnType<typeof useCompactSession>;
  className?: string;
}) {
  if (!action.supported) return null;
  return (
    <Button
      size="xs"
      variant="ghost"
      className={cn("text-muted-foreground", className)}
      onClick={action.compact}
      disabled={action.blocked !== null}
      title={action.blocked ?? COMPACT_HINT}
      data-testid="compact-now"
    >
      <FoldVertical /> {action.pending ? "Compacting…" : "Compact now"}
    </Button>
  );
}

/** The root thread's last turn, as the store holds it. */
function useLastTurn(session: Session) {
  return useTranscriptsStore((s) => {
    const t = s.byId[session.id];
    const threadId = t?.rootThreadId ?? session.rootThreadId;
    const lastId = threadId ? t?.threads[threadId]?.turnIds.at(-1) : undefined;
    return lastId ? t?.turns[lastId] : undefined;
  });
}

/**
 * When the figure was reported. Rendered inside the popover, so "ago" is worked out as it opens.
 * Some providers report the context only when a turn ends, so a running turn's figure may be the
 * previous turn's.
 */
function ReportedAt({ turn }: { turn: ReturnType<typeof useLastTurn> }) {
  const text =
    turn?.status === "running"
      ? "A turn is running: this is the last figure reported"
      : turn?.completedAt
        ? `Reported at the end of the last turn, ${ago(turn.completedAt)}`
        : null;
  return text && <p className="text-muted-foreground">{text}</p>;
}

/**
 * How full the chat's context window is, for the thread header of every role: "Context 42%",
 * hidden until the provider has reported both the tokens in use and the window's size (§12.6).
 * Click for the figures and "Compact now".
 */
export function SessionContextChip({
  session,
  className,
}: {
  session: Session;
  className?: string;
}) {
  const usage = useTranscriptsStore((s) => s.byId[session.id]?.usage);
  const lastTurn = useLastTurn(session);
  const action = useCompactSession(session);
  const reading = contextReading(usage);
  if (!reading) return null;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-testid="session-context"
          data-level={reading.level}
          aria-label={`Context ${reading.percent}% full`}
          className={cn(
            "inline-flex h-6 items-center gap-1.5 rounded-md border border-border/80 px-2 text-2xs whitespace-nowrap tabular-nums hover:border-primary/40",
            CONTEXT_TEXT[reading.level],
            className,
          )}
        >
          <Gauge className="size-3" />
          Context {reading.percent}%
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 gap-1.5 text-2xs">
        <div className="font-medium tabular-nums">
          Context {reading.percent}% · {reading.label}
        </div>
        <p className="text-muted-foreground">
          What the next message sends: the whole conversation so far, the instructions and the tool
          list.
        </p>
        <ReportedAt turn={lastTurn} />
        {action.supported ? (
          <CompactNowButton action={action} className="-ml-2 self-start" />
        ) : (
          // Start fresh is offered for the role's current session only.
          session.role !== "agent" &&
          !session.archivedAt && (
            <p className="text-muted-foreground">
              To begin with an empty context, use Start fresh in the ⋯ menu.
            </p>
          )
        )}
        {action.supported && action.blocked && (
          <p className="text-muted-foreground" data-testid="compact-blocked">
            {action.blocked}
          </p>
        )}
      </PopoverContent>
    </Popover>
  );
}
