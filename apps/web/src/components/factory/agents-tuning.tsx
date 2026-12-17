import type {
  FactoryTuning,
  ModelSpeed,
  ProviderInfo,
  ReasoningEffort,
  ReviewerFallback,
  SetupCheck,
} from "@codeden/contracts";
import { type ReactNode, useId } from "react";
import { DEFAULT_MODEL_ID } from "@/components/composer/model-picker/alias";
import { PickerFooterChoice } from "@/components/composer/model-picker/footer";
import {
  lowerFirst,
  providerAvailability,
  TOO_OLD,
} from "@/components/composer/model-picker/logic";
import { ModelPicker } from "@/components/composer/model-picker/model-picker";
import { useSetupStatus, useSnapshotData } from "@/lib/queries";
import { FactoryGroup, FactoryRow, SELECT } from "./settings-rows";

/** The factory's agent knobs: who builds and who reviews, on which model and effort. */
export type AgentsDraft = Pick<
  FactoryTuning,
  | "builderProvider"
  | "builderModel"
  | "builderEffort"
  | "builderSpeed"
  | "docsBuilderProvider"
  | "docsBuilderModel"
  | "docsBuilderEffort"
  | "docsBuilderSpeed"
  | "reviewerProvider"
  | "reviewerModel"
  | "reviewerEffort"
  | "reviewerSpeed"
  | "reviewerFallback"
>;

const FALLBACKS: Array<{ id: ReviewerFallback; label: string }> = [
  { id: "builder", label: "Use the builder's" },
  { id: "any", label: "Use any available" },
  { id: "wait", label: "Wait for it" },
];

/** What a review does while its chosen provider can't run, by `reviewerFallback`. */
const REVIEWS_MEANWHILE: Record<ReviewerFallback, string> = {
  builder: "reviews run on the builder's provider and model",
  any: "reviews run on any available provider",
  wait: "reviews wait",
};

/** How a chosen effort behaves, for the roles that have one. */
const EFFORT_NOTE =
  "Effort and speed apply only on the provider and model chosen here: work that falls back to another provider runs at that model's default.";

/**
 * Builder, docs builder and reviewer provider, model and reasoning effort (§10.1), from the
 * runner's provider list, each in the same picker as a session's. `Automatic` keeps the defaults:
 * builders on the project's provider, reviewers on a different provider from the builder's;
 * docs build like everything else until a docs builder is chosen. Providers that can't run (from
 * the setup checks) say why, and choosing one says what happens until it can.
 */
export function AgentsTuning({
  value,
  onChange,
  projectId,
}: {
  value: AgentsDraft;
  onChange: (next: AgentsDraft) => void;
  /** The project: providers with per-project models list its own. */
  projectId?: string;
}) {
  const id = useId();
  return (
    <FactoryGroup
      title="Agents"
      description="Who builds and who reviews. Automatic picks well for most projects."
      testId="agents-tuning"
    >
      <AgentPicker
        label="Builder"
        help="Fixes bugs and builds features."
        hint={`Automatic: the project's provider and its default model. ${EFFORT_NOTE}`}
        projectId={projectId}
        provider={value.builderProvider}
        model={value.builderModel}
        effort={value.builderEffort}
        speed={value.builderSpeed}
        autoDescription="Automatic: the project's provider"
        meanwhile="builders start on another available provider"
        onChange={(builderProvider, builderModel, builderEffort, builderSpeed) =>
          onChange({ ...value, builderProvider, builderModel, builderEffort, builderSpeed })
        }
      />
      <AgentPicker
        label="Docs builder"
        help="Writes docs changes. A cheaper model is often enough."
        hint={`Builds of docs items (READMEs, guides, comments). Same as builder: they build on the builder's provider, model and effort. Feature and bug builds always use the builder's. ${EFFORT_NOTE}`}
        projectId={projectId}
        provider={value.docsBuilderProvider ?? ""}
        model={value.docsBuilderModel}
        effort={value.docsBuilderEffort}
        speed={value.docsBuilderSpeed}
        autoValue=""
        autoLabel="Same as builder"
        autoDescription="Same as builder"
        meanwhile="docs builds start on another available provider"
        onChange={(provider, docsBuilderModel, docsBuilderEffort, docsBuilderSpeed) =>
          onChange({
            ...value,
            docsBuilderProvider: provider || null,
            docsBuilderModel,
            docsBuilderEffort,
            docsBuilderSpeed,
          })
        }
      />
      <AgentPicker
        label="Reviewer"
        help="Checks each pull request. Best on a different provider."
        hint={`A reviewer on a different provider from the builder gives the most independent review. Automatic: a different provider from the builder's. Providers that aren't signed in, are too old to run or are at their usage limit are skipped. ${EFFORT_NOTE}`}
        projectId={projectId}
        provider={value.reviewerProvider}
        model={value.reviewerModel}
        effort={value.reviewerEffort}
        speed={value.reviewerSpeed}
        autoDescription="Automatic: a different provider from the builder's"
        meanwhile={REVIEWS_MEANWHILE[value.reviewerFallback]}
        onChange={(reviewerProvider, reviewerModel, reviewerEffort, reviewerSpeed) =>
          onChange({ ...value, reviewerProvider, reviewerModel, reviewerEffort, reviewerSpeed })
        }
      />
      <FactoryRow
        label="If the reviewer can't run"
        htmlFor={`${id}-fb`}
        help="Its provider is signed out, at its limit or failing."
        hint="Unavailable means not installed, not signed in, at its usage limit, or failing to start. With no provider available at all, the review waits."
      >
        <select
          id={`${id}-fb`}
          className={SELECT}
          value={value.reviewerFallback}
          onChange={(e) =>
            onChange({ ...value, reviewerFallback: e.target.value as ReviewerFallback })
          }
        >
          {FALLBACKS.map((f) => (
            <option key={f.id} value={f.id}>
              {f.label}
            </option>
          ))}
        </select>
      </FactoryRow>
    </FactoryGroup>
  );
}

/**
 * One agent role as a settings row with the session model picker: provider, model and, with
 * `effort`, reasoning effort in one control. `autoValue` (the role's default, "auto" or "") shows
 * as the picker's placeholder and is chosen again from its footer. A chosen provider that can't
 * run says why under the row, and what happens until it can.
 */
export function AgentPicker({
  label,
  help,
  hint,
  projectId,
  provider,
  model,
  effort,
  speed,
  autoValue = "auto",
  autoLabel = "Automatic",
  autoDescription,
  meanwhile,
  onChange,
}: {
  label: string;
  help?: string;
  hint?: string;
  projectId?: string;
  provider: string;
  model: string | null;
  /** The reasoning effort (null: the model's default); left out, the picker offers none. */
  effort?: ReasoningEffort | null;
  speed?: ModelSpeed | null;
  /** The provider value that keeps the default ("auto"). */
  autoValue?: string;
  /** The picker's text while the default is chosen. */
  autoLabel?: string;
  /** The footer choice that goes back to the default. */
  autoDescription: string;
  /** What happens while the chosen provider can't run, e.g. "reviews wait". */
  meanwhile: string;
  onChange: (
    provider: string,
    model: string | null,
    effort: ReasoningEffort | null,
    speed: ModelSpeed | null,
  ) => void;
}) {
  const providers = useSnapshotData((s) => s.runner.providers, []);
  const checks = useSetupStatus({ staleTime: 60_000 }).data?.checks;
  const chosen = providers.find((p) => p.id === provider);
  const auto = provider === autoValue;
  return (
    <FactoryRow
      label={label}
      help={help}
      hint={hint}
      fit
      note={<ProviderNote provider={chosen} checks={checks} meanwhile={meanwhile} />}
    >
      <ModelPicker
        providers={providers}
        projectId={projectId}
        align="end"
        effort={effort !== undefined}
        placeholder={autoLabel}
        value={auto ? null : { provider, model, effort: effort ?? null, speed: speed ?? null }}
        onChange={(next) =>
          onChange(
            next.provider,
            next.model === DEFAULT_MODEL_ID ? null : next.model,
            effort === undefined ? null : next.effort,
            next.speed ?? null,
          )
        }
        footer={(close) => (
          <PickerFooterChoice
            active={auto}
            onClick={() => {
              onChange(autoValue, null, null, null);
              close();
            }}
          >
            {autoDescription}
          </PickerFooterChoice>
        )}
      />
    </FactoryRow>
  );
}

/** Why a chosen provider can't run, and what happens until it can; nothing when it can. */
function ProviderNote({
  provider,
  checks,
  meanwhile,
}: {
  provider: ProviderInfo | undefined;
  checks: readonly SetupCheck[] | undefined;
  meanwhile: string;
}): ReactNode {
  const availability = provider ? providerAvailability(provider.id, checks) : null;
  if (!provider || !availability || availability.ready) return null;
  // A CLI too old says which version it needs: "Antigravity CLI 1.5.20 is too old (needs 1.5.30+)".
  const why =
    availability.reason === TOO_OLD && availability.detail
      ? availability.detail
      : `${provider.displayName}: ${lowerFirst(availability.reason ?? "Not ready")}`;
  return (
    <span className="text-status-waiting">
      {why}
      {availability.command && (
        <>
          {" "}
          (run <code className="rounded bg-muted px-1 font-mono">{availability.command}</code>)
        </>
      )}
      . Until it can run, {meanwhile}.
    </span>
  );
}
