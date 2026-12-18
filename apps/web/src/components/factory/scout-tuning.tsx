import type { FactoryTuning } from "@codeden/contracts";
import { useId } from "react";
import { NumberField } from "@/components/common/number-field";
import { AgentPicker } from "./agents-tuning";
import { REVIEW_AREAS_HELP } from "./meta";
import { FactoryGroup, FactoryRow } from "./settings-rows";

/** The scout's knobs (dark factory). */
export type ScoutDraft = Pick<
  FactoryTuning,
  | "minBacklog"
  | "discoveryIntervalMin"
  | "discoveryPerRound"
  | "maxIssuesPerRound"
  | "scoutProvider"
  | "scoutModel"
  | "scoutSpeed"
>;

/** What the backlog threshold means, for its hint and the scout's description. */
export function backlogHelp(minBacklog: number): string {
  return minBacklog === 0
    ? "0: scheduled rounds are off. The scout only runs when you click Run scout now on the factory panel."
    : `The scout starts a scheduled round only when ${queueLow(minBacklog)} for classification or a free agent. Issues waiting on dependencies do not count. 0 turns scheduled rounds off: then only Run scout now starts one.`;
}

/** "fewer than 3 issues wait", or "no issue waits" for a threshold of 1. */
function queueLow(minBacklog: number): string {
  return minBacklog === 1 ? "no issue waits" : `fewer than ${minBacklog} issues wait`;
}

/** The dark factory's scout limits in the factory settings. */
export function ScoutTuning<T extends ScoutDraft>({
  tuning,
  onChange,
  projectId,
}: {
  tuning: T;
  onChange: (t: T) => void;
  /** The project: providers with per-project models list its own. */
  projectId?: string;
}) {
  const id = useId();
  return (
    <FactoryGroup
      title="Scout"
      description="Reviews the app against your vision when the queue runs low, and files the work worth doing."
      testId="scout-tuning"
    >
      <FactoryRow
        label="Look for work when fewer than"
        htmlFor={`${id}-backlog`}
        help={
          tuning.minBacklog === 0
            ? "0: only Run scout now starts a round."
            : `issue${tuning.minBacklog === 1 ? "" : "s"} wait for an agent.`
        }
        hint={backlogHelp(tuning.minBacklog)}
      >
        <NumberField
          id={`${id}-backlog`}
          min={0}
          value={tuning.minBacklog}
          onChange={(minBacklog) => onChange({ ...tuning, minBacklog })}
          className="h-8 text-[13px]"
        />
      </FactoryRow>
      <FactoryRow
        label="Review interval (hours)"
        htmlFor={`${id}-every`}
        help="How long to wait after an empty round."
        hint={`After an empty round the scout waits this long. It can refill a low backlog sooner after filing work or a merge. ${tuning.minBacklog === 0 ? "Scheduled rounds are off while the threshold is 0." : `It also waits until ${queueLow(tuning.minBacklog)}.`}`}
      >
        <NumberField
          id={`${id}-every`}
          min={1}
          value={Math.round(tuning.discoveryIntervalMin / 60)}
          onChange={(hours) => onChange({ ...tuning, discoveryIntervalMin: hours * 60 })}
          className="h-8 text-[13px]"
        />
      </FactoryRow>
      <FactoryRow
        label="Issues per round"
        htmlFor={`${id}-issues`}
        help="The most it files at once; often fewer."
        hint="The most issues the scout files from one round. It files only what is most worth doing, so a round can file fewer or none."
      >
        <NumberField
          id={`${id}-issues`}
          min={1}
          value={tuning.maxIssuesPerRound}
          onChange={(maxIssuesPerRound) => onChange({ ...tuning, maxIssuesPerRound })}
          className="h-8 text-[13px]"
        />
      </FactoryRow>
      <FactoryRow
        label="Review areas per round"
        htmlFor={`${id}-areas`}
        help="Focused reviewers, such as security or UX. 0: none."
        hint={REVIEW_AREAS_HELP}
      >
        <NumberField
          id={`${id}-areas`}
          min={0}
          max={8}
          value={tuning.discoveryPerRound}
          onChange={(discoveryPerRound) => onChange({ ...tuning, discoveryPerRound })}
          className="h-8 text-[13px]"
        />
      </FactoryRow>
      <AgentPicker
        label="Scout agent"
        help="Runs the scout and its area reviewers."
        hint="Runs the scout and its area reviewers, long-lived agents that read a lot of code each round. Automatic: the project's provider. A scout or area reviewer on another provider or model starts afresh at its next round."
        projectId={projectId}
        autoDescription="Automatic: the project's provider"
        provider={tuning.scoutProvider}
        model={tuning.scoutModel}
        speed={tuning.scoutSpeed}
        meanwhile="the scout starts on another available provider"
        onChange={(scoutProvider, scoutModel, _effort, scoutSpeed) =>
          onChange({ ...tuning, scoutProvider, scoutModel, scoutSpeed })
        }
      />
    </FactoryGroup>
  );
}
