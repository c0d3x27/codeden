import type { FactoryStatus, FactoryWorkItem, PipelineStep, WorkType } from "@codeden/contracts";
import { heldReason } from "@/components/factory-view/held-issues";
import { statusTone, type Tone } from "@/lib/format";
import { useSnapshot } from "@/lib/queries";
import { cn } from "@/lib/utils";
import { issueHelp, reviewStepOff, stepHelp, stepLabel } from "./meta";
import type { Kind } from "./node-badge";
import { Arrow, Fan, Lane, Node, Revise } from "./pipeline-parts";
import { ScoutNode } from "./scout-node";
import { usePipelineMotion } from "./use-pipeline-motion";

/**
 * The factory's pipelines as a live diagram (§10.1): Issue → Identify type → the Bug, Feature
 * and Docs lanes → Merge. Every work item sits on the node of its current step; clicking it
 * opens the agent session working on it (or the item, when no agent has it yet). The layout
 * follows the diagram's own width (see `pipeline-parts.tsx`): a column of slim rows on a phone,
 * stacked stages of boxes on a tablet, one row left to right from 52rem.
 */

/** Where an item is drawn: its lane (null before classification) and its node. */
function place(w: FactoryWorkItem): { lane: WorkType | null; node: PipelineStep } {
  // Items from before the pipelines existed have no type once they started: the feature lane.
  const lane = w.type ?? (w.step === "intake" ? null : "feature");
  if (w.step === "queued") {
    if (lane === "bug") return { lane, node: "reproduce" };
    if (lane === "feature") return { lane, node: "analyze" };
    return { lane, node: "implement" };
  }
  return { lane, node: w.step };
}

/** The live pipeline diagram of a software or dark factory. */
export function PipelineDiagram({ f }: { f: FactoryStatus }) {
  const { data } = useSnapshot();
  const projectId = f.projectId;
  const sessionStatus = new Map(data?.sessions.map((s) => [s.id, s.status]) ?? []);
  const toneOf = (w: FactoryWorkItem): Tone => {
    const status = w.activeSessionId ? sessionStatus.get(w.activeSessionId) : undefined;
    if (w.stage === "escalated" || w.specApproval === "pending") return "waiting";
    if (w.step === "merge") return w.stage === "watching" ? "running" : "waiting";
    return status ? statusTone[status] : "idle";
  };
  const live = [...f.backlog, ...f.inProgress, ...f.recent.filter((w) => w.stage === "escalated")];
  const flowRef = usePipelineMotion(
    projectId,
    live.map((item) => {
      const { lane, node } = place(item);
      return { item, place: node === "merge" || node === "intake" ? node : `${lane}-${node}` };
    }),
  );
  const at = (lane: WorkType | null, node: PipelineStep) =>
    live.filter((w) => {
      const p = place(w);
      return p.lane === lane && p.node === node && w.step !== "queued";
    });
  const queuedAt = (lane: WorkType, node: PipelineStep) =>
    live.filter((w) => {
      const p = place(w);
      return w.step === "queued" && p.lane === lane && p.node === node;
    });
  const revising = (lane: WorkType) =>
    live.filter((w) => w.type === lane && w.step === "implement" && w.attempts > 0).length;
  const merge = live.filter((w) => w.step === "merge");
  const node = (
    lane: WorkType,
    step: "reproduce" | "analyze" | "implement" | "review",
    kind: Kind,
    className?: string,
  ) => (
    <Node
      step={step}
      location={`${lane}-${step}`}
      kind={kind}
      title={stepLabel(step, lane)}
      hint={stepHelp(step, lane, f.limits.autoMerge)}
      items={at(lane, step)}
      queued={queuedAt(lane, step)}
      projectId={projectId}
      toneOf={toneOf}
      className={cn("@[36rem]:flex-1", className)}
      off={reviewStepOff(step, lane, f.tuning)}
    />
  );
  // The review step and its revise loop, greyed out while reviews are off in the settings.
  const review = (lane: WorkType) => (
    <div className="relative mb-2 flex flex-col @[36rem]:mb-0 @[36rem]:flex-1 @[36rem]:flex-row">
      {node(lane, "review", "workspace", "@[36rem]:w-full")}
      <Revise count={revising(lane)} off={reviewStepOff("review", lane, f.tuning)} />
    </div>
  );
  const dark = f.mode === "dark_factory" && f.scout;
  const ignored = f.ignored.length;
  const held = f.held.length;

  return (
    <div ref={flowRef} className="pipeline-flow @container" data-testid="pipeline-diagram">
      <div className="flex flex-col gap-1 py-2 @[52rem]:flex-row @[52rem]:items-stretch">
        {/* Intake: the scout and the issue (a column in the wide layout), then its type. */}
        <div className="flex flex-col items-stretch gap-1 @[36rem]:flex-row @[36rem]:items-center @[36rem]:justify-center @[52rem]:shrink-0">
          <div className="flex flex-col items-stretch gap-1 @[36rem]:flex-row @[36rem]:items-center @[52rem]:w-[124px] @[52rem]:flex-col @[52rem]:items-stretch">
            {dark && f.scout && (
              <>
                <ScoutNode
                  projectId={projectId}
                  scout={f.scout}
                  scheduled={f.tuning.minBacklog > 0}
                  className="w-full @[36rem]:w-[124px] @[52rem]:w-full"
                />
                <Arrow dashed across="tablet" />
              </>
            )}
            <Node
              step="issue"
              location="issue"
              kind={dark ? "humanOrScout" : "human"}
              title="Issue"
              hint={issueHelp(Boolean(dark))}
              items={[]}
              projectId={projectId}
              toneOf={toneOf}
              className="@[36rem]:w-[96px] @[36rem]:shrink-0 @[52rem]:w-full"
              footer={
                <span className="flex gap-1.5 @[36rem]:flex-col @[36rem]:items-center @[36rem]:gap-0">
                  <span
                    className={cn(
                      "text-[10px]",
                      ignored > 0 ? "text-status-waiting" : "text-muted-foreground",
                    )}
                    title="Issues from authors who aren't trusted are ignored until you let them in"
                  >
                    {ignored > 0 ? `${ignored} ignored` : "trusted authors"}
                  </span>
                  {held > 0 && (
                    <span
                      className="text-[10px] text-muted-foreground"
                      title={f.held
                        .map((h) => `Held #${h.issue.number}: ${heldReason(h)}`)
                        .join("\n")}
                      data-testid="pipeline-held"
                    >
                      {held} held
                    </span>
                  )}
                </span>
              }
            />
          </div>
          <Arrow dashed across="stack" />
          <Node
            step="intake"
            location="intake"
            kind="llm"
            title={stepLabel("intake", null)}
            hint={stepHelp("intake", null, f.limits.autoMerge)}
            items={at(null, "intake")}
            projectId={projectId}
            toneOf={toneOf}
            className="@[36rem]:w-[112px] @[36rem]:shrink-0"
          />
        </div>
        <Fan side="out" className="hidden @[52rem]:grid" />
        <Arrow across="wide" className="@[52rem]:hidden" />
        <div className="grid min-w-0 flex-1 gap-3 @[52rem]:grid-rows-3">
          <Lane type="bug">
            {node("bug", "reproduce", "workspace")}
            <Arrow across="stack" />
            {node("bug", "implement", "workspace")}
            <Arrow across="stack" />
            {review("bug")}
          </Lane>
          <Lane type="feature">
            {node("feature", "analyze", "agent")}
            <Arrow across="stack" />
            {node("feature", "implement", "workspace")}
            <Arrow across="stack" />
            {review("feature")}
          </Lane>
          <Lane type="docs">
            {node("docs", "implement", "workspace", "@[36rem]:flex-[2]")}
            <Arrow dashed across="stack" />
            {node("docs", "review", "checks")}
          </Lane>
        </div>
        <Fan side="in" className="hidden @[52rem]:grid" />
        <Arrow across="wide" className="@[52rem]:hidden" />
        <div className="flex flex-col @[36rem]:items-center @[52rem]:justify-center">
          <Node
            step="merge"
            location="merge"
            kind={f.limits.autoMerge ? "auto" : "human"}
            title={stepLabel("merge", null)}
            hint={stepHelp("merge", null, f.limits.autoMerge)}
            items={merge}
            projectId={projectId}
            toneOf={toneOf}
            className="@[36rem]:w-64 @[52rem]:w-[128px] @[52rem]:shrink-0"
            footer={
              <span className="text-[10px] text-muted-foreground">
                {f.limits.autoMerge ? "when every check passes" : "ready for you on GitHub"}
              </span>
            }
          />
        </div>
      </div>
    </div>
  );
}
