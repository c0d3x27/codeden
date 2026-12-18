import { FactoryLimits, FactoryStatus, type LocalIssue } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import { localViewPipeline } from "@/components/factory-view/local-view";
import { sceneAgents } from "@/components/factory-view/scene/agents";
import { repairBay } from "@/components/factory-view/scene/repair-bay";
import { cardNumber, type SessionInfo } from "@/components/factory-view/stages";

const now = Date.parse("2026-12-11T12:00:00Z");
const at = new Date(now).toISOString();
const issue: LocalIssue = {
  ref: { backend: "local", projectId: "p1", number: 1 },
  title: "Native issue",
  body: "Build it locally",
  labels: [],
  state: "open",
  author: { kind: "owner" },
  createdAt: at,
  updatedAt: at,
};

function status(state: "building" | "checking" | "ready" | "blocked", assigned = true) {
  return FactoryStatus.parse({
    projectId: "p1",
    mode: "software_factory",
    experimental: true,
    loopState: "building",
    pausedReason: null,
    killSwitch: false,
    globalKillSwitch: false,
    limits: FactoryLimits.parse({ dailyBudget: { usd: 20 }, autoMerge: false }),
    tuning: {},
    spendToday: { usd: 0, tokens: 0 },
    mergesToday: 0,
    consecutiveFailures: 0,
    activeSessions: 1,
    backlog: [],
    inProgress: [],
    mergeChecks: [],
    recent: [],
    visionExists: true,
    lastDigest: null,
    lastTickAt: null,
    local: {
      previewAvailable: true,
      pipeline: { issue: issue.ref, state, detail: state },
      issues: [issue],
      changes: [],
      merges: [],
      unfinishedChecks: false,
      assignments: assigned
        ? [{ issueNumber: 1, builderSessionId: "real-builder", reviewerSessionId: null }]
        : [],
    },
  });
}

describe("native factory view", () => {
  const sessions = new Map<string, SessionInfo>([
    ["real-builder", { status: "running", progress: null, model: "local-model" }],
  ]);

  it("uses the exact local issue and actual assignment without a PR", () => {
    const f = status("building");
    const pipeline = localViewPipeline(f, sessions, now);
    const card = pipeline.stages.building[0];
    if (!card) throw new Error("Missing local building card");
    expect(cardNumber(card.item)).toBe("Local #1");
    expect(card.item.issue).toBeNull();
    expect(card.item.pr).toBeNull();
    expect(card.pr).toBeNull();
    expect(card.state).toBe("running");
    const agents = sceneAgents({ f, pipeline, sessions, pmSessionId: null });
    expect(agents.filter((a) => a.role === "builder").map((a) => a.sessionId)).toEqual([
      "real-builder",
    ]);
  });

  it("does not render a fabricated worker or send a local recovery to GitHub", () => {
    const f = status("building", false);
    const pipeline = localViewPipeline(f, sessions, now);
    expect(sceneAgents({ f, pipeline, sessions, pmSessionId: null })).toEqual([]);
    const blocked = localViewPipeline(status("blocked"), sessions, now);
    expect(repairBay(blocked)[0]?.entries[0]?.action).toBeNull();
    const ready = localViewPipeline(status("ready"), sessions, now);
    expect(ready.needsYou[0]?.need?.kind).toBe("merge");
    expect(repairBay(ready)[0]?.entries[0]?.action).toBeNull();
    const checking = localViewPipeline(status("checking"), sessions, now);
    expect(checking.stages.reviewing[0]?.sessionId).toBeNull();
  });
});
