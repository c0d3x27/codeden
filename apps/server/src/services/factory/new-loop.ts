import { isDeepStrictEqual } from "node:util";
import {
  type AutonomyMode,
  FactoryDefaults,
  type FactoryLoop,
  FactoryOnboardingRecord,
  FactoryTuning,
  type Project,
  ScoutState,
  tuningFromDefaults,
} from "@codeden/contracts";
import { localDay } from "./policy";

/** A project's loop before anything ran: idle, with default tuning. */
export function newLoop(projectId: string, now: Date): FactoryLoop {
  return {
    projectId,
    state: "idle",
    pausedReason: null,
    consecutiveFailures: 0,
    day: localDay(now),
    mergesToday: 0,
    discovery: [],
    nextArea: 0,
    lastDiscoveryAt: null,
    scout: ScoutState.parse({}),
    lastDigestDay: null,
    enabledAt: null,
    seenFailedShas: [],
    fastMergeHold: null,
    tuning: FactoryTuning.parse({}),
    drain: null,
    failedSessionsSweptAt: null,
    holds: [],
    budgetReset: null,
    lastTickAt: null,
    updatedAt: now.toISOString(),
  };
}

/** The mode a project is prepared for: never a factory mode for native local work switched off. */
export function preferredMode(project: Project, defaults: FactoryDefaults): AutonomyMode {
  return project.kind === "local" && !defaults.nativeLocal ? "assisted" : defaults.mode;
}

/** `loop` with the defaults' agents and preferred mode copied in; the factory stays off. */
export function withDefaults(
  loop: FactoryLoop,
  project: Project,
  defaults: FactoryDefaults,
  now: Date,
): FactoryLoop {
  return {
    ...loop,
    tuning: { ...loop.tuning, ...tuningFromDefaults(defaults) },
    onboarding: FactoryOnboardingRecord.parse({
      ...loop.onboarding,
      targetMode: preferredMode(project, defaults),
      defaultsAppliedAt: now.toISOString(),
      proposal: null,
    }),
    updatedAt: now.toISOString(),
  };
}

/** A new project's loop when the user saved factory defaults; undefined when there are none. */
export function inheritDefaults(
  project: Project,
  defaults: FactoryDefaults,
  now: Date,
): FactoryLoop | undefined {
  if (isDeepStrictEqual(defaults, FactoryDefaults.parse({}))) return undefined;
  return withDefaults(newLoop(project.id, now), project, defaults, now);
}
