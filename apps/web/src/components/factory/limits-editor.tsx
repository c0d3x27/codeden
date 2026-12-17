import type { FactoryLimits, FactoryTuning } from "@codeden/contracts";
import { useId, useState } from "react";
import { NumberField } from "@/components/common/number-field";
import { Textarea } from "@/components/ui/textarea";
import type { AgentsDraft } from "./agents-tuning";
import { DailyBudgetRow } from "./budget-fields";
import { AdvancedSettings } from "./limits-advanced";
import type { ReviewDraft } from "./review-tuning";
import type { ScoutDraft } from "./scout-tuning";
import { AdvancedToggle, FactoryGroup, FactoryRow, SwitchRow } from "./settings-rows";
import { SpotCheckField } from "./spot-check-tuning";

/**
 * The tuning knobs the editor exposes. It saves them as a patch, so the rest (review areas, the
 * idle grace) keep their saved values.
 */
export type TuningDraft = AgentsDraft &
  ScoutDraft &
  ReviewDraft &
  Pick<
    FactoryTuning,
    | "requireCi"
    | "maxChangedLines"
    | "maxChangedFiles"
    | "auditCommand"
    | "watchTimeoutMin"
    | "maxOpenPrs"
    | "learnFromReviews"
    | "specApproval"
    | "spotCheckPercent"
  >;

/** The editable tuning knobs of a saved tuning. */
export function tuningDraft(t: FactoryTuning): TuningDraft {
  return {
    maxOpenPrs: t.maxOpenPrs,
    requireCi: t.requireCi,
    maxChangedLines: t.maxChangedLines,
    maxChangedFiles: t.maxChangedFiles,
    auditCommand: t.auditCommand,
    reviews: t.reviews,
    maxReviewRounds: t.maxReviewRounds,
    maxFixAttempts: t.maxFixAttempts,
    watchTimeoutMin: t.watchTimeoutMin,
    learnFromReviews: t.learnFromReviews,
    specApproval: t.specApproval,
    spotCheckPercent: t.spotCheckPercent,
    minBacklog: t.minBacklog,
    discoveryIntervalMin: t.discoveryIntervalMin,
    discoveryPerRound: t.discoveryPerRound,
    maxIssuesPerRound: t.maxIssuesPerRound,
    scoutProvider: t.scoutProvider,
    scoutModel: t.scoutModel,
    scoutSpeed: t.scoutSpeed,
    builderProvider: t.builderProvider,
    builderModel: t.builderModel,
    builderSpeed: t.builderSpeed,
    builderEffort: t.builderEffort,
    docsBuilderProvider: t.docsBuilderProvider,
    docsBuilderModel: t.docsBuilderModel,
    docsBuilderSpeed: t.docsBuilderSpeed,
    docsBuilderEffort: t.docsBuilderEffort,
    reviewerProvider: t.reviewerProvider,
    reviewerModel: t.reviewerModel,
    reviewerSpeed: t.reviewerSpeed,
    reviewerEffort: t.reviewerEffort,
    reviewerFallback: t.reviewerFallback,
  };
}

/** One GitHub login per line (a leading @ is fine), as the limits store them. */
export function parseLogins(text: string): string[] {
  return [
    ...new Set(
      text
        .split(/[\s,]+/)
        .map((l) => l.trim().replace(/^@/, ""))
        .filter((l) => /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})(?:\[bot\])?$/.test(l)),
    ),
  ];
}

/** True when the limits carry the daily budget factory modes require. */
export function hasBudget(limits: FactoryLimits): boolean {
  return Boolean(limits.dailyBudget.usd || limits.dailyBudget.tokens);
}

/** The props every part of the factory settings shares. */
export interface LimitsProps {
  limits: FactoryLimits;
  onChange: (l: FactoryLimits) => void;
  tuning?: TuningDraft;
  onTuningChange?: (t: TuningDraft) => void;
  /** Show the dark factory's scout limits. */
  dark?: boolean;
  /** The project, so the agent pickers list its own models where a provider has them. */
  projectId?: string;
}

/**
 * Factory settings (§10.1), enforced by the server rather than left to agents, in plain groups:
 * the basics most projects change (the daily budget, agents at once, auto-merge, spec approval
 * and trusted authors), the safety limits, and behind "Advanced settings" the rest: spending
 * details, merging, merge checks and reviews, the agents and, for a dark factory, the scout.
 */
export function LimitsEditor({
  limits,
  onChange,
  tuning,
  onTuningChange,
  githubLogin,
  dark = false,
  projectId,
}: LimitsProps & {
  /** The account CodeDen uses on GitHub (always trusted), when known. */
  githubLogin?: string | null;
}) {
  const id = useId();
  const [authors, setAuthors] = useState(() => limits.trustedAuthors.join("\n"));
  const [advanced, setAdvanced] = useState(false);
  return (
    <div className="space-y-5" data-testid="limits-editor">
      <FactoryGroup title="Basics" description="Most projects only need these.">
        <DailyBudgetRow limits={limits} onChange={onChange} />
        <FactoryRow
          label="Agents at once"
          htmlFor={`${id}-conc`}
          help="How many agents work at the same time."
          hint="The pool that builders, reviewers and the scout share."
        >
          <NumberField
            id={`${id}-conc`}
            min={1}
            value={limits.maxConcurrentSessions}
            onChange={(maxConcurrentSessions) => onChange({ ...limits, maxConcurrentSessions })}
            className="h-8 text-[13px]"
          />
        </FactoryRow>
        <SwitchRow
          label="Merge automatically"
          help={
            limits.autoMerge
              ? "Merges a pull request once every check passes."
              : "Off: every pull request waits for you. Best to start."
          }
          hint="With it on, the factory merges a pull request by itself once every check passes. Work let in from an untrusted author always waits for you."
          checked={limits.autoMerge}
          onChange={(autoMerge) => onChange({ ...limits, autoMerge })}
        />
        {!dark && tuning && onTuningChange && (
          <SwitchRow
            label="Approve specs before building"
            help="A feature waits for your OK on its plan."
            hint="A feature stops after Analyze until you approve its spec or ask for changes, so a misunderstood request costs a short spec instead of a build and a review. Off: the agent builds its spec at once. A dark factory never waits, so it skips this."
            checked={tuning.specApproval}
            onChange={(specApproval) => onTuningChange({ ...tuning, specApproval })}
          />
        )}
        <FactoryRow
          label="Trusted authors"
          htmlFor={`${id}-authors`}
          help={`Only their issues are picked up${githubLogin ? `, plus @${githubLogin}` : ""}. One GitHub login per line.`}
          hint="The factory only takes on issues these people open, plus the account CodeDen uses on GitHub. On a public repository anyone can open an issue: everyone else's are ignored until you let one in."
          stacked
        >
          <Textarea
            id={`${id}-authors`}
            value={authors}
            placeholder={"octocat\nmy-teammate"}
            onChange={(e) => {
              setAuthors(e.target.value);
              onChange({ ...limits, trustedAuthors: parseLogins(e.target.value) });
            }}
            className="min-h-14 font-mono text-[12.5px]"
          />
        </FactoryRow>
      </FactoryGroup>

      <FactoryGroup title="Safety" description="Keep the factory in bounds.">
        <FactoryRow
          label="Protected paths"
          htmlFor={`${id}-paths`}
          help="Changes here always come to you. One pattern per line."
          hint="Glob patterns, on top of the vision's protected areas. A pull request that touches one always waits for you."
          stacked
        >
          <Textarea
            id={`${id}-paths`}
            value={limits.protectedPaths.join("\n")}
            placeholder={"**/auth/**\ninfra/**"}
            onChange={(e) =>
              onChange({
                ...limits,
                protectedPaths: e.target.value
                  .split("\n")
                  .map((l) => l.trim())
                  .filter(Boolean),
              })
            }
            className="min-h-14 font-mono text-[12.5px]"
          />
        </FactoryRow>
        <SwitchRow
          label="Allow deploy and release changes"
          help="Off: workflows, Dockerfiles and hosting files are protected."
          checked={limits.allowDeploys}
          onChange={(allowDeploys) => onChange({ ...limits, allowDeploys })}
        />
        <FactoryRow
          label="Pause after failures in a row"
          htmlFor={`${id}-fails`}
          help="Stops a broken setup from spending."
          hint="The factory pauses after this many failed merge checks or reverts in a row. Resume it from the factory panel."
        >
          <NumberField
            id={`${id}-fails`}
            min={1}
            value={limits.pauseAfterConsecutiveFailures}
            onChange={(pauseAfterConsecutiveFailures) =>
              onChange({ ...limits, pauseAfterConsecutiveFailures })
            }
            className="h-8 text-[13px]"
          />
        </FactoryRow>
        {limits.autoMerge && (
          <FactoryRow
            label="Automatic merges per day"
            htmlFor={`${id}-merges`}
            help="After that, merges wait for tomorrow."
          >
            <NumberField
              id={`${id}-merges`}
              min={0}
              value={limits.maxMergesPerDay}
              onChange={(maxMergesPerDay) => onChange({ ...limits, maxMergesPerDay })}
              className="h-8 text-[13px]"
            />
          </FactoryRow>
        )}
        {limits.autoMerge && tuning && onTuningChange && (
          <SpotCheckField
            value={tuning.spotCheckPercent}
            dark={dark}
            onChange={(spotCheckPercent) => onTuningChange({ ...tuning, spotCheckPercent })}
          />
        )}
      </FactoryGroup>

      <div className="space-y-5">
        <AdvancedToggle
          open={advanced}
          onToggle={setAdvanced}
          summary={`spending, merging, reviews, agents${dark ? ", the scout" : ""}`}
        />
        {advanced && (
          <AdvancedSettings
            limits={limits}
            onChange={onChange}
            tuning={tuning}
            onTuningChange={onTuningChange}
            dark={dark}
            projectId={projectId}
          />
        )}
      </div>
    </div>
  );
}
