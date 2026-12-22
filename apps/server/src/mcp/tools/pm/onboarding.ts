import { isFactoryMode, PROJECT_CONFIG_FORMAT, type ProjectOnboarding } from "@codeden/contracts";
import { z } from "zod";
import type { AppServices } from "../../../services/container";
import { defineTool, ToolError } from "../../define";
import { userAskedThisTurn } from "./issue-trust";
import { inLocalProject } from "./local-issues";

/**
 * The project manager prepares a local Git project for the factory with these tools: vision,
 * checks, commit, the user's defaults and one activation request. Every change needs a turn the
 * user started, and none of them can turn the factory on.
 */

interface Caller {
  services: AppServices;
  projectId: string;
  sessionId: string | null;
  caller: "mcp" | "ui";
}

function assertUserAsked({ services, projectId, sessionId, caller }: Caller): string {
  if (!sessionId || !inLocalProject(services, { projectId, sessionId })) {
    throw new ToolError("Only the project manager of a local Git project can do this.");
  }
  if (!userAskedThisTurn(services, { caller, sessionId })) {
    throw new ToolError(
      "Not changed: only a turn the user started may change the project's setup. Tell the user what you would change.",
    );
  }
  return sessionId;
}

/** What is still missing, and the next step, in the words the model needs. */
function progress(state: ProjectOnboarding) {
  return {
    preferredMode: state.targetMode,
    ready: state.ready,
    missing: state.requirements.filter((r) => !r.ok).map((r) => `${r.label}: ${r.detail}`),
  };
}

const common = {
  scope: "project",
  alwaysLoad: true,
  isAvailable: inLocalProject,
} as const;

export const inspectProjectSetup = defineTool({
  ...common,
  roles: ["pm"],
  name: "inspect_project_setup",
  description:
    "Read this local project's setup for the factory: repository files, detected toolchains with the file that proves each, runtimes installed on this computer, the vision, the checks, the project's limits and agents, and what is still missing. Changes nothing. Call it first when the user describes an application or asks to prepare the project.",
  input: z.object({}),
  handler: async (_input, { services, projectId }) => {
    const state = await services.factory.onboarding.inspect(projectId);
    const runtimes = await services.factory.onboarding.installedRuntimes(projectId);
    return {
      ...progress(state),
      repository: state.repository,
      ...(state.toolchains.length
        ? { toolchains: state.toolchains }
        : {
            toolchains: [],
            toolchainNote:
              "No toolchain exists in this repository yet. Say so. Checks you choose for the planned toolchain cannot pass until the factory builds it.",
          }),
      installedRuntimes: runtimes,
      vision: state.vision,
      config: state.config,
      settings: state.settings,
      defaultsApplied: state.defaultsApplied,
      activationRequested: state.proposal !== null,
    };
  },
});

export const saveProjectVision = defineTool({
  ...common,
  roles: ["pm"],
  name: "save_project_vision",
  description:
    "Save the project vision, drafted only from what the user told you. Markdown with `## Goals` (bullets, required), `## Target users`, `## Principles`, `## Out of scope`, `## Quality bar` and `## Protected areas`. Never invent goals: when the user hasn't said what the application is for, ask them. Protected areas that already exist are always kept, and a first vision gets the default ones. The file is saved, not committed.",
  input: z.object({ contents: z.string().trim().min(1).max(100_000) }),
  handler: async ({ contents }, ctx) => {
    assertUserAsked(ctx);
    const { onboarding } = ctx.services.factory;
    const saved = await onboarding.saveVision(ctx.projectId, contents);
    return {
      saved: saved.path,
      ...(saved.restored.length ? { protectedAreasKept: saved.restored } : {}),
      ...progress(await onboarding.inspect(ctx.projectId)),
    };
  },
});

export const saveProjectConfig = defineTool({
  ...common,
  roles: ["pm"],
  name: "save_project_config",
  description: `Create or update \`.codeden/project.json\`. \`checks\` are the commands every factory change must pass before it merges; they run in a fresh checkout, where \`setup\` does not run, so a project with dependencies needs its install command as the first check. Use the repository's own commands when a toolchain is detected. In an empty repository choose commands for the toolchain the user asked for (or the simplest one that fits and is installed) that fail until real tests exist. Commands that always pass are refused, and the user's own checks are kept. Nothing is run: never say the checks pass. The file is saved, not committed.\n\n${PROJECT_CONFIG_FORMAT}`,
  input: z.object({
    checks: z
      .array(z.string().trim().min(1).max(2000))
      .min(1)
      .max(20)
      .describe('Shell commands that pass when they exit 0, e.g. ["npm test"]'),
    setup: z
      .array(z.string().trim().min(1).max(2000))
      .max(20)
      .optional()
      .describe("Commands run in every new worktree, only if the project needs any"),
    devServer: z
      .string()
      .trim()
      .min(1)
      .max(2000)
      .optional()
      .describe("Command that starts the app"),
  }),
  handler: async (draft, ctx) => {
    assertUserAsked(ctx);
    const { onboarding } = ctx.services.factory;
    const saved = await onboarding.saveConfig(ctx.projectId, draft);
    return {
      saved: saved.contents,
      ...(saved.kept.length ? { userChecksKept: saved.kept } : {}),
      note: "These checks have not been run.",
      ...progress(await onboarding.inspect(ctx.projectId)),
    };
  },
});

export const commitProjectSetup = defineTool({
  ...common,
  roles: ["pm"],
  name: "commit_project_setup",
  description:
    "Commit the saved vision and `.codeden/project.json`, and nothing else, to the local base branch. Works in a repository without any commit. Refused while other files are changed or agents are working. Never pushes.",
  input: z.object({}),
  handler: async (_input, ctx) => {
    assertUserAsked(ctx);
    const { onboarding } = ctx.services.factory;
    const result = await onboarding.commitSetup(ctx.projectId);
    return { ...result, ...progress(await onboarding.inspect(ctx.projectId)) };
  },
});

export const applyFactoryDefaults = defineTool({
  ...common,
  roles: ["pm"],
  name: "apply_factory_defaults",
  description:
    "Copy the user's saved factory defaults (agents, budget, concurrency, auto-merge, daily merge limit, preferred mode) into this project, replacing its own values. New projects already have them. For an existing project use it only when the user asks for the defaults.",
  input: z.object({}),
  handler: async (_input, ctx) => {
    assertUserAsked(ctx);
    const { onboarding } = ctx.services.factory;
    const before = await onboarding.inspect(ctx.projectId);
    if (!before.defaultsApplied) await onboarding.applyDefaults(ctx.projectId);
    const state = before.defaultsApplied ? before : await onboarding.inspect(ctx.projectId);
    return {
      applied: !before.defaultsApplied,
      ...(before.defaultsApplied
        ? { note: "The defaults were already copied into this project; its own changes are kept." }
        : {}),
      settings: state.settings,
      ...progress(state),
    };
  },
});

export const requestFactoryActivation = defineTool({
  ...common,
  roles: ["pm"],
  name: "request_factory_activation",
  description:
    "Ask the user to review the setup and activate the factory, once everything is ready. When something is missing it returns what, and you resolve it or explain it to the user. It never activates anything: only the user can, with the Activate button on this project's page. Call it once, then end your turn.",
  input: z.object({
    summary: z
      .string()
      .trim()
      .min(1)
      .max(2000)
      .describe("What will be built and which checks guard it, in a few plain sentences"),
  }),
  handler: async ({ summary }, ctx) => {
    const sessionId = assertUserAsked(ctx);
    const { requested, missing, state } = await ctx.services.factory.onboarding.requestActivation(
      ctx.projectId,
      sessionId,
      summary,
    );
    if (!requested) return { requested, missing };
    return {
      requested,
      mode: isFactoryMode(state.targetMode) ? state.targetMode : null,
      settings: state.settings,
      note: "The user now reviews it and activates it with one click. The factory is still off.",
    };
  },
});
