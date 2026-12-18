import { randomUUID } from "node:crypto";
import {
  isActiveSession,
  type LocalScoutReport,
  type LocalScoutRound,
  type Project,
  type StartSessionRequestInit,
} from "@codeden/contracts";
import { conflict, forbidden } from "../errors";
import type { RunnerPort } from "../runner-port";
import { budgetSpend, type FactoryContext } from "./context";
import type { LocalForge } from "./local-forge";
import { verifyCheckout } from "./local-handoff";
import { localModelBlocker } from "./local-model-readiness";
import { localGit } from "./local-revision";
import { inspectLocalVision } from "./local-vision";
import { budgetExceeded, hasBudget, localDay } from "./policy";
import { isFactorySession } from "./starter";

export const localScoutKey = (id: string) => `factory:local:scout:${id}`;

function allowed(ctx: FactoryContext, project: Project) {
  const loop = ctx.store.loop(project.id);
  return Boolean(
    project.kind === "local" &&
      project.isGitRepo &&
      !project.archivedAt &&
      project.execution.backend === "local" &&
      project.autonomyMode === "dark_factory" &&
      !project.killSwitch &&
      !ctx.settings.get().factory.killSwitch &&
      loop?.enabledAt &&
      loop.localActivatedAt &&
      !loop.drain &&
      loop.state !== "paused" &&
      hasBudget(project.factoryLimits) &&
      !budgetExceeded(
        budgetSpend(ctx, project.id, localDay(ctx.now()), project.factoryLimits),
        project.factoryLimits,
      ),
  );
}

function assignment(ctx: FactoryContext, sessionId: string) {
  const session = ctx.repo.get(sessionId);
  const project = ctx.projects.get(session.projectId ?? "");
  const round = ctx.store.loop(project.id)?.localScout;
  if (
    !allowed(ctx, project) ||
    !round ||
    round.state !== "running" ||
    !isFactorySession(session) ||
    session.archivedAt ||
    session.autonomy !== "read_only" ||
    session.provider !== "opencode" ||
    session.model !== round.model ||
    session.workKey !== localScoutKey(round.id) ||
    ctx.repo.list({ projectId: project.id, workKey: session.workKey }).length !== 1
  ) {
    throw forbidden("No active native scout assignment", "local_scout_role");
  }
  return { project, round, session };
}

export function canReportLocalScout(ctx: FactoryContext, sessionId: string): boolean {
  try {
    return assignment(ctx, sessionId).round.report === null;
  } catch {
    return false;
  }
}

/** Stage one report; filing occurs only after the actual session has settled. */
export function reportLocalScout(ctx: FactoryContext, sessionId: string, report: LocalScoutReport) {
  const { project, round } = assignment(ctx, sessionId);
  const loop = ctx.store.loopOrNew(project.id);
  if (round.report || report.findings.length > Math.min(10, loop.tuning.maxIssuesPerRound)) {
    throw conflict("Round already reported or finding limit exceeded", "local_scout_report");
  }
  ctx.store.saveLoop({ ...loop, localScout: { ...round, report, reportedBy: sessionId } });
  return { accepted: report.findings.length };
}

export function abortLocalScout(ctx: FactoryContext, projectId: string, detail: string) {
  const loop = ctx.store.loopOrNew(projectId);
  if (loop.localScout?.state !== "running") return loop;
  return ctx.store.saveLoop({
    ...loop,
    localScout: {
      ...loop.localScout,
      state: "aborted",
      finishedAt: ctx.now().toISOString(),
      detail,
    },
  });
}

export function localScoutBusy(ctx: FactoryContext, projectId: string): boolean {
  return ctx.sessions
    .list(projectId)
    .some(
      (s) =>
        s.workKey.startsWith("factory:local:scout:") &&
        (isActiveSession(s) || ctx.sessions.hasPendingMessage(s.id)),
    );
}

function idleProject(ctx: FactoryContext, projectId: string) {
  return !ctx.repo
    .list({ projectId })
    .some((s) => isActiveSession(s) || ctx.sessions.hasPendingMessage(s.id));
}

/** The first native discovery implementation is deliberately serial with issue work. */
export async function startLocalScout(
  ctx: FactoryContext,
  forge: LocalForge,
  runner: RunnerPort,
  project: Project,
  manual: boolean,
): Promise<boolean> {
  const id = project.id;
  const loop = ctx.store.loopOrNew(id);
  const tuning = loop.tuning;
  const prior = loop.localScout;
  if (
    !allowed(ctx, project) ||
    prior?.state === "running" ||
    !idleProject(ctx, id) ||
    project.factoryLimits.maxConcurrentSessions < 1 ||
    forge.issues.list(id).some((issue) => issue.state === "open") ||
    forge.checks.hasUnfinished(id) ||
    forge.merges.history(id).some((a) => a.state === "prepared" || a.state === "uncertain") ||
    !tuning.areas.length ||
    (!manual &&
      (tuning.minBacklog === 0 ||
        tuning.discoveryPerRound === 0 ||
        (prior &&
          ctx.now().getTime() - Date.parse(prior.startedAt) <
            tuning.discoveryIntervalMin * 60_000)))
  ) {
    if (manual) throw conflict("Local Dark Factory discovery is not ready", "scout_unavailable");
    return false;
  }
  const scout = {
    provider: tuning.scoutProvider,
    model: tuning.scoutModel,
    effort: null,
    speed: tuning.scoutSpeed,
  };
  if (scout.provider !== "opencode" || !scout.model || scout.model === "default") {
    throw conflict("Select an explicit local OpenCode scout model", "scout_unavailable");
  }
  const blocker = await localModelBlocker(ctx, runner, project, scout, scout);
  if (blocker) throw conflict(blocker, "scout_unavailable");
  const vision = await inspectLocalVision(ctx.exec, project);
  if (vision.state !== "committed" || !vision.baseSha) {
    throw conflict("Commit the project vision before discovery", "scout_unavailable");
  }
  const git = (args: string[]) => localGit(ctx.exec, project.path, args);
  const [text, remotes, head, branch, status] = await Promise.all([
    git(["show", `${vision.baseSha}:${vision.path}`]),
    git(["remote"]),
    git(["rev-parse", "HEAD"]),
    git(["symbolic-ref", "--short", "HEAD"]),
    git(["status", "--porcelain=v1", "--untracked-files=all", "--ignore-submodules=none"]),
  ]);
  if (
    [text, remotes, head, branch, status].some((r) => r.code !== 0) ||
    remotes.stdout.trim() ||
    head.stdout.trim() !== vision.baseSha ||
    branch.stdout.trim() !== project.defaultBranch ||
    status.stdout ||
    !text.stdout.trim() ||
    text.stdout.length > 200_001 ||
    !allowed(ctx, ctx.projects.get(id)) ||
    JSON.stringify(ctx.projects.get(id)) !== JSON.stringify(project) ||
    JSON.stringify(ctx.store.loop(id)?.tuning) !== JSON.stringify(tuning) ||
    ctx.store.loop(id)?.localScout?.state === "running" ||
    !idleProject(ctx, id) ||
    forge.issues.list(id).some((issue) => issue.state === "open")
  ) {
    throw conflict("Local discovery preflight changed", "scout_unavailable");
  }
  const round: LocalScoutRound = {
    id: randomUUID(),
    sequence: prior ? (prior.sequence ?? 1) + 1 : 1,
    baseSha: vision.baseSha,
    model: scout.model,
    startedAt: ctx.now().toISOString(),
    finishedAt: null,
    state: "running",
    report: null,
    reportedBy: null,
    filed: 0,
    detail: null,
  };
  ctx.store.saveLoop({
    ...ctx.store.loopOrNew(id),
    state: "discovering",
    localScout: round,
  });
  const request: StartSessionRequestInit = {
    projectId: id,
    provider: "opencode",
    model: scout.model,
    speed: scout.speed ?? undefined,
    autonomy: "read_only",
    workKey: localScoutKey(round.id),
    workspace: { mode: "worktree", baseRef: round.baseSha, fetch: false },
    purpose: "Native local factory discovery",
    title: "Local factory scout",
    input: {
      from: "factory",
      attachments: [],
      text: [
        `Review this exact local checkout at ${round.baseSha} against the committed vision.`,
        "Read only. Do not edit, commit, fetch, push, use external services, or access secrets.",
        `Review areas: ${tuning.areas.slice(0, Math.max(1, tuning.discoveryPerRound)).join(", ")}`,
        `Report at most ${Math.min(10, tuning.maxIssuesPerRound)} small actionable improvements.`,
        "Each requires an exact tracked source path and a literal source excerpt, clear rationale and testable acceptance criteria. Do not propose work outside the vision or repeat existing issues.",
        "Call the actual codeden_factory_report_local_scout tool once, including an empty findings list if nothing is justified.",
        "Committed vision:",
        text.stdout,
        "Known issues:",
        JSON.stringify(
          forge.issues
            .list(id)
            .map((issue) => issue.title)
            .slice(-100),
        ),
      ].join("\n\n"),
    },
  };
  try {
    const result = await ctx.sessions.startLocalScout(request);
    if (result.status !== "started") abortLocalScout(ctx, id, "Scout admission did not start");
  } catch {
    // Never replay the intent. The next interval or an explicit owner request may start a new round.
    abortLocalScout(ctx, id, "Scout delivery was not confirmed");
  }
  return true;
}

/** Do not trust a report merely because it was submitted by a model. */
export async function settleLocalScout(ctx: FactoryContext, forge: LocalForge, project: Project) {
  const id = project.id;
  const loop = ctx.store.loopOrNew(id);
  const round = loop.localScout;
  if (round?.state !== "running") return false;
  const sessions = ctx.repo.list({ projectId: id, workKey: localScoutKey(round.id) });
  const session = sessions[0];
  if (sessions.length !== 1 || !session) {
    abortLocalScout(ctx, id, "Scout launch is unverified; no report filed");
    return true;
  }
  if (isActiveSession(session) || ctx.sessions.hasPendingMessage(session.id)) {
    if (ctx.now().getTime() - Date.parse(round.startedAt) >= 3 * 3_600_000) {
      abortLocalScout(ctx, id, "Scout round timed out");
      await ctx.sessions.stopActive(id);
    }
    return true;
  }
  try {
    assignment(ctx, session.id);
    if (
      session.status !== "idle" ||
      ctx.repo.turnCount(session.id) === 0 ||
      !round.report ||
      round.reportedBy !== session.id
    ) {
      throw conflict("Scout did not complete a verified report", "local_scout_report");
    }
    await verifyCheckout(ctx.exec, project, session, round.baseSha);
    const git = (args: string[]) => localGit(ctx.exec, project.path, args);
    for (const finding of round.report.findings) {
      const path = finding.path;
      if (
        path.includes("\\") ||
        path.includes(":") ||
        [...path].some((char) => char.charCodeAt(0) < 32) ||
        path.split("/").some((part) => !part || part === "." || part === "..") ||
        path.split("/").some((part) => /^(?:\.git|\.env.*|.*\.(?:pem|key|pfx))$/i.test(part))
      ) {
        throw conflict("Unsafe scout evidence path", "local_scout_report");
      }
      const entry = await git(["--literal-pathspecs", "ls-tree", "-z", round.baseSha, "--", path]);
      const blob = await git(["show", `${round.baseSha}:${path}`]);
      if (
        entry.code !== 0 ||
        !/^100(?:644|755) blob [0-9a-f]{40,64}\t/.test(entry.stdout) ||
        blob.code !== 0 ||
        blob.stdout.length >= 1024 * 1024 ||
        !blob.stdout.includes(finding.excerpt)
      ) {
        throw conflict("Scout evidence is not present in the pinned commit", "local_scout_report");
      }
    }
    const vision = await inspectLocalVision(ctx.exec, project);
    const remotes = await git(["remote"]);
    const current = assignment(ctx, session.id);
    const latest = ctx.store.loopOrNew(id);
    if (
      vision.state !== "committed" ||
      vision.baseSha !== round.baseSha ||
      remotes.code !== 0 ||
      remotes.stdout.trim() ||
      JSON.stringify(current.round) !== JSON.stringify(round) ||
      JSON.stringify(current.project) !== JSON.stringify(project) ||
      JSON.stringify(latest.tuning) !== JSON.stringify(loop.tuning) ||
      current.session.status !== "idle" ||
      current.session.worktreePath !== session.worktreePath ||
      current.session.branch !== session.branch ||
      !idleProject(ctx, id) ||
      forge.issues.list(id).some((issue) => issue.state === "open")
    ) {
      throw conflict("Scout assignment or base changed", "local_scout_report");
    }
    forge.issues.finishScout(latest, round, session.id);
  } catch {
    abortLocalScout(ctx, id, "Scout report could not be verified; no issues filed");
  }
  return true;
}
