import {
  type FactoryLoop,
  isFactoryMode,
  type LocalPipelineStep,
  type Project,
} from "@codeden/contracts";
import type { Db } from "../../db/client";
import { errorMessage } from "../errors";
import { sameRealPath } from "../projects/detect";
import { isRemoteRunner, type RunnerPort } from "../runner-port";
import { budgetSpend, type FactoryContext, pauseLoop } from "./context";
import { completeLocalChange } from "./local-completion";
import { finishLocalDrain, localDrainExpired } from "./local-drain";
import type { LocalForge } from "./local-forge";
import { localModelBlocker } from "./local-model-readiness";
import { advanceLocalPipeline } from "./local-pipeline";
import { localGit } from "./local-revision";
import { localScoutBusy, settleLocalScout, startLocalScout } from "./local-scout";
import { budgetExceeded, hasBudget, localDay } from "./policy";

/**
 * Route the existing serialized scheduler to the local backend only after
 * explicit owner activation or an internal acceptance harness.
 */
export async function runLocalTick(
  db: Db,
  ctx: FactoryContext,
  forge: LocalForge,
  runner: RunnerPort,
  project: Project,
  enabled: boolean,
): Promise<FactoryLoop> {
  const before = ctx.store.loopOrNew(project.id, ctx.now());
  if (before.drain && localDrainExpired(ctx, before)) {
    const stopped = await finishLocalDrain(ctx, forge, project, before);
    return ctx.store.saveTick(stopped.loop, ctx.now().toISOString());
  }
  const loop = await localTick(db, ctx, forge, runner, project, enabled);
  if (!loop.drain) return loop;
  const stopped = await finishLocalDrain(
    ctx,
    forge,
    ctx.projects.get(project.id),
    loop,
    loop.localPipeline ?? undefined,
  );
  return ctx.store.saveTick(stopped.loop, ctx.now().toISOString());
}

async function localTick(
  db: Db,
  ctx: FactoryContext,
  forge: LocalForge,
  runner: RunnerPort,
  project: Project,
  enabled: boolean,
): Promise<FactoryLoop> {
  const id = project.id;
  const now = ctx.now();
  const loop = ctx.store.loopOrNew(id, now);
  const save = (step: LocalPipelineStep, state: FactoryLoop["state"]) => {
    const latest = ctx.store.loopOrNew(id, ctx.now());
    const current = ctx.projects.get(id);
    const stopped = current.killSwitch || ctx.settings.get().factory.killSwitch;
    return ctx.store.saveTick(
      {
        ...latest,
        state: stopped
          ? "stopped"
          : latest.state === "paused"
            ? "paused"
            : latest.drain
              ? "draining"
              : state,
        localPipeline: stopped
          ? { state: "stopped", issue: step.issue, detail: "Factory is stopped" }
          : step,
        day: localDay(ctx.now()),
      },
      ctx.now().toISOString(),
    );
  };
  const blocked = (detail: string, issue: LocalPipelineStep["issue"] = null) =>
    save({ state: "blocked", issue, detail }, loop.state === "paused" ? "paused" : "idle");
  if (!isFactoryMode(project.autonomyMode) || project.archivedAt) {
    return save({ state: "idle", issue: null, detail: "Factory mode is off" }, "idle");
  }
  if (project.killSwitch || ctx.settings.get().factory.killSwitch) {
    return save({ state: "stopped", issue: null, detail: "Factory is stopped" }, "stopped");
  }
  if (!enabled) return blocked("Explicit local factory activation is required");
  if (project.autonomyMode === "dark_factory" && !loop.localActivatedAt) {
    return blocked("Explicit Local Dark Factory activation is required");
  }
  if (loop.enabledAt) {
    const limits = project.factoryLimits;
    const reason = hasBudget(limits)
      ? budgetExceeded(budgetSpend(ctx, id, localDay(now), limits), limits)
      : "Daily factory budget is unavailable";
    if (reason) {
      // Record the pause before requesting stops. A restart must not admit more work.
      ctx.store.saveTick(
        {
          ...pauseLoop(ctx, loop, reason, { inbox: false }),
          localPipeline: {
            state: "blocked",
            issue: loop.localPipeline?.issue ?? null,
            detail: reason,
          },
          day: localDay(now),
        },
        now.toISOString(),
      );
      await Promise.all([ctx.sessions.stopActive(id), forge.checks.cancelActive(id)]);
      return ctx.store.loopOrNew(id, ctx.now());
    }
  }
  if (loop.state === "paused") return blocked(loop.pausedReason ?? "Factory is paused");
  if (
    !project.isGitRepo ||
    project.execution.backend !== "local" ||
    !runner.isConnected() ||
    isRemoteRunner(runner)
  ) {
    return blocked("A local Git repository and connected home runner are required");
  }
  if (!loop.enabledAt) return blocked("Explicit factory activation is required");
  const { tuning } = loop;
  const builder = {
    provider: tuning.builderProvider,
    model: tuning.builderModel,
    effort: tuning.builderEffort,
    speed: tuning.builderSpeed,
  };
  const reviewer = {
    provider: tuning.reviewerProvider,
    model: tuning.reviewerModel,
    effort: tuning.reviewerEffort,
    speed: tuning.reviewerSpeed,
  };
  if ([builder, reviewer].some((a) => a.provider === "auto" || !a.model || a.model === "default")) {
    return blocked("Select explicit builder and reviewer models; no fallback is allowed");
  }
  let activeIssue: LocalPipelineStep["issue"] = null;
  try {
    const [root, remotes] = await Promise.all([
      localGit(ctx.exec, project.path, ["rev-parse", "--show-toplevel"]),
      localGit(ctx.exec, project.path, ["remote"]),
    ]);
    if (
      root.code !== 0 ||
      !sameRealPath(root.stdout.trim(), project.path) ||
      remotes.code !== 0 ||
      remotes.stdout.trim()
    ) {
      return blocked("Local factory requires an available repository without remotes");
    }
    const modelBlocker = await localModelBlocker(ctx, runner, project, builder, reviewer);
    if (modelBlocker) return blocked(modelBlocker);
    const current = ctx.projects.get(id);
    if (JSON.stringify(current) !== JSON.stringify(project)) {
      return blocked("Project changed during local readiness checks");
    }
    if (project.autonomyMode === "dark_factory" && !loop.drain) {
      const scout = {
        provider: tuning.scoutProvider,
        model: tuning.scoutModel,
        effort: null,
        speed: tuning.scoutSpeed,
      };
      if (scout.provider !== "opencode" || !scout.model || scout.model === "default") {
        return blocked("Select an explicit local scout model");
      }
      const scoutBlocker = await localModelBlocker(ctx, runner, project, scout, scout);
      if (scoutBlocker) return blocked(scoutBlocker);
      if (
        (await settleLocalScout(ctx, forge, project)) ||
        (await startLocalScout(ctx, forge, runner, project, false))
      ) {
        const round = ctx.store.loop(id)?.localScout;
        return save(
          { state: "idle", issue: null, detail: round?.detail ?? "Local scout reviewing" },
          round?.state === "running" ? "discovering" : "idle",
        );
      }
    }
    if (localScoutBusy(ctx, id)) return blocked("Wait for the local scout to stop");
    const step = await advanceLocalPipeline(db, ctx, forge, id, builder, reviewer);
    activeIssue = step.issue;
    if (step.state === "ready" && step.issue && project.factoryLimits.autoMerge) {
      const change = forge.changes.list(id).find((c) => c.issueNumber === step.issue?.number);
      if (!change) return blocked("The ready local change is missing");
      const result = await completeLocalChange(db, ctx, forge, change.revision, "automatic");
      return save(
        result.issueClosed
          ? { state: "idle", issue: step.issue, detail: "Local change merged and issue closed" }
          : { state: "blocked", issue: step.issue, detail: "Local merge needs inspection" },
        "idle",
      );
    }
    const state =
      step.state === "building"
        ? "building"
        : step.state === "reviewing" || step.state === "checking" || step.state === "ready"
          ? "verifying"
          : step.state === "stopped"
            ? "stopped"
            : "idle";
    return save(step, state);
  } catch (error) {
    return blocked(errorMessage(error), activeIssue);
  }
}
