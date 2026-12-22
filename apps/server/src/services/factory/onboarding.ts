import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  applyDefaultLimits,
  checksOf,
  type FactoryLimits,
  type FactoryLoop,
  FactoryOnboardingRecord,
  type FactoryTuning,
  isFactoryMode,
  type OnboardingFileState,
  type OnboardingRequirement,
  type Project,
  type ProjectOnboarding,
  parseProjectConfig,
} from "@codeden/contracts";
import type { EventStore } from "../../events/store";
import { conflict } from "../errors";
import { sameRealPath } from "../projects/detect";
import type { RunnerPort } from "../runner-port";
import { budgetSpend, type FactoryContext } from "./context";
import { localActivationBlocker } from "./local-activation";
import { changedPaths, commitLocalFiles, normalize, safeLocalFile } from "./local-commit";
import type { LocalForge } from "./local-forge";
import { localModelBlocker } from "./local-model-readiness";
import { localGit } from "./local-revision";
import { safeVisionPath } from "./local-vision";
import { preferredMode, withDefaults } from "./new-loop";
import {
  CONFIG_PATH,
  type ConfigDraft,
  contentHash,
  keepProtectedAreas,
  mergeConfig,
  readIfPresent,
  visionProblem,
  writeProjectFile,
} from "./onboarding-files";
import { budgetExceeded, hasBudget, localDay } from "./policy";
import { detectToolchains } from "./toolchains";
import { VISION_TEMPLATE } from "./vision";

export interface OnboardingDeps {
  ctx: FactoryContext;
  events: EventStore;
  runner: RunnerPort;
  forge: LocalForge;
  /** Runs after the project's queued ticks and loop changes (`FactoryService.serialize`). */
  serialize: <T>(projectId: string, what: string, run: () => Promise<T> | T) => Promise<T>;
}

export const activationInboxId = (projectId: string) => `inbox:factory-activation:${projectId}`;

const FILES_SHOWN = 60;

/** The mode, limits, agents and commit an activation starts with; what the user consents to. */
export function activationFingerprint(
  headSha: string | null,
  mode: string,
  limits: FactoryLimits,
  tuning: FactoryTuning,
): string {
  return createHash("sha256")
    .update(JSON.stringify([headSha, mode, limits, tuning]))
    .digest("hex");
}

/**
 * Prepares a local Git project for the native factory (§10.1): the project manager's tools and
 * the onboarding card share it. It writes and commits only the vision and
 * `.codeden/project.json`, and it never turns the factory on: that is `FactoryService`'s, on the
 * user's own request.
 */
export class ProjectOnboardingService {
  constructor(private readonly deps: OnboardingDeps) {}

  private project(projectId: string): Project {
    const project = this.deps.ctx.projects.get(projectId);
    if (
      project.kind !== "local" ||
      !project.isGitRepo ||
      this.deps.ctx.github.isGithubProject(projectId)
    ) {
      throw conflict("Local Git project required", "not_a_local_git_project");
    }
    return project;
  }

  /** The project, when nothing the factory runs could be affected by changing its setup. */
  private editable(projectId: string): Project {
    const project = this.project(projectId);
    this.deps.ctx.projects.assertNotPurging(projectId);
    if (
      project.archivedAt ||
      project.execution.backend !== "local" ||
      isFactoryMode(project.autonomyMode) ||
      this.deps.forge.checks.hasUnfinished(projectId) ||
      this.deps.forge.merges
        .history(projectId)
        .some((a) => a.state === "prepared" || a.state === "uncertain")
    ) {
      throw conflict(
        "The project is in a factory mode, archived or has unfinished local operations; only the user can change its setup now",
        "local_admission",
      );
    }
    return project;
  }

  private loop(project: Project): { loop: FactoryLoop; record: FactoryOnboardingRecord } {
    const loop = this.deps.ctx.store.loopOrNew(project.id, this.deps.ctx.now());
    const defaults = this.deps.ctx.settings.get().factory.defaults;
    const record =
      loop.onboarding ??
      FactoryOnboardingRecord.parse({
        targetMode: preferredMode(project, defaults),
        defaultsAppliedAt: null,
      });
    return { loop, record };
  }

  private saveRecord(project: Project, patch: Partial<FactoryOnboardingRecord>): void {
    const { loop, record } = this.loop(project);
    this.deps.ctx.store.saveLoop({ ...loop, onboarding: { ...record, ...patch } });
  }

  /** Everything the project has and still needs, read from the checkout now. */
  async inspect(projectId: string): Promise<ProjectOnboarding> {
    const { ctx, runner } = this.deps;
    const project = this.project(projectId);
    const { loop, record } = this.loop(project);
    const git = (args: string[]) => localGit(ctx.exec, project.path, args);
    const [root, branch, head, remotes, tracked, listed, changed] = await Promise.all([
      git(["rev-parse", "--show-toplevel"]),
      git(["symbolic-ref", "--short", "HEAD"]),
      git(["rev-parse", "--verify", "--quiet", "HEAD"]),
      git(["remote"]),
      git(["ls-files", "-z"]),
      git(["ls-files", "-z", "--cached", "--others", "--exclude-standard"]),
      changedPaths(ctx.exec, project.path),
    ]);
    const names = (out: string) => [...new Set(out.split("\0").filter(Boolean))];
    const own = (path: string) => path.startsWith(".codeden/");
    const files = names(listed.stdout).filter((path) => existsSync(join(project.path, path)));
    const headSha = head.code === 0 ? head.stdout.trim() || null : null;
    const hasRemote = remotes.code !== 0 || Boolean(remotes.stdout.trim());

    const visionPath = safeVisionPath(project);
    const vision = readIfPresent(join(project.path, visionPath));
    const config = readIfPresent(join(project.path, safeLocalFile(project, CONFIG_PATH)));
    const parsed = config === null ? { config: null, problems: [] } : parseProjectConfig(config);
    const stateOf = async (
      path: string,
      contents: string | null,
      problem: boolean,
    ): Promise<OnboardingFileState> => {
      if (contents === null) return "missing";
      if (problem) return "invalid";
      const blob = headSha ? await git(["show", `${headSha}:${path}`]) : null;
      return blob?.code === 0 && normalize(blob.stdout) === normalize(contents)
        ? "committed"
        : "uncommitted";
    };
    const problem = vision === null ? null : visionProblem(vision);
    const [visionState, configState] = await Promise.all([
      stateOf(visionPath, vision, problem !== null),
      stateOf(CONFIG_PATH, config, parsed.config === null),
    ]);
    const checks = checksOf(parsed.config);
    const otherChanges = (changed ?? []).filter((p) => p !== visionPath && p !== CONFIG_PATH);

    const { tuning } = loop;
    const limits = project.factoryLimits;
    const dark = record.targetMode === "dark_factory";
    const agent = (role: "builder" | "reviewer" | "scout") => ({
      provider: tuning[`${role}Provider`],
      model: tuning[`${role}Model`],
    });
    const agents = {
      builder: agent("builder"),
      reviewer: agent("reviewer"),
      scout: agent("scout"),
    };
    const unset = (["builder", "reviewer", ...(dark ? (["scout"] as const) : [])] as const).filter(
      (role) =>
        agents[role].provider !== "opencode" ||
        !agents[role].model ||
        agents[role].model === "default",
    );
    const commit = "It is saved but not committed: commit the project setup";
    const fileDetail = (state: OnboardingFileState, missing: string, invalid: string) =>
      state === "committed"
        ? null
        : state === "missing"
          ? missing
          : state === "invalid"
            ? invalid
            : commit;
    const onBase =
      root.code === 0 &&
      sameRealPath(root.stdout.trim(), project.path) &&
      branch.stdout.trim() === project.defaultBranch;
    const budgetOk =
      hasBudget(limits) &&
      !budgetExceeded(budgetSpend(ctx, projectId, localDay(ctx.now()), limits), limits);
    const choice = (role: "builder" | "reviewer" | "scout") => ({
      ...agents[role],
      effort: role === "scout" ? null : tuning[`${role}Effort`],
      speed: tuning[`${role}Speed`],
    });
    const runtime = unset.length
      ? "Choose the agents first"
      : ((await localModelBlocker(ctx, runner, project, choice("builder"), choice("reviewer"))) ??
        (dark
          ? await localModelBlocker(ctx, runner, project, choice("scout"), choice("scout"))
          : null));
    const need = (
      id: OnboardingRequirement["id"],
      label: string,
      detail: string | null,
    ): OnboardingRequirement => ({ id, label, ok: detail === null, detail });
    const requirements = [
      need(
        "repository",
        "Local Git repository",
        hasRemote
          ? "The native local factory works only without a Git remote"
          : project.archivedAt || project.execution.backend !== "local"
            ? "The project must be active and run its sessions on this computer"
            : onBase
              ? null
              : `Check out the project's base branch (${project.defaultBranch ?? "none is set"})`,
      ),
      need(
        "vision",
        "Project vision",
        fileDetail(
          visionState,
          "Describe the application so the vision can be written",
          problem ?? "The vision is not usable",
        ),
      ),
      need(
        "checks",
        "Automated checks",
        configState === "committed" && !checks.length
          ? `${CONFIG_PATH} has no checks`
          : fileDetail(
              configState,
              `${CONFIG_PATH} with at least one check is missing`,
              parsed.problems.join("; "),
            ),
      ),
      need(
        "clean",
        "Clean checkout",
        changed === null
          ? "Git could not list the checkout's changes"
          : otherChanges.length
            ? `Commit or remove these files first: ${otherChanges.slice(0, 10).join(", ")}${otherChanges.length > 10 ? ` and ${otherChanges.length - 10} more` : ""}`
            : null,
      ),
      need(
        "budget",
        "Daily budget",
        budgetOk
          ? null
          : hasBudget(limits)
            ? "Today's budget is used up"
            : "Set a daily budget in the project or in Settings → Factory defaults",
      ),
      need(
        "agents",
        "Factory agents",
        unset.length
          ? `Choose OpenCode and an exact model for the ${unset.join(", ")} in the project or in Settings → Factory defaults`
          : null,
      ),
      need("runtime", "Local models", runtime),
    ];
    return {
      projectId,
      targetMode: record.targetMode,
      started: loop.onboarding !== undefined,
      defaultsApplied: record.defaultsAppliedAt !== null,
      repository: {
        branch: branch.code === 0 ? branch.stdout.trim() : null,
        headSha,
        empty: files.every(own),
        trackedFiles: names(tracked.stdout).length,
        files: files.slice(0, FILES_SHOWN),
        otherChanges,
        hasRemote,
      },
      vision: { path: visionPath, state: visionState, contents: vision },
      config: {
        path: CONFIG_PATH,
        state: configState,
        setup: parsed.config?.setup ?? [],
        checks,
        problems: parsed.problems,
      },
      toolchains: detectToolchains(project.path, files),
      settings: { limits, agents },
      requirements,
      ready: isFactoryMode(record.targetMode) && requirements.every((r) => r.ok),
      fingerprint: activationFingerprint(headSha, record.targetMode, limits, tuning),
      proposal: record.proposal,
    };
  }

  /** Common runtimes that answer on this computer, with the version each one prints. */
  async installedRuntimes(projectId: string): Promise<Record<string, string>> {
    const { path } = this.project(projectId);
    const probes = [
      ["node", "--version"],
      ["npm", "--version"],
      ["python", "--version"],
      ["go", "version"],
      ["cargo", "--version"],
      ["dotnet", "--version"],
    ] as const;
    const found = await Promise.all(
      probes.map(async ([tool, arg]) => {
        const r = await this.deps.ctx.exec(tool, [arg], { cwd: path, timeoutMs: 10_000 });
        const version = r.code === 0 ? (r.stdout.trim().split(/\r?\n/)[0] ?? "") : "";
        return version ? ([[tool, version]] as const) : [];
      }),
    );
    return Object.fromEntries(found.flat());
  }

  /** The mode activation would turn on. */
  targetMode(projectId: string) {
    return this.loop(this.project(projectId)).record.targetMode;
  }

  saveVision(projectId: string, contents: string): Promise<{ path: string; restored: string[] }> {
    return this.deps.serialize(projectId, "draft vision", async () => {
      const project = this.editable(projectId);
      const problem = visionProblem(contents);
      if (problem) throw conflict(`${problem}. The vision was not saved.`, "invalid_vision");
      const path = safeVisionPath(project);
      const current = readIfPresent(join(project.path, path));
      const { record } = this.loop(project);
      await this.assertReplaceable(project, path, current, record.drafts.vision);
      const next = keepProtectedAreas(contents, current?.trim() ? current : null);
      this.editable(projectId);
      writeProjectFile(project.path, path, next.contents);
      this.saveRecord(project, {
        drafts: { ...record.drafts, vision: contentHash(next.contents) },
        proposal: null,
      });
      return { path, restored: next.restored };
    });
  }

  saveConfig(projectId: string, draft: ConfigDraft): Promise<{ contents: string; kept: string[] }> {
    return this.deps.serialize(projectId, "draft project config", async () => {
      const project = this.editable(projectId);
      const path = safeLocalFile(project, CONFIG_PATH);
      const current = readIfPresent(join(project.path, path));
      const { record } = this.loop(project);
      const own = current !== null && contentHash(current) === record.drafts.config;
      const files = await localGit(this.deps.ctx.exec, project.path, [
        "ls-files",
        "-z",
        "--cached",
        "--others",
        "--exclude-standard",
      ]);
      const next = mergeConfig(current, draft, {
        own,
        files: files.stdout.split("\0").filter(Boolean),
      });
      this.editable(projectId);
      writeProjectFile(project.path, path, next.contents);
      this.saveRecord(project, {
        // Checks somebody else wrote stay theirs, however often the draft is rewritten.
        drafts: {
          ...record.drafts,
          config: next.kept.length ? undefined : contentHash(next.contents),
        },
        proposal: null,
      });
      return next;
    });
  }

  /** Refuse to replace words the user wrote and Git can't bring back. */
  private async assertReplaceable(
    project: Project,
    path: string,
    current: string | null,
    draft: string | undefined,
  ): Promise<void> {
    if (!current?.trim() || contentHash(current) === draft) return;
    if (normalize(current).trim() === VISION_TEMPLATE.trim()) return;
    const blob = await localGit(this.deps.ctx.exec, project.path, ["show", `HEAD:${path}`]);
    if (blob.code === 0 && normalize(blob.stdout) === normalize(current)) return;
    throw conflict(
      `${path} has uncommitted edits by the user. Commit them first, then change it.`,
      "user_edits",
    );
  }

  /** Commit the vision and the project config, and nothing else, on the base branch. */
  commitSetup(projectId: string): Promise<{ headSha: string; committed: string[] }> {
    const { ctx, serialize } = this.deps;
    return serialize(projectId, "commit project setup", () =>
      ctx.sessions.withQuiescentProject(
        projectId,
        async () => {
          const project = this.editable(projectId);
          const state = await this.inspect(projectId);
          for (const file of [state.vision, state.config]) {
            if (file.state === "missing" || file.state === "invalid") {
              throw conflict(`${file.path} is ${file.state}; save it first`, "setup_incomplete");
            }
          }
          const pending = [state.vision, state.config].filter((f) => f.state === "uncommitted");
          if (!pending.length) {
            return { headSha: state.repository.headSha ?? "", committed: [] };
          }
          if (state.repository.otherChanges.length) {
            throw conflict(
              `The checkout has other changes, which are not part of the setup: ${state.repository.otherChanges.slice(0, 20).join(", ")}. The user has to commit or remove them.`,
              "local_vision_dirty",
            );
          }
          const git = (args: string[]) => localGit(ctx.exec, project.path, args);
          if ((await git(["var", "GIT_COMMITTER_IDENT"])).code !== 0) {
            throw conflict(
              "Git has no user.name and user.email; the user has to set them",
              "git_identity",
            );
          }
          const files = pending.map(({ path }) => ({
            path,
            contents: readIfPresent(join(project.path, path)) ?? "",
          }));
          const paths = files.map((f) => f.path);
          if ((await git(["check-ignore", "-q", "--no-index", "--", ...paths])).code === 0) {
            throw conflict(
              `Git ignores ${paths.join(" or ")}; the user has to change .gitignore`,
              "setup_ignored",
            );
          }
          const committedBefore = [state.vision, state.config].some((f) => f.state === "committed");
          const headSha = await commitLocalFiles(ctx.exec, project, {
            baseSha: state.repository.headSha,
            files,
            message: committedBefore ? "Update project setup" : "Add project vision and checks",
            assertCurrent: () => {
              if (JSON.stringify(this.editable(projectId)) !== JSON.stringify(project)) {
                throw conflict("The project changed while committing", "local_admission");
              }
            },
          });
          return { headSha, committed: paths };
        },
        { exceptPm: true },
      ),
    );
  }

  /** Copy the user's saved defaults into an existing project, on their request. */
  applyDefaults(projectId: string): Promise<void> {
    return this.deps.serialize(projectId, "apply factory defaults", () => {
      const { ctx, events } = this.deps;
      const project = this.editable(projectId);
      const defaults = ctx.settings.get().factory.defaults;
      const loop = withDefaults(this.loop(project).loop, project, defaults, ctx.now());
      const next = {
        ...project,
        factoryLimits: applyDefaultLimits(project.factoryLimits, defaults),
        updatedAt: ctx.now().toISOString(),
      } as Project;
      events.append([
        { type: "project.updated", sessionId: null, payload: { project: next } },
        { type: "factory.loop.updated", sessionId: null, payload: { loop } },
      ]);
    });
  }

  /**
   * Ask the user to activate, once everything is ready. Returns what is missing instead when it
   * isn't. This records a request and an inbox item; it can't activate anything.
   */
  requestActivation(
    projectId: string,
    sessionId: string,
    summary: string,
  ): Promise<{ requested: boolean; missing: string[]; state: ProjectOnboarding }> {
    return this.deps.serialize(projectId, "request activation", async () => {
      const { ctx, runner } = this.deps;
      const project = this.editable(projectId);
      const state = await this.inspect(projectId);
      const mode = state.targetMode;
      const missing = state.requirements.filter((r) => !r.ok).map((r) => `${r.label}: ${r.detail}`);
      if (!isFactoryMode(mode)) {
        missing.unshift(
          "Preferred mode: it is not a factory mode; the user chooses it in Settings → Factory defaults",
        );
      }
      const { loop } = this.loop(project);
      if (!missing.length) {
        const blocker = await localActivationBlocker(
          ctx,
          runner,
          project,
          project.factoryLimits,
          loop.tuning,
          mode === "dark_factory",
        );
        if (blocker) missing.push(blocker);
      }
      if (missing.length || !isFactoryMode(mode) || !state.repository.headSha) {
        return { requested: false, missing, state };
      }
      const now = ctx.now().toISOString();
      const proposal = {
        mode: mode as "software_factory" | "dark_factory",
        headSha: state.repository.headSha,
        fingerprint: state.fingerprint,
        summary,
        sessionId,
        requestedAt: now,
      };
      this.saveRecord(project, { proposal });
      const id = activationInboxId(projectId);
      ctx.inbox.put({
        id,
        kind: "message",
        status: "open",
        priority: "normal",
        notify: "needs_you",
        title: `${project.name} is ready: review and activate ${mode === "dark_factory" ? "Dark factory" : "Software factory"}`,
        body: summary,
        projectId,
        sessionId,
        threadId: null,
        itemId: null,
        requestId: null,
        issue: null,
        pr: null,
        automationRunId: null,
        createdAt: ctx.inbox.find(id)?.createdAt ?? now,
        updatedAt: now,
        resolvedAt: null,
        resolution: null,
      });
      return { requested: true, missing: [], state: { ...state, proposal } };
    });
  }

  /** The user's consent must name exactly what the project would start with now. */
  async assertFingerprint(project: Project, mode: string, fingerprint: string): Promise<void> {
    const { loop, record } = this.loop(project);
    const head = await localGit(this.deps.ctx.exec, project.path, [
      "rev-parse",
      "--verify",
      "--quiet",
      "HEAD",
    ]);
    const now = activationFingerprint(
      head.stdout.trim() || null,
      record.targetMode,
      project.factoryLimits,
      loop.tuning,
    );
    if (record.targetMode !== mode || now !== fingerprint) {
      throw conflict(
        "The project's setup or settings changed; review them again",
        "stale_activation",
      );
    }
  }

  /** The factory was turned on: the request, if there was one, is answered. */
  activated(projectId: string): void {
    const item = this.deps.ctx.inbox.find(activationInboxId(projectId));
    if (item) this.deps.ctx.inbox.close(item, "resolved", { note: "Activated" });
  }
}
