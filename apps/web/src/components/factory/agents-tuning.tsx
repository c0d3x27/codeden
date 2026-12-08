import type {
  FactoryTuning,
  ProviderInfo,
  ReasoningEffort,
  ReviewerFallback,
  SetupCheck,
} from "@codeden/contracts";
import { type ReactNode, useId } from "react";
import { Field } from "@/components/automations/form-bits";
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
  { id: "builder", label: "Review on the builder's provider and model" },
  { id: "any", label: "Review on any available provider" },
  { id: "wait", label: "Wait until it is available again" },
];

/** What a review does while its chosen provider can't run, by `reviewerFallback`. */
const REVIEWS_MEANWHILE: Record<ReviewerFallback, string> = {
  builder: "reviews run on the builder's provider and model",
  any: "reviews run on any available provider",
  wait: "reviews wait",
};

const SELECT =
  "h-9 w-full rounded-md border border-border bg-background px-2.5 text-[13px] disabled:opacity-60";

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
    <div className="space-y-3 border-t border-border pt-4" data-testid="agents-tuning">
      <div>
        <p className="text-[13px] font-medium">Agents</p>
        <p className="text-3xs text-muted-foreground">
          A reviewer on a different provider from the builder gives the most independent review.
          Docs builds can run on a cheaper model. Providers that aren't signed in, are too old to
          run or are at their usage limit are skipped.
        </p>
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <AgentPicker
          id={`${id}-b`}
          label="Builder"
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
          provider={value.docsBuilderProvider ?? ""}
          model={value.docsBuilderModel}
          effort={value.docsBuilderEffort}
          autoValue=""
          autoLabel="Same as builders"
          hint="Builds of docs items (READMEs, guides, comments). Same as builders: they build on the builder's provider, model and effort. Feature and bug builds always use the builder's."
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
          provider={value.reviewerProvider}
          model={value.reviewerModel}
          effort={value.reviewerEffort}
          autoLabel="Automatic (a different provider from the builder)"
          meanwhile={REVIEWS_MEANWHILE[value.reviewerFallback]}
          onChange={(reviewerProvider, reviewerModel, reviewerEffort) =>
            onChange({ ...value, reviewerProvider, reviewerModel, reviewerEffort })
          }
        />
      </div>
      <Field
        label="When the reviewer's provider is unavailable"
        htmlFor={`${id}-fb`}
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
      </Field>
    </div>
  );
}

/**
 * A "<label> provider" picker and its "<label> model" picker, side by side in the settings grid,
 * and, with `effort`, a "<label> effort" picker after them. Changing the provider resets the
 * model to the provider's default, and changing either resets the effort to the model's default.
 */
export function AgentPicker({
  id,
  label,
  provider,
  model,
  effort,
  autoValue = "auto",
  autoLabel,
  hint,
  meanwhile,
  onChange,
}: {
  id: string;
  /** "Builder": the pickers read "Builder provider", "Builder model" and "Builder effort". */
  label: string;
  provider: string;
  model: string | null;
  /** The reasoning effort (null: the model's default); left out, no effort picker. */
  effort?: ReasoningEffort | null;
  /** The value of the first option, which keeps the default ("auto"). */
  autoValue?: string;
  autoLabel?: string;
  hint?: string;
  /** What happens while the chosen provider can't run, e.g. "reviews wait". */
  meanwhile: string;
  onChange: (provider: string, model: string | null, effort: ReasoningEffort | null) => void;
}) {
  const providers = useSnapshotData((s) => s.runner.providers, []);
  const checks = useSetupStatus({ staleTime: 60_000 }).data?.checks;
  const chosen = providers.find((p) => p.id === provider);
  return (
    <>
      <ProviderSelect
        id={`${id}p`}
        label={`${label} provider`}
        providers={providers}
        checks={checks}
        value={provider}
        autoValue={autoValue}
        autoLabel={autoLabel}
        hint={hint}
        meanwhile={meanwhile}
        onChange={(next) => onChange(next, null, null)}
      />
      <ModelSelect
        id={`${id}m`}
        label={`${label} model`}
        provider={chosen}
        value={model}
        onChange={(next) => onChange(provider, next, null)}
      />
      {effort !== undefined && (
        <EffortSelect
          id={`${id}e`}
          label={`${label} effort`}
          provider={chosen}
          model={model}
          value={effort}
          onChange={(next) => onChange(provider, model, next)}
        />
      )}
    </>
  );
}

function ProviderSelect({
  id,
  label,
  providers,
  checks,
  value,
  autoValue = "auto",
  autoLabel = "Automatic",
  hint,
  meanwhile,
  onChange,
}: {
  id: string;
  label: string;
  providers: ProviderInfo[];
  checks: readonly SetupCheck[] | undefined;
  value: string;
  autoValue?: string;
  autoLabel?: string;
  hint?: string;
  /** What happens while the chosen provider can't run, e.g. "reviews wait". */
  meanwhile: string;
  onChange: (provider: string) => void;
}) {
  const chosen = providers.find((p) => p.id === value);
  const availability = chosen ? providerAvailability(chosen.id, checks) : null;
  let help: ReactNode;
  if (chosen && availability && !availability.ready) {
    // A CLI too old says which version it needs: "Gemini CLI 0.36.0 is too old (needs 0.68.0+)".
    const why =
      availability.reason === TOO_OLD && availability.detail
        ? availability.detail
        : `${chosen.displayName}: ${lowerFirst(availability.reason ?? "Not ready")}`;
    help = (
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
  return (
    <Field label={label} htmlFor={id} hint={hint} help={help}>
      <select id={id} className={SELECT} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value={autoValue}>{autoLabel}</option>
        {providers.map((p) => (
          <option key={p.id} value={p.id}>
            {providerOptionLabel(p.displayName, providerAvailability(p.id, checks))}
          </option>
        ))}
        {!chosen && value !== autoValue && <option value={value}>{value} (not connected)</option>}
      </select>
    </Field>
  );
}

function ModelSelect({
  id,
  label,
  provider,
  value,
  onChange,
}: {
  id: string;
  label: string;
  provider: ProviderInfo | undefined;
  value: string | null;
  onChange: (model: string | null) => void;
}) {
  const models = provider?.models ?? [];
  const known = value === null || models.some((m) => m.id === value);
  return (
    <Field label={label} htmlFor={id}>
      <select
        id={id}
        className={SELECT}
        value={value ?? ""}
        disabled={!provider}
        onChange={(e) => onChange(e.target.value || null)}
      >
        <option value="">{provider ? "Provider default" : "Choose a provider first"}</option>
        {models.map((m) => (
          <option key={m.id} value={m.id}>
            {m.label}
          </option>
        ))}
        {!known && value && <option value={value}>{value}</option>}
      </select>
    </Field>
  );
}

/**
 * The reasoning effort on the chosen provider and model: "Model default" first, then the levels
 * the model offers (as the model picker resolves it). Disabled under Automatic and for a model
 * without effort levels. A saved level the model no longer offers stays listed, so it shows.
 */
function EffortSelect({
  id,
  label,
  provider,
  model,
  value,
  onChange,
}: {
  id: string;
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
    <Field label={label} htmlFor={id} hint={EFFORT_HINT}>
      <select
        id={id}
        className={SELECT}
        value={value ?? ""}
        disabled={levels.length === 0}
        onChange={(e) => onChange((e.target.value || null) as ReasoningEffort | null)}
      >
        <option value="">
          {defaultEffort && levels.length > 0
            ? `Model default (${EFFORT_NAME[defaultEffort]})`
            : "Model default"}
        </option>
        {levels.map((level) => (
          <option key={level} value={level}>
            {EFFORT_NAME[level]}
          </option>
        ))}
        {!known && value && <option value={value}>{EFFORT_NAME[value]} (not offered)</option>}
      </select>
    </Field>
  );
}
