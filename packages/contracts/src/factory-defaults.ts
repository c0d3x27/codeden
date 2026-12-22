import { z } from "zod";
import { ProviderId } from "./common";
import { AutonomyMode, FactoryLimits, MergesPerDay } from "./factory";

/** One factory role's provider and model; `auto` and null keep the factory's own choice. */
export const FactoryAgentDefault = z.object({
  provider: z.union([z.literal("auto"), ProviderId]).default("auto"),
  model: z.string().trim().min(1).max(200).nullable().default(null),
});
export type FactoryAgentDefault = z.infer<typeof FactoryAgentDefault>;

/**
 * Settings → Factory defaults (`Settings.factory.defaults`, §10.1): what a project starts with
 * when it is added. They are copied into the new project once, so changing them later never
 * changes an existing project, and each project can change its own copy. The preferred mode is
 * only what onboarding prepares for: a factory mode never starts without the user's activation.
 */
export const FactoryDefaults = z.object({
  mode: AutonomyMode.default("assisted"),
  builder: FactoryAgentDefault.prefault({}),
  reviewer: FactoryAgentDefault.prefault({}),
  scout: FactoryAgentDefault.prefault({}),
  /** Daily budget in USD; null leaves it unset, and activation then asks for one. */
  dailyBudgetUsd: z.number().positive().nullable().default(null),
  maxConcurrentAgents: z.int().positive().default(2),
  autoMerge: z.boolean().default(false),
  /** Automatic merges per day; null is unlimited. */
  maxMergesPerDay: MergesPerDay,
  /**
   * Prepare local Git projects without a remote for CodeDen's native local factory. Off: they
   * start in Assisted, whatever the preferred mode.
   */
  nativeLocal: z.boolean().default(true),
});
export type FactoryDefaults = z.infer<typeof FactoryDefaults>;

/** The limits a new project starts with; everything the defaults don't cover keeps its own. */
export function limitsFromDefaults(defaults: FactoryDefaults): FactoryLimits {
  return FactoryLimits.parse(applyDefaultLimits(FactoryLimits.parse({}), defaults));
}

/** `limits` with the defaults' budget, concurrency and merge settings put over them. */
export function applyDefaultLimits(
  limits: FactoryLimits,
  defaults: FactoryDefaults,
): FactoryLimits {
  return {
    ...limits,
    maxConcurrentSessions: defaults.maxConcurrentAgents,
    autoMerge: defaults.autoMerge,
    maxMergesPerDay: defaults.maxMergesPerDay,
    dailyBudget:
      defaults.dailyBudgetUsd === null
        ? limits.dailyBudget
        : { ...limits.dailyBudget, usd: defaults.dailyBudgetUsd },
  };
}

/** The defaults' agents as factory tuning (`FactoryTuningPatch`). */
export function tuningFromDefaults(defaults: FactoryDefaults) {
  return {
    builderProvider: defaults.builder.provider,
    builderModel: defaults.builder.model,
    reviewerProvider: defaults.reviewer.provider,
    reviewerModel: defaults.reviewer.model,
    scoutProvider: defaults.scout.provider,
    scoutModel: defaults.scout.model,
  };
}
