import type {
  FactoryItem,
  FactoryTuning,
  ModelInfo,
  ModelSpeed,
  Project,
  ProviderInfo,
  ReasoningEffort,
  Session,
} from "@codeden/contracts";
import { earliestUntil, untilText } from "./availability";
import type { FactoryContext } from "./context";

/**
 * Model routing (§10.1, Provider availability): which provider, model and reasoning effort start
 * a builder or the scout. Feature and bug builds use `builderProvider`/`builderModel`/
 * `builderEffort`; docs builds use the `docsBuilder*` ones when a docs builder is chosen; the scout
 * and its area reviewers use `scoutProvider`/`scoutModel`. Reviewers have their own choice
 * (`reviewer-choice.ts`).
 */

/** The provider and model asked for; `auto`: the project's provider, else the agent role's. */
export interface AgentWanted {
  provider: string;
  /** Null: the provider's default. Applies only to a chosen provider, never to `auto`. */
  model: string | null;
  /** Null or absent: the model's default. Like the model, only with a chosen provider. */
  effort?: ReasoningEffort | null;
  speed?: ModelSpeed | null;
}

/** Where a session starts: `auto` lets the session service pick, as it always has. */
export interface AgentChoice {
  provider: string;
  model: string | null;
  /**
   * The reasoning effort asked for on the chosen provider and model; null: the model's default
   * (always on a fallback provider, and under `auto`). `supportedEffort` drops one the model
   * doesn't offer when the session starts.
   */
  effort: ReasoningEffort | null;
  speed?: ModelSpeed | null;
}

/** No provider can take new work: the note to show while it waits. */
export interface AgentWait {
  waiting: string;
}

/** Who builds an item: docs on the docs builder when one is chosen, the rest on the builder. */
export function builderWanted(
  item: Pick<FactoryItem, "type">,
  tuning: Pick<
    FactoryTuning,
    | "builderProvider"
    | "builderModel"
    | "builderEffort"
    | "builderSpeed"
    | "docsBuilderProvider"
    | "docsBuilderModel"
    | "docsBuilderEffort"
    | "docsBuilderSpeed"
  >,
): AgentWanted {
  if (item.type === "docs" && tuning.docsBuilderProvider) {
    return {
      provider: tuning.docsBuilderProvider,
      model: tuning.docsBuilderModel,
      effort: tuning.docsBuilderEffort,
      speed: tuning.docsBuilderSpeed,
    };
  }
  return {
    provider: tuning.builderProvider,
    model: tuning.builderModel,
    effort: tuning.builderEffort,
    speed: tuning.builderSpeed,
  };
}

/** Where the scout and its area reviewers run: what the settings ask, and where new ones start. */
export interface ScoutAgent {
  wanted: AgentWanted;
  choice: AgentChoice | AgentWait;
}

/** The scout's and its area reviewers' provider and model (`scoutProvider`, `scoutModel`). */
export function scoutAgent(
  ctx: FactoryContext,
  project: Project,
  tuning: Pick<FactoryTuning, "scoutProvider" | "scoutModel" | "scoutSpeed">,
): ScoutAgent {
  const wanted = {
    provider: tuning.scoutProvider,
    model: tuning.scoutModel,
    speed: tuning.scoutSpeed,
  };
  return { wanted, choice: chooseAgent(ctx, project, wanted, "scout") };
}

/**
 * The provider and model to start on: the wanted ones (with the wanted effort) when that provider
 * is available; otherwise another available provider (the project's, then the agent default, then
 * any), with its default model and effort. `auto` stays `auto` while every provider is available.
 * Nothing available: it waits ("Waiting: no build provider available until …", `what` naming
 * the work).
 */
export function chooseAgent(
  ctx: FactoryContext,
  project: Project,
  wanted: AgentWanted,
  what: string,
  trustedBuilder = false,
): AgentChoice | AgentWait {
  const providers = ctx.sessions.providers(project.id);
  const slots = providers.map((id) => ({
    id,
    ...ctx.sessions.placement(project, id, trustedBuilder),
  }));
  const available = slots.filter((s) => !s.reason).map((s) => s.id);
  if (providers.length && !available.length)
    return { waiting: `Waiting for ${what} capacity. ${slots[0]?.reason}` };
  const blocked = ctx.sessions.unavailable(project.id);
  const chosen = wanted.provider !== "auto";
  const warm = slots.find((s) => s.warm && !s.reason);
  if (!chosen && warm) return { provider: warm.id, model: null, effort: null };
  if (blocked.length === 0 && providers.length === available.length) {
    return {
      provider: wanted.provider,
      model: chosen ? wanted.model : null,
      speed: chosen ? wanted.speed : undefined,
      effort: chosen ? (wanted.effort ?? null) : null,
    };
  }
  if (available.length === 0) {
    return {
      waiting: `Waiting: no ${what} provider available${untilText(earliestUntil(blocked))}`,
    };
  }
  if (chosen && available.includes(wanted.provider)) {
    return {
      provider: wanted.provider,
      model: wanted.model,
      speed: wanted.speed,
      effort: wanted.effort ?? null,
    };
  }
  const roleDefault = ctx.settings.get().providers.agent.provider;
  const order = [wanted.provider, project.defaultProvider, roleDefault, ...available];
  const provider = order.find((p): p is string => Boolean(p) && available.includes(p as string));
  return { provider: provider ?? (available[0] as string), model: null, effort: null };
}

/**
 * The effort a session starts with: the one asked for when its provider has reasoning effort
 * and the model (as the model picker resolves it: by id, by the full id an alias runs, else the
 * provider's default model) lists that level; otherwise null, the model's own default. A
 * provider the runner hasn't reported yet, or one that lists no models, lets it through: the
 * provider decides, as for a person's own start.
 */
export function supportedEffort(
  provider: Pick<ProviderInfo, "capabilities" | "models"> | undefined,
  model: string | null,
  effort: ReasoningEffort | null | undefined,
): ReasoningEffort | null {
  if (!effort || !provider) return effort ?? null;
  if (!provider.capabilities.reasoningEffort) return null;
  const { models } = provider;
  const entry =
    models.find((m) => m.id === (model ?? DEFAULT_MODEL_ID)) ??
    (model ? models.find((m) => m.resolvedId === model) : undefined) ??
    models.find((m) => m.isDefault) ??
    models[0];
  if (!entry) return effort;
  return entry.efforts.includes(effort) ? effort : null;
}

/**
 * Whether a long-lived scout or area reviewer session should be replaced by a fresh one before
 * its next round: the settings name a provider (not `auto`, which reuses any session as it always
 * has) and the session doesn't run where a new one would start, on another provider or, when a
 * model is set, another model (`modelMatches`, given the models its provider lists). A model left
 * to the provider's default matches any (sessions keep the default they resolved to). Compared
 * with the choice rather than the settings, so while the chosen provider is unavailable a session
 * on the fallback is kept instead of replaced each round.
 */
export function needsFreshSession(
  session: Pick<Session, "provider" | "model" | "speed">,
  { wanted, choice }: ScoutAgent,
  models: readonly ModelInfo[],
): boolean {
  if (wanted.provider === "auto" || "waiting" in choice || choice.provider === "auto") return false;
  if (session.provider !== choice.provider) return true;
  const model = choice.model
    ? models.find((m) => m.id === choice.model || m.resolvedId === choice.model)
    : (models.find((m) => m.isDefault) ?? models[0]);
  const speed = model?.speeds?.some((s) => s.id === choice.speed) ? choice.speed : null;
  if ((session.speed ?? null) !== speed) return true;
  return choice.model !== null && !modelMatches(models, choice.model, session.model);
}

/** The model id that stands for "the provider's default model", like no model at all. */
const DEFAULT_MODEL_ID = "default";

/** Lowercase words of an id or a name: `claude-opus-5-5` and `Opus 5.5` → `claude opus 5 5`. */
const words = (s: string) =>
  s
    .toLowerCase()
    .replace(/[\s_\-.]+/g, " ")
    .trim();

/**
 * Whether a session runs the model `chosen` names. A session's stored model doesn't stay the id
 * it started with: a provider that lists aliases (Claude Code's `haiku`) reports the full id once
 * the session starts (`claude-haiku-5-5`), and the session takes it. So it matches the chosen id
 * itself; the full id that alias runs today (`ModelInfo.resolvedId`); else, as the model picker
 * does, a versioned label the full id ends with ("Haiku 4.5" for `claude-haiku-4-5`); else, for
 * an alias without a version (before the provider's model list is known), a full id that names
 * it as one of its words. `default`, like no model, is the provider's default, which any matches.
 */
export function modelMatches(
  models: readonly ModelInfo[],
  chosen: string,
  actual: string | null,
): boolean {
  if (chosen === DEFAULT_MODEL_ID || actual === chosen) return true;
  if (!actual) return false;
  const entry = models.find((m) => m.id === chosen);
  if (entry?.resolvedId) return entry.resolvedId === actual;
  const id = words(actual);
  const label = words(entry?.label ?? "");
  if (/\d/.test(label) && (id === label || id.endsWith(` ${label}`))) return true;
  return !/\d/.test(chosen) && id.split(" ").includes(words(chosen));
}
