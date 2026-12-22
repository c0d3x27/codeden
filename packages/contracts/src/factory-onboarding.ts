import { z } from "zod";
import { Id, Timestamp } from "./common";
import { AutonomyMode, FactoryLimits } from "./factory";
import { ProjectCheck } from "./project-config";

/**
 * Preparing a local Git project for the factory (§10.1): the project manager drafts the vision
 * and `.codeden/project.json` from what the user described, commits them, and asks for one
 * activation. Only the user's `POST /api/projects/:id/onboarding/activate` turns the factory on.
 */

/** The project manager's request that the user reviews and activates the factory. */
export const FactoryActivationProposal = z.object({
  mode: z.enum(["software_factory", "dark_factory"]),
  /** The base commit holding the vision and checks that were reviewed. */
  headSha: z.string(),
  /** What was ready when it was asked (`ProjectOnboarding.fingerprint`). */
  fingerprint: z.string(),
  summary: z.string().max(2000),
  sessionId: Id,
  requestedAt: Timestamp,
});
export type FactoryActivationProposal = z.infer<typeof FactoryActivationProposal>;

/** Onboarding state saved with the project's loop (`FactoryLoop.onboarding`). */
export const FactoryOnboardingRecord = z.object({
  targetMode: AutonomyMode,
  /** When the global factory defaults were copied into the project; null when they weren't. */
  defaultsAppliedAt: Timestamp.nullable(),
  /**
   * SHA-256 of the files as the project manager last wrote them. A file that no longer matches
   * holds the user's own words, which a redraft must not weaken or overwrite.
   */
  drafts: z.object({ vision: z.string().optional(), config: z.string().optional() }).prefault({}),
  proposal: FactoryActivationProposal.nullable().default(null),
  activatedAt: Timestamp.nullable().default(null),
});
export type FactoryOnboardingRecord = z.infer<typeof FactoryOnboardingRecord>;

/** A toolchain found in the repository, with the file that proves it. */
export const DetectedToolchain = z.object({
  name: z.string(),
  evidence: z.string(),
  suggestedSetup: z.array(z.string()),
  suggestedChecks: z.array(z.string()),
});
export type DetectedToolchain = z.infer<typeof DetectedToolchain>;

export const OnboardingRequirement = z.object({
  id: z.enum(["repository", "clean", "vision", "checks", "budget", "agents", "runtime"]),
  label: z.string(),
  ok: z.boolean(),
  /** What is missing and how to resolve it; null when there is nothing to add. */
  detail: z.string().nullable(),
});
export type OnboardingRequirement = z.infer<typeof OnboardingRequirement>;

/** `committed`: the file on disk is the one on the base branch. */
export const OnboardingFileState = z.enum(["missing", "uncommitted", "committed", "invalid"]);
export type OnboardingFileState = z.infer<typeof OnboardingFileState>;

const Agent = z.object({ provider: z.string(), model: z.string().nullable() });

/** `GET /api/projects/:id/onboarding`. */
export const ProjectOnboarding = z.object({
  projectId: Id,
  /** The preferred mode the project is prepared for. */
  targetMode: AutonomyMode,
  /** The project was prepared, or was added with factory defaults: its pages show the setup. */
  started: z.boolean(),
  /** The global factory defaults were copied into this project. */
  defaultsApplied: z.boolean(),
  repository: z.object({
    branch: z.string().nullable(),
    headSha: z.string().nullable(),
    /** No tracked or untracked file besides CodeDen's own `.codeden/` folder. */
    empty: z.boolean(),
    trackedFiles: z.int().nonnegative(),
    /** The first files, for a quick look. */
    files: z.array(z.string()),
    /** Changed files that aren't part of onboarding. */
    otherChanges: z.array(z.string()),
    hasRemote: z.boolean(),
  }),
  vision: z.object({
    path: z.string(),
    state: OnboardingFileState,
    contents: z.string().nullable(),
  }),
  config: z.object({
    path: z.string(),
    state: OnboardingFileState,
    setup: z.array(z.string()),
    checks: z.array(ProjectCheck),
    problems: z.array(z.string()),
  }),
  toolchains: z.array(DetectedToolchain),
  settings: z.object({
    limits: FactoryLimits,
    agents: z.object({ builder: Agent, reviewer: Agent, scout: Agent }),
  }),
  requirements: z.array(OnboardingRequirement),
  ready: z.boolean(),
  /** Hash of the commit, mode, limits and agents shown here; activation must name it. */
  fingerprint: z.string(),
  /** The project manager's open activation request, null when there is none. */
  proposal: FactoryActivationProposal.nullable(),
});
export type ProjectOnboarding = z.infer<typeof ProjectOnboarding>;

/**
 * `POST /api/projects/:id/onboarding/activate`: the user's one consent, to exactly what
 * `GET .../onboarding` showed. Refused (409) once any of it has changed.
 */
export const ActivateOnboardingRequest = z.object({
  fingerprint: z.string().min(1),
  confirmed: z.literal(true),
});
export type ActivateOnboardingRequest = z.infer<typeof ActivateOnboardingRequest>;
