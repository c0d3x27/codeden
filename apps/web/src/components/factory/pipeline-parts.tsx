import type { FactoryWorkItem, WorkType } from "@codeden/contracts";
import { useNavigate } from "@tanstack/react-router";
import {
  AlertTriangle,
  ArrowRight,
  Bug,
  CircleCheck,
  ClipboardList,
  CodeXml,
  FileSearch,
  FileText,
  GitMerge,
  Layers3,
  RotateCcw,
  ScanSearch,
  ShieldAlert,
  Tags,
} from "lucide-react";
import type { ReactNode } from "react";
import { InfoHint } from "@/components/common/info-hint";
import { StatusDot } from "@/components/common/status-dot";
import type { Tone } from "@/lib/format";
import { cn } from "@/lib/utils";
import { FlowSignal } from "./flow-signal";
import { LANE_HELP, REVISE_HELP, type StepOff, TYPE_LABEL } from "./meta";
import { Badge, type Kind } from "./node-badge";

/**
 * The pieces of the pipeline diagram (§10.1). The diagram is a size container, and every piece
 * is laid out mobile first from its width, not the window's:
 *
 * - under 36rem (a phone): one column; each step is a slim row, its name on the left and its
 *   items on the right, and arrows point down;
 * - from 36rem (a tablet): the stages still stack, but the intake steps and each lane's steps
 *   run across, as boxes;
 * - from 52rem (a laptop or wider): the pipeline runs left to right, the intake steps in a
 *   narrow column first so the lanes get the room.
 *
 * Tailwind reads class names from the source, so the two widths are written out where they are
 * used (`@[36rem]:` and `@[52rem]:`), not built from constants.
 */

const MAX_CHIPS = 4;
const stepIcons = {
  issue: ClipboardList,
  intake: Tags,
  reproduce: ScanSearch,
  analyze: FileSearch,
  implement: CodeXml,
  review: CircleCheck,
  merge: GitMerge,
};
const laneIcons = { bug: Bug, feature: Layers3, docs: FileText };

export function Chip({
  w,
  projectId,
  tone,
  queued,
}: {
  w: FactoryWorkItem;
  projectId: string;
  tone: Tone;
  queued?: boolean;
}) {
  const navigate = useNavigate();
  const label = w.issue ? `#${w.issue.number}` : w.pr ? `PR #${w.pr.number}` : w.title.slice(0, 18);
  const sessionId = queued ? null : w.activeSessionId;
  const open = () =>
    sessionId
      ? void navigate({ to: "/sessions/$sessionId", params: { sessionId } })
      : void navigate({
          to: "/projects/$projectId/factory/$itemId",
          params: { projectId, itemId: w.id },
        });
  const hint = [
    w.title,
    queued ? "Waiting for a free agent" : null,
    w.trust === "admitted" ? "Let in by hand: a person merges it" : null,
    w.attempts > 0 ? `Revise round ${w.attempts}` : null,
    w.note,
    sessionId ? "Click to open the agent's session" : "Click to open the item",
  ]
    .filter(Boolean)
    .join("\n");
  return (
    <button
      type="button"
      onClick={open}
      title={hint}
      data-testid="pipeline-chip"
      data-step={w.step}
      className={cn(
        "flex max-w-full items-center gap-1 rounded-md border px-1 py-0.5 text-[11px] leading-4 transition-colors hover:border-primary/60 hover:bg-primary/[0.06] pointer-coarse:px-1.5 pointer-coarse:py-1",
        queued
          ? "border-dashed border-border text-muted-foreground"
          : "border-border bg-surface text-foreground",
        w.stage === "escalated" && "border-status-waiting/50 text-status-waiting",
      )}
    >
      {w.stage === "escalated" ? (
        <AlertTriangle className="size-2.5 shrink-0" />
      ) : (
        <StatusDot tone={queued ? "idle" : tone} className="size-1.5 [&>span]:size-1.5" />
      )}
      <span className="truncate font-mono">{label}</span>
      {w.trust === "admitted" && <ShieldAlert className="size-2.5 shrink-0 text-status-waiting" />}
      {w.attempts > 0 && !queued && (
        <RotateCcw className="size-2.5 shrink-0 text-muted-foreground" />
      )}
    </button>
  );
}

/**
 * One step: who does it (the badge on its top edge), its name, a short footer and the items on
 * it. A slim row on a phone, a box from 36rem up.
 */
export function Node({
  step,
  location,
  kind,
  title,
  hint,
  items,
  queued = [],
  projectId,
  toneOf,
  className,
  footer,
  off,
}: {
  step: keyof typeof stepIcons;
  location: string;
  kind: Kind;
  title: string;
  /** What happens at this step, from the title (a tooltip). */
  hint: string;
  items: FactoryWorkItem[];
  queued?: FactoryWorkItem[];
  projectId: string;
  toneOf: (w: FactoryWorkItem) => Tone;
  className?: string;
  footer?: ReactNode;
  /** Why the step is greyed out (reviews are off): its tooltip on hover, and its help. */
  off?: StepOff | null;
}) {
  const shown = [...items, ...queued];
  const extra = shown.length - MAX_CHIPS;
  const Icon = stepIcons[step];
  const waiting = items.some((w) => toneOf(w) === "waiting" || toneOf(w) === "failed");
  const running = items.some((w) => toneOf(w) === "running");
  return (
    <div
      className={cn(
        "flow-node relative flex min-h-14 min-w-0 items-center justify-between gap-2 rounded-xl border px-3 pt-3 pb-2 text-left",
        "@[36rem]:min-h-[94px] @[36rem]:flex-col @[36rem]:justify-start @[36rem]:gap-1.5 @[36rem]:px-1.5 @[36rem]:pt-3.5 @[36rem]:text-center",
        off ? "border-dashed border-border bg-muted/40 text-muted-foreground" : "border-border",
        className,
      )}
      data-testid="pipeline-node"
      data-node={title}
      data-transfer={location}
      data-busy={running && !off ? "" : undefined}
      data-attention={waiting && !running && !off ? "" : undefined}
      data-off={off ? "" : undefined}
      // Hovering anywhere on a greyed-out step says why.
      title={off?.title}
    >
      {running && !off && (
        <span aria-hidden className="flow-rail absolute inset-x-2 bottom-0 rounded-full" />
      )}
      <Badge kind={kind} />
      <div className="flex min-w-0 shrink-0 flex-col @[36rem]:items-center">
        <span className="mb-1 hidden items-center gap-1.5 @[36rem]:flex">
          <Icon
            aria-hidden
            className={cn(
              "size-4",
              off
                ? "text-muted-foreground"
                : running
                  ? "text-status-running"
                  : waiting
                    ? "text-status-waiting"
                    : "flow-label",
            )}
          />
          {running && !off && (
            <>
              <FlowSignal />
              <span className="sr-only">Active</span>
            </>
          )}
        </span>
        {/* An empty title keeps the node's from doubling the name's own tooltip. */}
        <span className="text-[12px] leading-tight font-medium" title={off ? "" : undefined}>
          <InfoHint label={title} term={title}>
            {off?.hint ?? hint}
          </InfoHint>
        </span>
        {footer}
      </div>
      {shown.length > 0 && (
        <div className="flex min-w-0 flex-wrap justify-end gap-1 @[36rem]:w-full @[36rem]:justify-center">
          {items.slice(0, MAX_CHIPS).map((w) => (
            <Chip key={w.id} w={w} projectId={projectId} tone={toneOf(w)} />
          ))}
          {queued.slice(0, Math.max(0, MAX_CHIPS - items.length)).map((w) => (
            <Chip key={w.id} w={w} projectId={projectId} tone="idle" queued />
          ))}
          {extra > 0 && (
            <span className="self-center text-[10px] text-muted-foreground">+{extra}</span>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * An arrow from one step to the next. `across` is the container width from which the steps it
 * joins run side by side (the arrow points right); below it they stack and it points down.
 */
export function Arrow({
  dashed,
  across,
  className,
}: {
  dashed?: boolean;
  /**
   * `stack`: across from 36rem. `wide`: across from 52rem. `tablet`: across only between 36rem
   * and 52rem (the intake steps, which form a column again in the wide layout).
   */
  across: "stack" | "wide" | "tablet";
  className?: string;
}) {
  return (
    <span
      className={cn(
        "flex shrink-0 rotate-90 items-center self-center py-0.5 text-muted-foreground/70",
        across === "stack" && "@[36rem]:rotate-0 @[36rem]:py-0",
        across === "wide" && "@[52rem]:rotate-0 @[52rem]:py-0",
        across === "tablet" && "@[36rem]:rotate-0 @[36rem]:py-0 @[52rem]:rotate-90 @[52rem]:py-0.5",
        className,
      )}
      aria-hidden
    >
      <span
        className={cn(
          "h-px w-3",
          dashed ? "border-t border-dashed border-muted-foreground/60" : "bg-muted-foreground/60",
        )}
      />
      <ArrowRight className="-ml-1 size-3" />
    </span>
  );
}

/** The bracket that fans the type out into the three lanes, or gathers them into Merge. */
export function Fan({ side, className }: { side: "out" | "in"; className?: string }) {
  return (
    <div
      className={cn("relative grid w-5 shrink-0 grid-rows-3 self-stretch", className)}
      aria-hidden
    >
      <span className="absolute top-[16.6%] bottom-[16.6%] left-1/2 border-l border-muted-foreground/50" />
      <span
        className={cn(
          "absolute top-1/2 h-px w-1/2 bg-muted-foreground/50",
          side === "out" ? "left-0" : "right-0",
        )}
      />
      {[0, 1, 2].map((i) => (
        <span key={i} className="relative">
          <span
            className={cn(
              "absolute top-1/2 h-px w-1/2 bg-muted-foreground/50",
              side === "out" ? "right-0" : "left-0",
            )}
          />
        </span>
      ))}
    </div>
  );
}

/** A work type's lane: its steps in a column on a phone, across from 36rem up. */
export function Lane({ type, children }: { type: WorkType; children: ReactNode }) {
  const label = TYPE_LABEL[type];
  const Icon = laneIcons[type];
  return (
    <div
      className="flow-lane relative flex flex-col items-stretch gap-1.5 rounded-2xl border px-2.5 pt-9 pb-4 @[36rem]:flex-row @[36rem]:items-center"
      data-testid="pipeline-lane"
      data-lane={type}
    >
      <span className="flow-label absolute top-1.5 left-3 flex items-center gap-1.5 text-2xs font-semibold">
        <Icon className="size-3.5" aria-hidden />
        {label}
        <InfoHint label={`the ${label} lane`} side="right">
          {LANE_HELP[type]}
        </InfoHint>
      </span>
      {children}
    </div>
  );
}

/** The revise loop under a review step. */
export function Revise({ count, off }: { count: number; off?: StepOff | null }) {
  return (
    <span
      className={cn(
        "absolute -bottom-2 left-1/2 flex -translate-x-1/2 items-center gap-1 rounded-full border border-dashed bg-card px-1.5 text-[9.5px] leading-4",
        off
          ? "border-border bg-muted text-muted-foreground/70"
          : count > 0
            ? "border-status-waiting/60 text-status-waiting"
            : "border-border text-muted-foreground",
      )}
      data-testid="pipeline-revise"
      data-off={off ? "" : undefined}
      title={off?.title}
    >
      <RotateCcw className="size-2.5" /> Revise{count > 0 && ` · ${count}`}
      <span title={off ? "" : undefined} className="flex">
        <InfoHint label="Revise" className="size-3 text-current [&_svg]:size-2.5">
          {off?.revise ?? REVISE_HELP}
        </InfoHint>
      </span>
    </span>
  );
}
