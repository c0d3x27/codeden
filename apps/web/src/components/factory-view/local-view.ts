import type { FactoryStatus, FactoryWorkItem } from "@codeden/contracts";
import type { SessionInfo, ViewCard, ViewPipeline, ViewPlace } from "./stages";

/** A display-only adapter: no local issue becomes a GitHub issue or PR. */
export function localViewPipeline(
  f: FactoryStatus,
  sessions: ReadonlyMap<string, SessionInfo>,
  now: number,
): ViewPipeline {
  const stages: ViewPipeline["stages"] = {
    intake: [],
    type: [],
    building: [],
    reviewing: [],
    merge: [],
    merged: [],
  };
  const needsYou: ViewCard[] = [];
  const local = f.local;
  for (const issue of local?.issues ?? []) {
    const number = issue.ref.number;
    const evidence = local?.changes.find((c) => c.change.issueNumber === number);
    const revision = evidence?.change.revision;
    const merged = local?.merges.find(
      (a) =>
        revision !== undefined &&
        a.state === "merged" &&
        a.revision.ref.number === revision.ref.number &&
        a.revision.generation === revision.generation &&
        a.revision.headSha === revision.headSha,
    );
    if (
      issue.state === "closed" &&
      (!merged?.finishedAt ||
        new Date(merged.finishedAt).toDateString() !== new Date(now).toDateString())
    ) {
      continue;
    }
    const a = local?.assignments?.find((x) => x.issueNumber === number);
    const builder = a?.builderSessionId ?? null;
    const reviewer = a?.reviewerSessionId ?? null;
    const step = local?.pipeline?.issue?.number === number ? local.pipeline : null;
    let place: ViewPlace = "intake";
    let activity = "Waiting for native intake";
    let need: ViewCard["need"] = null;
    let sessionId: string | null = null;
    if (merged && issue.state === "closed") {
      place = "merged";
      activity = "Merged locally";
    } else if (
      merged ||
      step?.state === "blocked" ||
      step?.state === "stopped" ||
      ((builder || evidence) && (f.killSwitch || f.globalKillSwitch))
    ) {
      place = "needs_you";
      activity = merged
        ? "Merge recorded; issue closure needs recovery"
        : (step?.detail ?? "Stopped");
      need = { kind: "retry", label: activity };
    } else if (step?.state === "ready") {
      place = f.limits.autoMerge ? "merge" : "needs_you";
      activity = f.limits.autoMerge ? "Ready for local merge" : "Ready for owner merge";
      if (place === "needs_you") need = { kind: "merge", label: activity };
    } else if (step?.state === "building" || (!step && !evidence && builder)) {
      place = "building";
      sessionId = builder;
      activity = step?.detail ?? "Assigned to builder";
    } else if (evidence || step?.state === "reviewing" || step?.state === "checking") {
      place = "reviewing";
      sessionId = step?.state === "checking" ? null : reviewer;
      activity = step?.detail ?? "Published local revision";
    }
    const session = sessionId ? sessions.get(sessionId) : undefined;
    if (session?.status === "failed" || session?.status === "interrupted") {
      place = "needs_you";
      activity = "Assigned session needs recovery";
      need = { kind: "retry", label: activity };
    } else if (session?.status === "waiting") {
      place = "needs_you";
      need = { kind: "answer", label: "Agent is waiting for input" };
    }
    const state: ViewCard["state"] =
      session?.status === "failed"
        ? "failed"
        : need
          ? "person"
          : session?.status === "running" || session?.status === "starting"
            ? "running"
            : "waiting";
    const stage: FactoryWorkItem["stage"] =
      place === "merged"
        ? "merged"
        : place === "building" || (need?.kind === "answer" && sessionId === builder)
          ? "building"
          : place === "intake"
            ? "candidate"
            : "verifying";
    const workStep: FactoryWorkItem["step"] =
      stage === "building"
        ? "implement"
        : place === "merge" || need?.kind === "merge" || place === "merged"
          ? "merge"
          : place === "intake"
            ? "intake"
            : "review";
    const since = evidence?.change.updatedAt ?? issue.updatedAt;
    const card: ViewCard = {
      item: {
        id: `local:${issue.ref.projectId}:${number}`,
        localIssue: issue.ref,
        title: issue.title,
        workKey: `factory:local:issue:${number}`,
        issue: null,
        pr: null,
        score: null,
        sessionId: builder,
        reviewerSessionId: reviewer,
        activeSessionId: sessionId,
        stage,
        step: workStep,
        type: null,
        trust: "trusted",
        author: issue.author.kind === "owner" ? "Owner" : issue.author.sessionId,
        source: issue.discovery ? "discovery" : "issue",
        specApproval: null,
        attempts: (revision?.generation ?? 1) - 1,
        agentReview: Boolean(evidence?.reviews.length),
        reason: null,
        note: activity,
        failureKind: null,
        stepSince: since,
        mergedAt: merged?.finishedAt ?? null,
        finishedAt: merged?.finishedAt ?? null,
        checks: null,
        ownedPr: null,
        recovering: false,
        stoppedOnPurpose: false,
        cost: null,
        updatedAt: issue.updatedAt,
      },
      place,
      state,
      pr: null,
      activity,
      since,
      sessionId,
      need,
    };
    if (place === "needs_you") needsYou.push(card);
    else stages[place].push(card);
  }
  return {
    stages,
    needsYou,
    needsPerson: needsYou.length,
    failed: [...Object.values(stages).flat(), ...needsYou].filter((c) => c.state === "failed")
      .length,
  };
}
