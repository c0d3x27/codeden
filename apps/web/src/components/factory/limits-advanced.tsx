import type { MergePolicy } from "@codeden/contracts";
import { useId } from "react";
import { NumberField } from "@/components/common/number-field";
import { Input } from "@/components/ui/input";
import { AgentsTuning } from "./agents-tuning";
import { SpendingGroup } from "./budget-fields";
import type { LimitsProps } from "./limits-editor";
import { WIP_HELP } from "./meta";
import { ReviewTuning } from "./review-tuning";
import { ScoutTuning } from "./scout-tuning";
import { FactoryGroup, FactoryRow, SELECT, SwitchRow } from "./settings-rows";

/** What each merge policy does with a queued pull request that is behind the default branch. */
const MERGE_POLICY_HINT: Record<MergePolicy, string> = {
  fast: "A pull request behind the default branch merges on its own green CI as long as GitHub reports no conflict. It is re-tested first only when it and the new commits both changed dependency files or both changed migrations, or while the default branch is red. CI on the default branch is still watched after every merge, and a merge that breaks it is reverted.",
  strict:
    "A pull request behind the default branch is always brought up to date and waits for CI to pass again before it merges, one pull request at a time. That costs a full CI run per merge, so pull requests wait minutes instead of seconds.",
};

/**
 * The factory settings behind "Advanced settings" (§10.1): spending details, merging, the merge
 * checks and reviews, the agents and, for a dark factory, the scout. Most projects never change
 * these; the defaults are chosen to work.
 */
export function AdvancedSettings({
  limits,
  onChange,
  tuning,
  onTuningChange,
  dark,
  projectId,
}: LimitsProps) {
  const id = useId();
  return (
    <>
      <SpendingGroup limits={limits} onChange={onChange} />
      {tuning && onTuningChange && (
        <>
          <FactoryGroup title="Merging" testId="merge-check-tuning">
            {limits.autoMerge && (
              <FactoryRow
                label="Merge policy"
                htmlFor={`${id}-policy`}
                help={
                  limits.mergePolicy === "fast"
                    ? "Merges on its own green CI. Faster."
                    : "Re-tests against the latest code first. Slower."
                }
                hint={MERGE_POLICY_HINT[limits.mergePolicy]}
              >
                <select
                  id={`${id}-policy`}
                  className={SELECT}
                  value={limits.mergePolicy}
                  onChange={(e) =>
                    onChange({ ...limits, mergePolicy: e.target.value as MergePolicy })
                  }
                >
                  <option value="fast">Fast</option>
                  <option value="strict">Strict</option>
                </select>
              </FactoryRow>
            )}
            <FactoryRow
              label="Open pull requests at most"
              htmlFor={`${id}-open-prs`}
              help="Finishes these before starting more."
              hint={`${WIP_HELP} Empty: the same as Agents at once.`}
            >
              <NumberField
                id={`${id}-open-prs`}
                optional
                min={1}
                value={tuning.maxOpenPrs}
                placeholder={`${limits.maxConcurrentSessions} (agents)`}
                onChange={(maxOpenPrs) => onTuningChange({ ...tuning, maxOpenPrs })}
                className="h-8 text-[13px]"
              />
            </FactoryRow>
            <SwitchRow
              label="Wait for configured CI"
              help="CodeDen skips CI automatically when no checks apply. Failed checks always block merging."
              checked={tuning.requireCi}
              onChange={(requireCi) => onTuningChange({ ...tuning, requireCi })}
            />
            {limits.autoMerge && (
              <FactoryRow
                label="Watch CI after a merge (minutes)"
                htmlFor={`${id}-watch`}
                help="A failure in that time reverts the merge."
                hint="After an automatic merge, how long the factory watches CI on the default branch. A failure while it watches reverts the merge; CI still running after this long counts as done."
              >
                <NumberField
                  id={`${id}-watch`}
                  min={1}
                  value={tuning.watchTimeoutMin}
                  onChange={(watchTimeoutMin) => onTuningChange({ ...tuning, watchTimeoutMin })}
                  className="h-8 text-[13px]"
                />
              </FactoryRow>
            )}
          </FactoryGroup>

          <FactoryGroup
            title="Quality checks"
            description="What a pull request must meet before it's ready to merge."
            testId="review-tuning"
          >
            <ReviewTuning value={tuning} onChange={(r) => onTuningChange({ ...tuning, ...r })} />
            <FactoryRow
              label="Largest change (lines)"
              htmlFor={`${id}-lines`}
              help="Bigger work is split up. Empty: no limit."
              hint="Lockfiles and generated files don't count. Over the limit, the project manager splits the work or allows it as one change (an initial scaffold, say). Nothing waits on you."
            >
              <NumberField
                id={`${id}-lines`}
                optional
                min={1}
                value={tuning.maxChangedLines}
                placeholder="No limit"
                onChange={(maxChangedLines) => onTuningChange({ ...tuning, maxChangedLines })}
                className="h-8 text-[13px]"
              />
            </FactoryRow>
            <FactoryRow
              label="Most files changed"
              htmlFor={`${id}-files`}
              help="Bigger work is split up. Empty: no limit."
            >
              <NumberField
                id={`${id}-files`}
                optional
                min={1}
                value={tuning.maxChangedFiles}
                placeholder="No limit"
                onChange={(maxChangedFiles) => onTuningChange({ ...tuning, maxChangedFiles })}
                className="h-8 text-[13px]"
              />
            </FactoryRow>
            <SwitchRow
              label="Learn from reviews"
              help="Reviewers note lessons that later agents get."
              hint="Reviewers record general lessons, and new builders and reviewers get them in their briefs. Off: none are asked for, kept or briefed."
              checked={tuning.learnFromReviews}
              onChange={(learnFromReviews) => onTuningChange({ ...tuning, learnFromReviews })}
            />
            <FactoryRow
              label="Audit command"
              htmlFor={`${id}-audit`}
              help="Optional security or dependency scan."
              hint="Runs in the builder's worktree; a finding fails the security check."
            >
              <Input
                id={`${id}-audit`}
                value={tuning.auditCommand ?? ""}
                placeholder="pnpm audit --prod"
                onChange={(e) =>
                  onTuningChange({ ...tuning, auditCommand: e.target.value.trim() || null })
                }
                className="h-8 font-mono text-[12.5px]"
              />
            </FactoryRow>
          </FactoryGroup>

          <AgentsTuning
            value={tuning}
            onChange={(a) => onTuningChange({ ...tuning, ...a })}
            projectId={projectId}
          />
          {dark && <ScoutTuning tuning={tuning} onChange={onTuningChange} projectId={projectId} />}
        </>
      )}
    </>
  );
}
