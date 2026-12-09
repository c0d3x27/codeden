import type {
  FactoryTuning,
  ProviderInfo,
  ReasoningEffort,
  ReviewerFallback,
  SetupCheck,
} from "@codeden/contracts";
import { type ReactNode, useId } from "react";
import {
  EFFORT_NAME,
  lowerFirst,
  providerAvailability,
  providerOptionLabel,
  resolvedEfforts,
  resolveModel,
  TOO_OLD,
} from "@/components/composer/model-picker/logic";
import { useSetupStatus, useSnapshotData } from "@/lib/queries";
import { FactoryGroup, FactoryRow, SELECT } from "./settings-rows";

/** The factory's agent knobs: who builds and who reviews, on which model and effort. */
export type AgentsDraft = Pick<
  FactoryTuning,
  | "builderProvider"
  | "builderModel"
  | "builderEffort"
  | "docsBuilderProvider"
  | "docsBuilderModel"
  | "docsBuilderEffort"
  | "reviewerProvider"
  | "reviewerModel"
  | "reviewerEffort"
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

/** What an effort picker explains (`EffortSelect`). */
const EFFORT_HINT =
  "How hard the model thinks. Model default: the model's own. It applies only on the provider and model chosen here: work that falls back to another provider runs at that model's default.";

/**
 * Builder, docs builder and reviewer provider, model and reasoning effort (§10.1), from the
 * runner's provider list. `Automatic` keeps the defaults: builders on the project's provider,
 * reviewers on a different provider from the builder's; docs build like everything else until a
 * docs builder is chosen. A model and an effort apply only to a chosen provider. Providers that
 * can't run (from the setup checks) say why, and choosing one says what happens until it can.
 */
export function AgentsTuning({
  value,
  onChange,
}: {
  value: AgentsDraft;
  onChange: (next: AgentsDraft) => void;
}) {
  const id = useId();
  return (
    <FactoryGroup
      title="Agents"
      description="Who builds and who reviews. Automatic picks well for most projects."
      testId="agents-tuning"
    >
      <AgentPicker
        id={`${id}-b`}
        label="Builder"
        help="Fixes bugs and builds features."
        provider={value.builderProvider}
        model={value.builderModel}
        effort={value.builderEffort}
        meanwhile="builders start on another available provider"
        onChange={(builderProvider, builderModel, builderEffort) =>
          onChange({ ...value, builderProvider, builderModel, builderEffort })
        }
      />
      <AgentPicker
        id={`${id}-d`}
        label="Docs builder"
        help="Writes docs changes. A cheaper model is often enough."
        hint="Builds of docs items (READMEs, guides, comments). Same as builders: they build on the builder's provider, model and effort. Feature and bug builds always use the builder's."
        provider={value.docsBuilderProvider ?? ""}
        model={value.docsBuilderModel}
        effort={value.docsBuilderEffort}
        autoValue=""
        autoLabel="Same as builder"
        meanwhile="docs builds start on another available provider"
        onChange={(provider, docsBuilderModel, docsBuilderEffort) =>
          onChange({
            ...value,
            docsBuilderProvider: provider || null,
            docsBuilderModel,
            docsBuilderEffort,
          })
        }
      />
      <AgentPicker
        id={`${id}-r`}
        label="Reviewer"
        help="Checks each pull request. Best on a different provider."
        hint="A reviewer on a different provider from the builder gives the most independent review. Automatic: a different provider from the builder's. Providers that aren't signed in, are too old to run or are at their usage limit are skipped."
        provider={value.reviewerProvider}
        model={value.reviewerModel}
        effort={value.reviewerEffort}
        autoLabel="Automatic"
        meanwhile={REVIEWS_MEANWHILE[value.reviewerFallback]}
        onChange={(reviewerProvider, reviewerModel, reviewerEffort) =>
          onChange({ ...value, reviewerProvider, reviewerModel, reviewerEffort })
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
 * One agent role as a settings row: its provider, model and, with `effort`, reasoning effort
 * pickers side by side. Changing the provider resets the model to the provider's default, and
 * changing either resets the effort to the model's default. A chosen provider that can't run
 * says why under the row, and what happens until it can.
 */
export function AgentPicker({
  id,
  label,
  help,
  hint,
  provider,
  model,
  effort,
  autoValue = "auto",
  autoLabel = "Automatic",
  meanwhile,
  onChange,
}: {
  id: string;
  /** "Builder": the pickers read "Builder provider", "Builder model" and "Builder effort". */
  label: string;
  help?: string;
  hint?: string;
  provider: string;
  model: string | null;
  /** The reasoning effort (null: the model's default); left out, no effort picker. */
  effort?: ReasoningEffort | null;
  /** The value of the first option, which keeps the default ("auto"). */
  autoValue?: string;
  autoLabel?: string;
  /** What happens while the chosen provider can't run, e.g. "reviews wait". */
  meanwhile: string;
  onChange: (provider: string, model: string | null, effort: ReasoningEffort | null) => void;
}) {
  const providers = useSnapshotData((s) => s.runner.providers, []);
  const checks = useSetupStatus({ staleTime: 60_000 }).data?.checks;
  const chosen = providers.find((p) => p.id === provider);
  return (
    <FactoryRow
      label={label}
      htmlFor={`${id}p`}
      help={help}
      hint={hint}
      stacked
      note={<ProviderNote provider={chosen} checks={checks} meanwhile={meanwhile} />}
    >
      <div
        className={effort !== undefined ? "grid gap-2 sm:grid-cols-3" : "grid gap-2 sm:grid-cols-2"}
      >
        <select
          id={`${id}p`}
          aria-label={`${label} provider`}
          className={SELECT}
          value={provider}
          onChange={(e) => onChange(e.target.value, null, null)}
        >
          <option value={autoValue}>{autoLabel}</option>
          {providers.map((p) => (
            <option key={p.id} value={p.id}>
              {providerOptionLabel(p.displayName, providerAvailability(p.id, checks))}
            </option>
          ))}
          {!chosen && provider !== autoValue && (
            <option value={provider}>{provider} (not connected)</option>
          )}
        </select>
        <ModelSelect
          label={`${label} model`}
          provider={chosen}
          value={model}
          onChange={(next) => onChange(provider, next, null)}
        />
        {effort !== undefined && (
          <EffortSelect
            label={`${label} effort`}
            provider={chosen}
            model={model}
            value={effort}
            onChange={(next) => onChange(provider, model, next)}
          />
        )}
      </div>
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
  // A CLI too old says which version it needs: "Gemini CLI 0.36.0 is too old (needs 0.68.0+)".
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

function ModelSelect({
  label,
  provider,
  value,
  onChange,
}: {
  label: string;
  provider: ProviderInfo | undefined;
  value: string | null;
  onChange: (model: string | null) => void;
}) {
  const models = provider?.models ?? [];
  const known = value === null || models.some((m) => m.id === value);
  return (
    <select
      aria-label={label}
      title={provider ? undefined : "Choose a provider first"}
      className={SELECT}
      value={value ?? ""}
      disabled={!provider}
      onChange={(e) => onChange(e.target.value || null)}
    >
      <option value="">Default model</option>
      {models.map((m) => (
        <option key={m.id} value={m.id}>
          {m.label}
        </option>
      ))}
      {!known && value && <option value={value}>{value}</option>}
    </select>
  );
}

/**
 * The reasoning effort on the chosen provider and model: "Default effort" first, then the levels
 * the model offers (as the model picker resolves it). Disabled under Automatic and for a model
 * without effort levels. A saved level the model no longer offers stays listed, so it shows.
 */
function EffortSelect({
  label,
  provider,
  model,
  value,
  onChange,
}: {
  label: string;
  provider: ProviderInfo | undefined;
  model: string | null;
  value: ReasoningEffort | null;
  onChange: (effort: ReasoningEffort | null) => void;
}) {
  const { levels, defaultEffort } = provider
    ? resolvedEfforts(provider, resolveModel(provider, model))
    : { levels: [], defaultEffort: undefined };
  const known = value === null || levels.includes(value);
  return (
    <select
      aria-label={label}
      title={EFFORT_HINT}
      className={SELECT}
      value={value ?? ""}
      disabled={levels.length === 0}
      onChange={(e) => onChange((e.target.value || null) as ReasoningEffort | null)}
    >
      <option value="">
        {defaultEffort && levels.length > 0
          ? `Default effort (${EFFORT_NAME[defaultEffort]})`
          : "Default effort"}
      </option>
      {levels.map((level) => (
        <option key={level} value={level}>
          {EFFORT_NAME[level]}
        </option>
      ))}
      {!known && value && <option value={value}>{EFFORT_NAME[value]} (not offered)</option>}
    </select>
  );
}
