import { afterEach, expect, it, vi } from "vitest";
import { triggersCi } from "../src/services/factory/ci-policy";
import { stuckDecisionId } from "../src/services/factory/stuck";
import { createFactoryEnv, type FactoryEnv } from "./support/factory-env";
import { factorySteps } from "./support/factory-steps";

let env: FactoryEnv;
afterEach(() => env?.close());
const { item, tick, later, enable, verifying, review } = factorySteps(() => env);

async function ready() {
  env = createFactoryEnv();
  await enable("dark_factory");
  env.gh.actions = false;
  const { id, pr } = await verifying("none");
  review(id);
  return { id, pr };
}

it("merges on the first ready pass when no CI applies", async () => {
  const { id } = await ready();
  await tick();
  expect(item(id).checks.find((c) => c.name === "ci")?.state).toBe("skipped");
  expect(env.gh.merges).toHaveLength(1);
});
it("rechecks branch rules immediately before merging on a repository without checks", async () => {
  await ready();
  vi.spyOn(env.gh, "ciExpectation").mockResolvedValueOnce("absent").mockResolvedValue("required");
  await tick();
  expect(env.gh.merges).toHaveLength(0);
});

async function legacyWait() {
  const { id, pr } = await ready();
  later(3 * 60 * 60_000);
  const at = env.now().toISOString();
  const failed = env.factory.data.updateItem(id, (i) => ({
    ...i,
    stage: "failed",
    failureKind: "stuck",
    finishedAt: at,
    nudges: { ...i.nudges, owned_checked: at },
    reason:
      "CI can never run on this repository: GitHub Actions are turned off, or no workflow is active (CI never started on abcdef0)",
  }));
  env.inbox.put({
    id: stuckDecisionId(id),
    kind: "message",
    status: "open",
    priority: "high",
    notify: "needs_you",
    projectId: failed.projectId,
    sessionId: failed.builderSessionId,
    title: "Factory needs you",
    body: failed.reason,
    issue: failed.issue,
    pr: failed.pr,
    createdAt: at,
    updatedAt: at,
    threadId: null,
    itemId: null,
    requestId: null,
    automationRunId: null,
    resolvedAt: null,
    resolution: null,
  });
  return { id, pr };
}

it("rechecks a legacy no-workflow failure on the first tick and retires its decision", async () => {
  const { id } = await legacyWait();
  expect((await env.factory.status(env.project.id)).stallReason).toBeUndefined();
  await tick();
  expect(item(id).checks.find((c) => c.name === "ci")?.state).toBe("skipped");
  expect(env.gh.merges).toHaveLength(1);
  expect(env.inbox.find(stuckDecisionId(id))?.status).toBe("resolved");
});

it("settles a legacy alert left open by an earlier automatic merge on restart", async () => {
  const { id } = await legacyWait();
  const alert = env.inbox.get(stuckDecisionId(id));
  await tick();
  expect(item(id).pr?.state).toBe("merged");
  env.inbox.put(alert);
  env.factory.start();
  expect(env.inbox.get(alert.id).status).toBe("resolved");
  expect(env.gh.merges).toHaveLength(1);
});

it("respects checks that appeared while a legacy PR was stuck", async () => {
  const { id, pr } = await legacyWait();
  pr.checks = "pending";
  await tick();
  expect(env.gh.merges).toHaveLength(0);
  expect(item(id).stage).toBe("verifying");
  pr.checks = "success";
  await tick();
  expect(env.gh.merges).toHaveLength(1);
});

it("replaces the obsolete decision if GitHub now requires a missing check", async () => {
  const { id } = await legacyWait();
  env.gh.requiredCi = true;
  await tick();
  expect(item(id).stage).toBe("verifying");
  later(61_000);
  await tick();
  await tick();
  expect(item(id).failureKind).toBe("stuck");
  expect(env.inbox.find(stuckDecisionId(id))?.status).toBe("open");
  expect(env.gh.merges).toHaveLength(0);
});

it.each(["required", "unknown", "unreadable"] as const)(
  "escalates %s CI without merging",
  async (kind) => {
    const { id } = await ready();
    if (kind === "required") env.gh.requiredCi = true;
    if (kind === "unknown") env.gh.actions = null;
    if (kind === "unreadable")
      vi.spyOn(env.gh, "prDetails").mockRejectedValue(new Error("offline"));
    await tick();
    later(61_000);
    await tick();
    expect(item(id).failureKind).toBe("stuck");
    expect(env.gh.merges).toHaveLength(0);
  },
);
it("holds a checked head when a late check appears in the queue", async () => {
  const { pr } = await ready();
  const details = env.gh.prDetails.bind(env.gh);
  let reads = 0;
  vi.spyOn(env.gh, "prDetails").mockImplementation(async (project, n) => {
    if (++reads === 2) pr.checks = "pending";
    return details(project, n);
  });
  await tick();
  expect(reads).toBeGreaterThanOrEqual(2);
  expect(env.gh.merges).toHaveLength(0);
  pr.checks = "success";
  await tick();
  expect(env.gh.merges).toHaveLength(1);
});
it("distinguishes delivery-only workflows from checks on a PR or its branch", () => {
  const matches = (on: string) => triggersCi(`on: ${on}`, "main", "feature");
  expect(matches("[workflow_dispatch, schedule]")).toBe(false);
  expect(matches("{push: {tags: ['v*']}}")).toBe(false);
  expect(matches("{push: {branches: [main]}}")).toBe(false);
  expect(matches("{pull_request: {branches: [main]}}")).toBe(true);
  expect(matches("push")).toBe(true);
});

it("gives previously observed external checks a startup window after a rebase", async () => {
  const { pr } = await ready();
  pr.checks = "pending";
  await tick();
  env.gh.rebase(pr, "new-head", "none");
  await tick();
  expect(env.gh.merges).toHaveLength(0);
  pr.checks = "success";
  await tick();
  expect(env.gh.merges).toHaveLength(1);
});
