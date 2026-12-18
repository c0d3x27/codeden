import {
  checksOf,
  type FactoryLimits,
  type FactoryTuning,
  type Project,
  ProjectConfigFile,
} from "@codeden/contracts";
import { sameRealPath } from "../projects/detect";
import type { RunnerPort } from "../runner-port";
import { budgetSpend, type FactoryContext } from "./context";
import { localModelBlocker } from "./local-model-readiness";
import { localGit } from "./local-revision";
import { inspectLocalVision } from "./local-vision";
import { budgetExceeded, hasBudget, localDay } from "./policy";

/** Production entry requires a real clean base, committed policy and exact local models. */
export async function localActivationBlocker(
  ctx: FactoryContext,
  runner: RunnerPort,
  project: Project,
  limits: FactoryLimits,
  tuning: FactoryTuning,
  dark = false,
): Promise<string | null> {
  if (
    project.kind !== "local" ||
    !project.isGitRepo ||
    project.archivedAt ||
    project.execution.backend !== "local" ||
    !project.defaultBranch
  ) {
    return "An unarchived local Git project with local execution is required";
  }
  if (
    tuning.builderProvider !== "opencode" ||
    tuning.reviewerProvider !== "opencode" ||
    !tuning.builderModel ||
    !tuning.reviewerModel ||
    tuning.builderModel === "default" ||
    tuning.reviewerModel === "default"
  ) {
    return "Select explicit OpenCode models for both roles";
  }
  if (
    !hasBudget(limits) ||
    budgetExceeded(budgetSpend(ctx, project.id, localDay(ctx.now()), limits), limits)
  ) {
    return "Set a daily budget with remaining allowance";
  }
  const git = (args: string[]) => localGit(ctx.exec, project.path, args);
  const [root, branch, head, remotes, status] = await Promise.all([
    git(["rev-parse", "--show-toplevel"]),
    git(["symbolic-ref", "--short", "HEAD"]),
    git(["rev-parse", "HEAD"]),
    git(["remote"]),
    git(["status", "--porcelain=v1", "--untracked-files=all", "--ignore-submodules=none"]),
  ]);
  if (
    [root, branch, head, remotes, status].some((r) => r.code !== 0) ||
    !sameRealPath(root.stdout.trim(), project.path) ||
    branch.stdout.trim() !== project.defaultBranch ||
    remotes.stdout.trim() ||
    status.stdout
  ) {
    return "A clean local base checkout without remotes is required";
  }
  const vision = await inspectLocalVision(ctx.exec, project);
  if (vision.state !== "committed" || vision.baseSha !== head.stdout.trim()) {
    return "Commit the saved project vision to the base branch first";
  }
  const sha = vision.baseSha;
  const [entry, config] = await Promise.all([
    git(["ls-tree", "-z", sha, "--", ".codeden/project.json"]),
    git(["show", `${sha}:.codeden/project.json`]),
  ]);
  if (
    entry.code !== 0 ||
    !/^100(?:644|755) blob [0-9a-f]{40,64}\t/.test(entry.stdout) ||
    config.code !== 0 ||
    config.stdout.length >= 1024 * 1024
  ) {
    return "Commit a regular .codeden/project.json with local checks";
  }
  try {
    const parsed = ProjectConfigFile.safeParse(JSON.parse(config.stdout));
    if (!parsed.success || !checksOf(parsed.data).length) return "Configure committed local checks";
  } catch {
    return "The committed local check configuration is invalid";
  }
  if (dark) {
    const scout = {
      provider: tuning.scoutProvider,
      model: tuning.scoutModel,
      effort: null,
      speed: tuning.scoutSpeed,
    };
    if (scout.provider !== "opencode" || !scout.model || scout.model === "default") {
      return "Select an explicit OpenCode scout model";
    }
    const blocker = await localModelBlocker(ctx, runner, project, scout, scout);
    if (blocker) return blocker;
  }
  return localModelBlocker(
    ctx,
    runner,
    project,
    {
      provider: tuning.builderProvider,
      model: tuning.builderModel,
      effort: tuning.builderEffort,
      speed: tuning.builderSpeed,
    },
    {
      provider: tuning.reviewerProvider,
      model: tuning.reviewerModel,
      effort: tuning.reviewerEffort,
      speed: tuning.reviewerSpeed,
    },
  );
}
