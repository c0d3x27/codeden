import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { type AgentEvent, agentEventToNewEvent } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runTool } from "../src/services/exec";
import { sampleSession } from "./helpers";
import { createFactoryEnv, type FactoryEnv } from "./support/factory-env";

let env: FactoryEnv;
const agent = { provider: "opencode", model: "local/test-model", effort: null };
const owner = { kind: "owner" } as const;

function setupEnv(localFactoryPreview = true) {
  env = createFactoryEnv({
    providers: ["opencode"],
    exec: runTool,
    localFactoryPreview,
    checkRun: async (command) => {
      if (command.command !== "node check.cjs") throw new Error("Unexpected check command");
      const start = Date.now();
      const result = await runTool(process.execPath, ["check.cjs"], {
        cwd: command.cwd,
        timeoutMs: command.timeoutMs,
      });
      return {
        exitCode: result.code,
        timedOut: result.timedOut,
        cancelled: false,
        durationMs: Date.now() - start,
        output: result.stdout + result.stderr,
        truncated: false,
      };
    },
  });
  env.updateProject({ kind: "local", autonomyMode: "software_factory" });
  env.gh.githubProjects.delete(env.project.id);
  env.models.opencode = [{ id: agent.model, label: "Local test model", efforts: [] }];
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", env.project.path, ...args], { stdio: "pipe" });
  git("init", "--initial-branch=main", "--template=");
  writeFileSync(
    join(env.project.path, ".codeden", "project.json"),
    JSON.stringify({ checks: ["node check.cjs"] }),
  );
  writeFileSync(join(env.project.path, "check.cjs"), 'console.log("real pipeline check");');
  git("add", ".");
  git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@localhost",
    "-c",
    "core.hooksPath=.git/no-hooks",
    "commit",
    "--no-gpg-sign",
    "-m",
    "Local base",
  );
}

beforeEach(() => setupEnv());

afterEach(async () => {
  await env.close();
});

function issue() {
  return env.factory.localForge.issues.create(
    env.project.id,
    { title: "Native work", body: "Implement a feature", labels: [] },
    owner,
  );
}

describe("local issue intake and session assignment", () => {
  it("dispatches a pinned local worktree through the existing factory session launcher", async () => {
    const work = issue();
    const result = await env.factory.assignLocalIssue(work.ref, agent);
    expect(result.status).toBe("started");
    expect(env.starts).toHaveLength(1);
    expect(env.starts[0]).toMatchObject({
      projectId: env.project.id,
      provider: agent.provider,
      model: agent.model,
      workKey: "factory:local:issue:1",
      autonomy: "auto",
      workspace: {
        mode: "worktree",
        fetch: false,
        baseRef: expect.stringMatching(/^[0-9a-f]{40}$/),
      },
      startedBy: { kind: "pm", id: "factory" },
    });
    expect(env.starts[0]?.issue).toBeUndefined();
    expect(env.starts[0]?.input?.text).toContain("Implement a feature");
    env.restart();
    await expect(env.factory.assignLocalIssue(work.ref, agent)).rejects.toThrow();
    expect(env.starts).toHaveLength(1);
  });

  it("refuses automatic provider selection, a stopped project or an exhausted budget", async () => {
    const work = issue();
    await expect(
      env.factory.assignLocalIssue(work.ref, { provider: "auto", model: null, effort: null }),
    ).rejects.toThrow();
    env.updateProject({ killSwitch: true });
    await expect(env.factory.assignLocalIssue(work.ref, agent)).rejects.toThrow();
    env.updateProject({ killSwitch: false });
    env.spend.usd = 10;
    await expect(env.factory.assignLocalIssue(work.ref, agent)).rejects.toThrow();
    expect(env.starts).toHaveLength(0);
  });

  it("refuses a repository with a remote without contacting that remote", async () => {
    const work = issue();
    execFileSync(
      "git",
      ["-C", env.project.path, "remote", "add", "origin", "https://example.invalid/repo.git"],
      { stdio: "pipe" },
    );
    await expect(env.factory.assignLocalIssue(work.ref, agent)).rejects.toThrow();
    expect(env.starts).toHaveLength(0);
  });
});

function gitAt(path: string, ...args: string[]) {
  return execFileSync("git", ["-C", path, ...args], { stdio: "pipe" })
    .toString()
    .trim();
}

function attachWorktree(sessionId: string, branch: string, base: string) {
  const session = env.repo.get(sessionId);
  const path = session.worktreePath;
  if (!path) throw new Error("Missing test worktree");
  gitAt(env.project.path, "worktree", "add", "-b", branch, path, base);
  env.repo.update(sessionId, (s) => ({ ...s, branch, cwd: path }));
  return path;
}

describe("local builder to reviewer handoff", () => {
  it("publishes committed work and accepts only the assigned independent review", async () => {
    const work = issue();
    const started = await env.factory.assignLocalIssue(work.ref, agent);
    if (started.status !== "started") throw new Error("Builder not started");
    const path = attachWorktree(started.sessionId, "local-builder", "main");
    await expect(env.factory.publishLocalBuilder(work.ref)).rejects.toThrow();
    writeFileSync(join(path, "feature.txt"), "implementation");
    env.ranTurn(started.sessionId);
    await env.setStatus(started.sessionId, "idle");
    await expect(env.factory.publishLocalBuilder(work.ref)).rejects.toThrow();
    gitAt(path, "add", "feature.txt");
    gitAt(
      path,
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@localhost",
      "-c",
      `core.hooksPath=${join(env.dir, "no-hooks")}`,
      "commit",
      "--no-gpg-sign",
      "-m",
      "Implement issue",
    );
    const change = await env.factory.publishLocalBuilder(work.ref);
    expect(change.revision.headSha).toBe(gitAt(path, "rev-parse", "HEAD"));
    expect(await env.factory.publishLocalBuilder(work.ref)).toEqual(change);
    expect(env.factory.canSubmitLocalReview(started.sessionId)).toBe(false);
    const review = await env.factory.startLocalReview(change.revision.ref, agent);
    if (review.status !== "started") throw new Error("Reviewer not started");
    expect(env.starts[1]).toMatchObject({
      autonomy: "read_only",
      workspace: { mode: "worktree", fetch: false, baseRef: change.revision.headSha },
    });
    expect(env.starts[1]?.input?.text).toContain("prefer under 100 words");
    expect(env.starts[1]?.input?.text).toContain("actual codeden_factory_submit_local_review tool");
    attachWorktree(review.sessionId, "local-reviewer", change.revision.headSha);
    const input = {
      revision: change.revision,
      verdict: "approve" as const,
      body: "Reviewed the exact commit",
    };
    await expect(env.factory.submitLocalReview(started.sessionId, input)).rejects.toThrow();
    await expect(
      env.factory.submitLocalReview(review.sessionId, {
        ...input,
        revision: { ...input.revision, generation: input.revision.generation + 1 },
      }),
    ).rejects.toThrow();
    const verdict = await env.factory.submitLocalReview(review.sessionId, input);
    expect(verdict.reviewer).toEqual({ kind: "session", sessionId: review.sessionId });
    env.restart();
    expect(env.factory.localForge.changes.currentReviews(change.revision.ref)).toEqual([verdict]);
    await expect(env.factory.startLocalReview(change.revision.ref, agent)).rejects.toThrow();
    expect(gitAt(env.project.path, "rev-parse", "main")).toBe(change.revision.baseSha);
  });
});

describe("bounded local factory progression", () => {
  it.each(["manual", "automatic", "pm automatic", "untrusted automatic"] as const)(
    "resumes through real Git publication, independent review and checks (%s merge)",
    async (scenario) => {
      const mode = scenario === "automatic" || scenario === "pm automatic" ? "automatic" : "manual";
      const work = (() => {
        if (scenario !== "pm automatic" && scenario !== "untrusted automatic") return issue();
        const pmId = "local-pm";
        env.repo.create(
          {
            ...sampleSession,
            id: pmId,
            projectId: env.project.id,
            scope: { projectId: env.project.id },
            role: "pm",
            status: "idle",
            cwd: env.project.path,
          },
          { workspaceMode: "worktree", workspaceFallback: null, forced: null, queuedBehind: [] },
        );
        const ledger = env.factory.localForge.issues;
        const draft = { title: "Native work", body: "Implement a feature", labels: [] };
        return scenario === "pm automatic"
          ? ledger.createForOwnerRequest(env.project.id, draft, pmId)
          : ledger.create(env.project.id, draft, { kind: "session", sessionId: pmId });
      })();
      const tick = () => env.factory.tick(env.project.id);
      expect((await tick()).localPipeline?.state).toBe("blocked");
      expect(env.starts).toHaveLength(0);
      env.updateProject({ autonomyMode: "assisted" });
      await env.factory.setMode(env.project.id, {
        mode: "software_factory",
        limits: env.factory.ctx.projects.get(env.project.id).factoryLimits,
        tuning: {
          builderProvider: agent.provider,
          builderModel: agent.model,
          reviewerProvider: agent.provider,
          reviewerModel: agent.model,
        },
      });
      const advance = async () => {
        const result = (await tick()).localPipeline;
        if (!result) throw new Error("Missing local pipeline state");
        return result;
      };
      expect((await advance()).detail).toContain("explicit_config_required");
      expect(env.starts).toHaveLength(0);
      env.localEndpointEvidence = { state: "configured", reason: "loopback_config" };
      env.models.opencode = [];
      expect((await advance()).detail).toContain("not in the project catalog");
      expect(env.starts).toHaveLength(0);
      env.models.opencode = [{ id: agent.model, label: "Local test model", efforts: [] }];
      expect((await advance()).state).toBe("building");
      expect((await advance()).state).toBe("building");
      expect(env.starts).toHaveLength(1);
      const builder = env.factory.ctx.sessions.list(env.project.id)[0];
      if (!builder) throw new Error("Builder missing");
      const path = attachWorktree(builder.id, "pipeline-builder", "main");
      writeFileSync(join(path, "feature.txt"), "pipeline implementation\nsecond line\n");
      gitAt(path, "add", "feature.txt");
      gitAt(
        path,
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@localhost",
        "-c",
        `core.hooksPath=${join(env.dir, "no-hooks")}`,
        "commit",
        "--no-gpg-sign",
        "-m",
        "Implement pipeline issue",
      );
      env.ranTurn(builder.id);
      await env.setStatus(builder.id, "idle");
      env.restart();
      expect((await advance()).state).toBe("reviewing");
      expect((await advance()).state).toBe("reviewing");
      expect(env.starts).toHaveLength(2);
      const change = env.factory.localForge.changes.list(env.project.id)[0];
      const reviewer = env.factory.ctx.sessions
        .list(env.project.id)
        .find((s) => s.id !== builder.id);
      if (!change || !reviewer) throw new Error("Review assignment missing");
      attachWorktree(reviewer.id, "pipeline-reviewer", change.revision.headSha);
      await env.factory.submitLocalReview(reviewer.id, {
        revision: change.revision,
        verdict: "approve",
        body: "Independently reviewed",
      });
      expect((await advance()).state).toBe("reviewing");
      env.ranTurn(reviewer.id);
      await env.setStatus(reviewer.id, "idle");
      expect((await advance()).state).toBe("checking");
      const check = env.factory.localForge.checks.latest(change.revision.ref);
      expect(check?.results[0]?.output).toContain("real pipeline check");
      env.restart();
      expect((await advance()).state).toBe("ready");
      expect((await advance()).state).toBe("ready");
      const status = await env.factory.status(env.project.id);
      expect(status.local?.pipeline?.state).toBe("ready");
      expect(status.local?.changes[0]?.check).toEqual(check);
      expect(status.local?.changes[0]?.reviews[0]?.verdict).toBe("approve");
      expect(status.pullRequests).toEqual([]);
      expect(env.factory.localForge.checks.latest(change.revision.ref)).toEqual(check);
      expect(env.factory.localForge.issues.get(work.ref).state).toBe("open");
      expect(gitAt(env.project.path, "rev-parse", "main")).toBe(change.revision.baseSha);
      env.updateProject({ killSwitch: true });
      expect((await advance()).state).toBe("stopped");
      await expect(env.factory.completeLocalChangeForOwner(change.revision)).rejects.toThrow();
      env.updateProject({ killSwitch: false });
      await expect(
        env.factory.completeLocalChangeForOwner({
          ...change.revision,
          generation: change.revision.generation + 1,
        }),
      ).rejects.toThrow();
      if (scenario === "untrusted automatic") {
        const project = env.factory.ctx.projects.get(env.project.id);
        await env.factory.setMode(env.project.id, {
          mode: "software_factory",
          limits: { ...project.factoryLimits, autoMerge: true },
        });
        expect((await advance()).detail).toContain("Automatic merge authorization changed");
        expect(gitAt(env.project.path, "rev-parse", "main")).toBe(change.revision.baseSha);
        expect(env.factory.localForge.issues.get(work.ref).state).toBe("open");
      }
      if (mode === "automatic") {
        const project = env.factory.ctx.projects.get(env.project.id);
        await env.factory.setMode(env.project.id, {
          mode: "software_factory",
          limits: { ...project.factoryLimits, autoMerge: true, maxMergesPerDay: 0 },
        });
        expect((await advance()).detail).toContain("disabled or capped");
        // Unlimited merges lift only the count: the size limits still stop this one.
        await env.factory.setMode(env.project.id, {
          mode: "software_factory",
          limits: { ...project.factoryLimits, autoMerge: true, maxMergesPerDay: null },
          tuning: { maxChangedLines: 1 },
        });
        expect((await advance()).detail).toContain("size limits");
        expect(gitAt(env.project.path, "rev-parse", "main")).toBe(change.revision.baseSha);
        await env.factory.setMode(env.project.id, {
          mode: "software_factory",
          tuning: { maxChangedLines: 5000 },
        });
        expect((await advance()).detail).toContain("merged and issue closed");
      }
      const completed = await env.factory.completeLocalChangeForOwner(change.revision);
      expect(completed.attempt.mode).toBe(mode);
      expect(completed.attempt.state).toBe("merged");
      expect(completed.issueClosed).toBe(true);
      expect(gitAt(env.project.path, "rev-parse", "main")).toBe(change.revision.headSha);
      expect(env.factory.localForge.issues.get(work.ref).state).toBe("closed");
      env.restart();
      expect(await env.factory.completeLocalChangeForOwner(change.revision)).toEqual(completed);
      expect((await advance()).state).toBe("idle");
      expect(env.factory.localForge.merges.history(env.project.id)).toHaveLength(1);
    },
  );
});

describe("local revision recovery", () => {
  it.each(["review", "checks"] as const)(
    "revises after %s failure, invalidates evidence and respects the round limit",
    async (cause) => {
      writeFileSync(
        join(env.project.path, "check.cjs"),
        'if (require("node:fs").readFileSync("feature.txt", "utf8") !== "fixed") { process.exitCode = 1; console.log("needs fixing"); }',
      );
      const commit = (path: string, message: string) => {
        gitAt(path, "add", ".");
        gitAt(
          path,
          "-c",
          "user.name=Test",
          "-c",
          "user.email=test@localhost",
          "-c",
          `core.hooksPath=${join(env.dir, "no-hooks")}`,
          "commit",
          "--no-gpg-sign",
          "-m",
          message,
        );
      };
      commit(env.project.path, "Check the feature");
      const work = issue();
      env.updateProject({ autonomyMode: "assisted" });
      await env.factory.setMode(env.project.id, {
        mode: "software_factory",
        limits: env.factory.ctx.projects.get(env.project.id).factoryLimits,
        tuning: {
          builderProvider: agent.provider,
          builderModel: agent.model,
          reviewerProvider: agent.provider,
          reviewerModel: agent.model,
          maxReviewRounds: 2,
          maxFixAttempts: 1,
        },
      });
      env.localEndpointEvidence = { state: "configured", reason: "loopback_config" };
      const advance = async () => {
        const step = (await env.factory.tick(env.project.id)).localPipeline;
        if (!step) throw new Error("Missing local pipeline state");
        return step;
      };
      expect((await advance()).state).toBe("building");
      const builder = env.factory.ctx.sessions.list(env.project.id)[0];
      if (!builder) throw new Error("Missing builder");
      const path = attachWorktree(builder.id, "revision-builder", "main");
      writeFileSync(join(path, "feature.txt"), "broken");
      commit(path, "Initial implementation");
      env.ranTurn(builder.id);
      await env.setStatus(builder.id, "idle");
      expect((await advance()).state).toBe("reviewing");
      const forge = () => env.factory.localForge;
      const first = forge().changes.list(env.project.id)[0];
      if (!first) throw new Error("Missing first revision");
      const review = async (generation: number, verdict: "approve" | "request_changes") => {
        expect((await advance()).state).toBe("reviewing");
        const change = forge().changes.get(first.revision.ref);
        const reviewer = env.factory.ctx.sessions
          .list(env.project.id)
          .find((s) => s.workKey.includes(`:${generation}:${change.revision.headSha}`));
        if (!reviewer) throw new Error("Missing generation-specific reviewer");
        attachWorktree(reviewer.id, `revision-reviewer-${generation}`, change.revision.headSha);
        await env.factory.submitLocalReview(reviewer.id, {
          revision: change.revision,
          verdict,
          body: "Independently reviewed the implementation",
        });
        env.ranTurn(reviewer.id);
        await env.setStatus(reviewer.id, "idle");
      };
      await review(1, cause === "review" ? "request_changes" : "approve");
      if (cause === "checks") expect((await advance()).state).toBe("blocked");
      expect((await advance()).state).toBe("building");
      expect(env.messages).toHaveLength(1);
      expect(env.messages[0]?.sessionId).toBe(builder.id);
      expect(env.messages[0]?.text).toContain(`Failure source: ${cause}`);
      expect(forge().changes.pendingRevision(first.revision.ref)?.cause).toBe(cause);
      env.restart();
      expect((await advance()).state).toBe("building");
      await env.setStatus(builder.id, "idle");
      expect((await advance()).detail).toContain("unverified");
      expect(env.messages).toHaveLength(1);
      await expect(env.factory.completeLocalChangeForOwner(first.revision)).rejects.toThrow();
      env.ranTurn(builder.id);
      expect((await advance()).detail).toContain("new commit");
      expect(env.messages).toHaveLength(1);
      writeFileSync(join(path, "feature.txt"), cause === "review" ? "fixed" : "still broken");
      commit(path, "Revise implementation");
      env.ranTurn(builder.id);
      expect((await advance()).state).toBe("reviewing");
      const second = forge().changes.get(first.revision.ref);
      expect(second.revision.generation).toBe(2);
      expect(second.revision.headSha).not.toBe(first.revision.headSha);
      expect(forge().changes.currentReviews(first.revision.ref)).toEqual([]);
      expect(forge().checks.latest(first.revision.ref)).toBeNull();
      expect(forge().changes.pendingRevision(first.revision.ref)).toBeUndefined();
      await review(2, "approve");
      if (cause === "checks") {
        expect((await advance()).state).toBe("blocked");
        expect((await advance()).detail).toContain("revision limit reached");
        env.restart();
        expect((await advance()).detail).toContain("revision limit reached");
        expect(env.messages).toHaveLength(1);
        expect(forge().issues.get(work.ref).state).toBe("open");
        expect(gitAt(env.project.path, "rev-parse", "main")).toBe(first.revision.baseSha);
      } else {
        expect((await advance()).state).toBe("checking");
        expect((await advance()).state).toBe("ready");
        await expect(env.factory.completeLocalChangeForOwner(first.revision)).rejects.toThrow();
        expect((await env.factory.completeLocalChangeForOwner(second.revision)).issueClosed).toBe(
          true,
        );
        expect(gitAt(env.project.path, "rev-parse", "main")).toBe(second.revision.headSha);
      }
    },
  );
});

describe("production native activation", () => {
  it("requires owner opt-in and preflight, persists approval, and clears approval on mode exit", async () => {
    await env.close();
    setupEnv(false);
    env.updateProject({ autonomyMode: "assisted" });
    const id = env.project.id;
    const settings = {
      mode: "software_factory" as const,
      limits: env.factory.ctx.projects.get(id).factoryLimits,
      tuning: {
        builderProvider: agent.provider,
        builderModel: agent.model,
        reviewerProvider: agent.provider,
        reviewerModel: agent.model,
      },
    };
    expect(() => env.factory.setMode(id, settings)).toThrow("not available");
    expect(env.factory.data.loop(id)?.localActivatedAt).toBeFalsy();
    const confirmed = { ...settings, localActivation: true as const };
    gitAt(env.project.path, "remote", "add", "origin", "https://example.invalid/repo.git");
    await expect(env.factory.setMode(id, confirmed)).rejects.toThrow("without remotes");
    gitAt(env.project.path, "remote", "remove", "origin");
    await expect(env.factory.setMode(id, confirmed)).rejects.toThrow("explicit_config_required");
    expect(env.factory.ctx.projects.get(id).autonomyMode).toBe("assisted");
    expect(env.starts).toHaveLength(0);
    env.localEndpointEvidence = { state: "configured", reason: "loopback_config" };
    await env.factory.setMode(id, confirmed);
    const approved = env.factory.data.loop(id)?.localActivatedAt;
    expect(approved).toBeTruthy();
    expect((await env.factory.status(id)).local?.previewAvailable).toBe(true);
    env.restart();
    expect(env.factory.data.loop(id)?.localActivatedAt).toBe(approved);
    expect((await env.factory.tick(id)).localPipeline?.state).toBe("idle");
    await env.factory.setMode(id, { mode: "assisted" });
    expect(env.factory.data.loop(id)?.localActivatedAt).toBeNull();
    expect(() => env.factory.setMode(id, settings)).toThrow("not available");
  });
});

describe("native vision commit", () => {
  it("commits the exact saved vision and refuses unrelated changes", async () => {
    env.updateProject({ autonomyMode: "assisted" });
    const saved = await env.factory.putVision(
      env.project.id,
      "# Vision\n\n## Goals\n- Ship safely\n",
    );
    const state = await env.factory.localVisionStatus(env.project.id);
    expect(state.state).toBe("uncommitted");
    if (!state.baseSha) throw new Error("Missing base SHA");
    const request = {
      expectedPath: saved.path,
      expectedBaseSha: state.baseSha,
      expectedContents: saved.contents,
      confirmed: true as const,
    };
    writeFileSync(join(env.project.path, "unrelated.txt"), "owner work");
    await expect(env.factory.commitLocalVisionForOwner(env.project.id, request)).rejects.toThrow();
    expect(gitAt(env.project.path, "rev-parse", "HEAD")).toBe(state.baseSha);
    gitAt(env.project.path, "add", "unrelated.txt");
    gitAt(
      env.project.path,
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@localhost",
      "commit",
      "--no-gpg-sign",
      "-m",
      "Owner work",
      "--",
      "unrelated.txt",
    );
    await expect(env.factory.commitLocalVisionForOwner(env.project.id, request)).rejects.toThrow();
    const fresh = await env.factory.localVisionStatus(env.project.id);
    if (!fresh.baseSha) throw new Error("Missing updated base SHA");
    gitAt(env.project.path, "config", "user.name", "Test");
    gitAt(env.project.path, "config", "user.email", "test@localhost");
    const committed = await env.factory.commitLocalVisionForOwner(env.project.id, {
      ...request,
      expectedBaseSha: fresh.baseSha,
    });
    expect(committed.state).toBe("committed");
    expect(committed.baseSha).not.toBe(fresh.baseSha);
    expect(
      gitAt(env.project.path, "diff-tree", "--no-commit-id", "--name-only", "-r", "HEAD"),
    ).toBe(saved.path);
    expect(gitAt(env.project.path, "status", "--porcelain")).toBe("");
  });
});

describe("native issue replacement", () => {
  it("preserves the stopped assignment and gives an explicit replacement a fresh identity", async () => {
    const work = issue();
    const started = await env.factory.assignLocalIssue(work.ref, agent);
    if (started.status !== "started") throw new Error("Missing builder");
    const request = {
      expectedUpdatedAt: work.updatedAt,
      reason: "Stopped builder cannot safely resume",
      confirmed: true as const,
    };
    await expect(env.factory.replaceLocalIssueForOwner(work.ref, request)).rejects.toThrow();
    await env.factory.setKillSwitch(env.project.id, true);
    const result = await env.factory.replaceLocalIssueForOwner(work.ref, request);
    expect(result.previous).toMatchObject({ state: "closed", supersededBy: 2 });
    expect(result.replacement).toMatchObject({
      ref: { number: 2 },
      state: "open",
      replaces: 1,
      title: work.title,
      body: work.body,
    });
    env.restart();
    expect(env.factory.localForge.issues.get(work.ref)).toEqual(result.previous);
    expect(env.factory.localForge.issues.comments(work.ref)[0]?.body).toContain(request.reason);
    expect(env.repo.get(started.sessionId).status).toBe("stopped");
    expect(() =>
      env.factory.localForge.issues.update(work.ref, { state: "open" }, owner),
    ).toThrow();
    await expect(env.factory.replaceLocalIssueForOwner(work.ref, request)).rejects.toThrow();
    expect(env.factory.localForge.issues.list(env.project.id)).toHaveLength(2);
    await env.factory.setKillSwitch(env.project.id, false);
    const next = await env.factory.assignLocalIssue(result.replacement.ref, agent);
    expect(next.status).toBe("started");
    expect(env.starts[1]?.workKey).toBe("factory:local:issue:2");
  });
});

describe("native drain", () => {
  it("stops an active builder at the deadline without starting another issue", async () => {
    const work = issue();
    env.updateProject({ autonomyMode: "assisted" });
    await env.factory.setMode(env.project.id, {
      mode: "software_factory",
      limits: env.factory.ctx.projects.get(env.project.id).factoryLimits,
      tuning: {
        builderProvider: agent.provider,
        builderModel: agent.model,
        reviewerProvider: agent.provider,
        reviewerModel: agent.model,
      },
    });
    env.localEndpointEvidence = { state: "configured", reason: "loopback_config" };
    await env.factory.tick(env.project.id);
    const builder = env.factory.ctx.sessions.list(env.project.id)[0];
    if (!builder) throw new Error("Missing builder");
    issue();
    await env.factory.setKillSwitch(env.project.id, true, { mode: "drain", drainLimitMin: 1 });
    env.restart();
    env.clock.offsetMs += 61_000;
    const stopped = await env.factory.tick(env.project.id);
    expect(stopped.state).toBe("stopped");
    expect(stopped.drain).toBeNull();
    expect(env.stopped).toEqual([builder.id]);
    expect(env.starts).toHaveLength(1);
    expect(env.factory.localForge.issues.get(work.ref).state).toBe("open");
    expect(env.factory.ctx.projects.get(env.project.id).killSwitch).toBe(true);
  });

  it("finishes an assigned issue to its owner-review checkpoint after restart", async () => {
    const work = issue();
    env.updateProject({ autonomyMode: "assisted" });
    await env.factory.setMode(env.project.id, {
      mode: "software_factory",
      limits: env.factory.ctx.projects.get(env.project.id).factoryLimits,
      tuning: {
        builderProvider: agent.provider,
        builderModel: agent.model,
        reviewerProvider: agent.provider,
        reviewerModel: agent.model,
      },
    });
    env.localEndpointEvidence = { state: "configured", reason: "loopback_config" };
    const advance = async () => {
      const step = (await env.factory.tick(env.project.id)).localPipeline;
      if (!step) throw new Error("Missing local pipeline state");
      return step;
    };
    expect((await advance()).state).toBe("building");
    const builder = env.factory.ctx.sessions.list(env.project.id)[0];
    if (!builder) throw new Error("Missing builder");
    const path = attachWorktree(builder.id, "drain-builder", "main");
    const pending = issue();
    const drain = await env.factory.setKillSwitch(env.project.id, true, { mode: "drain" });
    expect(drain).toMatchObject({ on: false, draining: true, inFlight: 1 });
    expect((await env.factory.status(env.project.id)).drain?.total).toBe(1);
    env.restart();
    expect((await advance()).state).toBe("building");
    await expect(env.factory.assignLocalIssue(pending.ref, agent)).rejects.toThrow();
    writeFileSync(join(path, "feature.txt"), "finished");
    gitAt(path, "add", "feature.txt");
    gitAt(
      path,
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@localhost",
      "-c",
      `core.hooksPath=${join(env.dir, "no-hooks")}`,
      "commit",
      "--no-gpg-sign",
      "-m",
      "Finish assigned issue",
    );
    env.ranTurn(builder.id);
    await env.setStatus(builder.id, "idle");
    expect((await advance()).state).toBe("reviewing");
    expect((await advance()).state).toBe("reviewing");
    const change = env.factory.localForge.changes.list(env.project.id)[0];
    const reviewer = env.factory.ctx.sessions.list(env.project.id).find((s) => s.id !== builder.id);
    if (!change || !reviewer) throw new Error("Missing reviewer");
    attachWorktree(reviewer.id, "drain-reviewer", change.revision.headSha);
    await env.factory.submitLocalReview(reviewer.id, {
      revision: change.revision,
      verdict: "approve",
      body: "Independently reviewed",
    });
    env.ranTurn(reviewer.id);
    await env.setStatus(reviewer.id, "idle");
    expect((await advance()).state).toBe("checking");
    expect((await advance()).state).toBe("stopped");
    const status = await env.factory.status(env.project.id);
    expect(status.killSwitch).toBe(true);
    expect(status.drain).toBeNull();
    expect(env.starts).toHaveLength(2);
    expect(env.stopped).toEqual([]);
    expect(env.repo.get(builder.id).status).toBe("idle");
    expect(env.factory.localForge.issues.get(work.ref).state).toBe("open");
    expect(env.factory.localForge.issues.get(pending.ref).state).toBe("open");
    await env.factory.setKillSwitch(env.project.id, false);
    expect((await advance()).state).toBe("ready");
    expect((await env.factory.completeLocalChangeForOwner(change.revision)).issueClosed).toBe(true);
    expect((await advance()).state).toBe("building");
    expect(env.starts).toHaveLength(3);
  });
});

describe("native dark factory", () => {
  it.each([true, false])("files a scout report only when evidence is real (%s)", async (valid) => {
    await env.close();
    setupEnv(false);
    const id = env.project.id;
    env.updateProject({ autonomyMode: "assisted" });
    env.localEndpointEvidence = { state: "configured", reason: "loopback_config" };
    await env.factory.setMode(id, {
      mode: "dark_factory",
      localActivation: true,
      limits: env.factory.ctx.projects.get(id).factoryLimits,
      tuning: {
        builderProvider: agent.provider,
        builderModel: agent.model,
        reviewerProvider: agent.provider,
        reviewerModel: agent.model,
        scoutProvider: agent.provider,
        scoutModel: agent.model,
        minBacklog: 0,
      },
    });
    await env.factory.runScout(id);
    const scout = env.factory.ctx.sessions.list(id)[0];
    if (!scout) throw new Error("Missing scout");
    expect(scout.autonomy).toBe("read_only");
    const round = env.factory.data.loop(id)?.localScout;
    if (!round) throw new Error("Missing round");
    attachWorktree(scout.id, "local-scout", round.baseSha);
    const finding = {
      path: "check.cjs",
      excerpt: valid ? 'console.log("real pipeline check");' : "invented source excerpt",
      title: "Strengthen check",
      summary: "Exercise the actual implementation",
      acceptanceCriteria: ["Check detects a regression"],
    };
    expect(env.factory.canReportLocalScout(scout.id)).toBe(true);
    env.factory.reportLocalScout(scout.id, { findings: [finding, finding] });
    expect(() => env.factory.reportLocalScout(scout.id, { findings: [] })).toThrow();
    expect(env.factory.localForge.issues.list(id)).toHaveLength(0);
    env.ranTurn(scout.id);
    await env.setStatus(scout.id, "idle");
    env.restart();
    await env.factory.tick(id);
    const issues = env.factory.localForge.issues.list(id);
    if (!valid) {
      expect(issues).toHaveLength(0);
      expect(env.factory.data.loop(id)?.localScout?.state).toBe("aborted");
      await env.factory.tick(id);
      expect(env.starts).toHaveLength(1);
      return;
    }
    expect(issues).toHaveLength(1);
    expect(issues[0]?.discovery).toMatchObject({ roundId: round.id, baseSha: round.baseSha });
    expect(env.factory.data.loop(id)?.localScout?.filed).toBe(1);
    env.restart();
    await env.factory.tick(id);
    expect(env.factory.localForge.issues.list(id)).toHaveLength(1);
    expect(env.starts).toHaveLength(2);
    expect(env.starts[1]?.workKey).toBe("factory:local:issue:1");
  });
});

describe("interrupted native review recovery", () => {
  it.each([true, false])("resumes once after a budget pause (settles: %s)", async (settles) => {
    const work = issue();
    env.updateProject({ autonomyMode: "assisted" });
    await env.factory.setMode(env.project.id, {
      mode: "software_factory",
      limits: env.factory.ctx.projects.get(env.project.id).factoryLimits,
      tuning: {
        builderProvider: agent.provider,
        builderModel: agent.model,
        reviewerProvider: agent.provider,
        reviewerModel: agent.model,
      },
    });
    env.localEndpointEvidence = { state: "configured", reason: "loopback_config" };
    const advance = async () => (await env.factory.tick(env.project.id)).localPipeline;
    await advance();
    const builder = env.factory.ctx.sessions.list(env.project.id)[0];
    if (!builder) throw new Error("Missing builder");
    const path = attachWorktree(builder.id, "recovery-builder", "main");
    writeFileSync(join(path, "feature.txt"), "implementation");
    gitAt(path, "add", "feature.txt");
    gitAt(
      path,
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@localhost",
      "commit",
      "--no-gpg-sign",
      "-m",
      "Implement issue",
    );
    env.ranTurn(builder.id);
    await env.setStatus(builder.id, "idle");
    await advance();
    await advance();
    const change = env.factory.localForge.changes.list(env.project.id)[0];
    const reviewer = env.factory.ctx.sessions.list(env.project.id).find((s) => s.id !== builder.id);
    if (!change || !reviewer) throw new Error("Missing review assignment");
    attachWorktree(reviewer.id, "recovery-reviewer", change.revision.headSha);
    env.spend.usd = 10;
    expect((await env.factory.tick(env.project.id)).state).toBe("paused");
    expect(env.stopped).toEqual([reviewer.id]);
    env.spend.usd = 0;
    env.restart();
    expect((await advance())?.state).toBe("blocked");
    expect(env.messages).toHaveLength(0);
    await env.factory.resume(env.project.id);
    expect((await advance())?.state).toBe("reviewing");
    expect(env.messages).toHaveLength(1);
    expect(env.messages[0]?.sessionId).toBe(reviewer.id);
    expect(env.messages[0]?.text).toContain(change.revision.headSha);
    expect(env.starts).toHaveLength(2);
    env.restart();
    if (!settles) {
      await env.setStatus(reviewer.id, "stopped");
      expect((await advance())?.state).toBe("blocked");
      expect(env.messages).toHaveLength(1);
      expect(env.factory.localForge.checks.latest(change.revision.ref)).toBeNull();
      return;
    }
    await env.factory.submitLocalReview(reviewer.id, {
      revision: change.revision,
      verdict: "approve",
      body: "Independently reviewed after resume",
    });
    env.ranTurn(reviewer.id);
    await env.setStatus(reviewer.id, "idle");
    expect((await advance())?.state).toBe("checking");
    expect((await advance())?.state).toBe("ready");
    expect(env.factory.localForge.issues.get(work.ref).state).toBe("open");
    expect(env.starts).toHaveLength(2);
    expect(env.messages).toHaveLength(1);
  });
});

function recordTextReviewCall(sessionId: string, toolName = "factory_submit_local_review") {
  const session = env.repo.get(sessionId);
  const threadId = session.rootThreadId ?? `t-${sessionId}`;
  const turnId = `text-review-${env.repo.turnCount(sessionId)}`;
  const events: AgentEvent[] = [
    ...(session.rootThreadId
      ? []
      : [{ type: "thread.started" as const, thread: { id: threadId } }]),
    { type: "turn.started", threadId, turnId },
    {
      type: "item.completed",
      threadId,
      turnId,
      item: {
        id: `${turnId}-call`,
        kind: "tool_call",
        toolKind: "other",
        status: "failed",
        toolName,
        title: "Written as text, not run",
        input: {},
        error: {
          code: "tool_call_as_text",
          message: "The model wrote this call as text, so it never ran.",
        },
      },
    },
    { type: "turn.completed", threadId, turnId },
  ];
  env.store.append(events.map((event) => agentEventToNewEvent(sessionId, event)));
}

describe("native review submission recovery", () => {
  it.each([
    "success",
    "qualified diagnostic",
    "exhausted",
    "empty retry",
    "owner retry",
    "owner retry exhausted",
    "no diagnostic",
    "older diagnostic",
    "other tool",
    "wrong reviewer",
    "prior verdict",
    "stale head",
    "budget",
    "kill",
    "drain",
    "uncertain delivery",
  ])("corrects a textual submission without bypassing admission (%s)", async (scenario) => {
    const succeeds = scenario === "success" || scenario === "qualified diagnostic";
    const ownerRetry = scenario === "owner retry" || scenario === "owner retry exhausted";
    const exhausts = scenario === "exhausted" || scenario === "empty retry" || ownerRetry;
    issue();
    env.updateProject({ autonomyMode: "assisted" });
    await env.factory.setMode(env.project.id, {
      mode: "software_factory",
      limits: env.factory.ctx.projects.get(env.project.id).factoryLimits,
      tuning: {
        builderProvider: agent.provider,
        builderModel: agent.model,
        reviewerProvider: agent.provider,
        reviewerModel: agent.model,
      },
    });
    env.localEndpointEvidence = { state: "configured", reason: "loopback_config" };
    const advance = async () => (await env.factory.tick(env.project.id)).localPipeline;
    await advance();
    const builder = env.factory.ctx.sessions.list(env.project.id)[0];
    if (!builder) throw new Error("Missing builder");
    const path = attachWorktree(builder.id, "recovery-builder", "main");
    writeFileSync(join(path, "feature.txt"), "implementation");
    gitAt(path, "add", "feature.txt");
    gitAt(
      path,
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@localhost",
      "commit",
      "--no-gpg-sign",
      "-m",
      "Implement issue",
    );
    env.ranTurn(builder.id);
    await env.setStatus(builder.id, "idle");
    await advance();
    await advance();
    const change = env.factory.localForge.changes.list(env.project.id)[0];
    const reviewer = env.factory.ctx.sessions.list(env.project.id).find((s) => s.id !== builder.id);
    if (!change || !reviewer) throw new Error("Missing review assignment");
    attachWorktree(reviewer.id, "recovery-reviewer", change.revision.headSha);
    if (scenario === "wrong reviewer") recordTextReviewCall(builder.id);
    if (scenario === "no diagnostic" || scenario === "wrong reviewer") {
      env.ranTurn(reviewer.id);
    } else if (scenario === "qualified diagnostic") {
      recordTextReviewCall(reviewer.id, "codeden_factory_submit_local_review");
    } else {
      recordTextReviewCall(
        reviewer.id,
        scenario === "other tool" ? "unrelated_tool" : "factory_submit_local_review",
      );
    }
    if (scenario === "older diagnostic") env.ranTurn(reviewer.id);
    await env.setStatus(reviewer.id, "idle");
    if (scenario === "prior verdict") {
      await env.factory.submitLocalReview(reviewer.id, {
        revision: change.revision,
        verdict: "approve",
        body: "Authenticated review",
      });
      expect((await advance())?.state).toBe("checking");
      expect(env.messages).toHaveLength(0);
      return;
    }
    if (scenario === "stale head") {
      gitAt(
        path,
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@localhost",
        "commit",
        "--allow-empty",
        "--no-gpg-sign",
        "-m",
        "Advance published head",
      );
    }
    if (scenario === "budget") env.spend.usd = 10;
    if (scenario === "kill") await env.factory.setKillSwitch(env.project.id, true);
    if (scenario === "drain") {
      await env.factory.setKillSwitch(env.project.id, true, { mode: "drain" });
    }
    if (!succeeds && !exhausts && scenario !== "uncertain delivery") {
      await advance();
      expect(env.messages).toHaveLength(0);
      expect(env.starts).toHaveLength(2);
      expect(env.factory.localForge.checks.latest(change.revision.ref)).toBeNull();
      expect(env.factory.data.loop(env.project.id)?.localReviewSubmissionRetries).toBeUndefined();
      return;
    }
    expect((await advance())?.state).toBe("reviewing");
    expect(env.messages).toHaveLength(1);
    expect(env.messages[0]?.sessionId).toBe(reviewer.id);
    expect(env.messages[0]?.text).toContain("actual codeden_factory_submit_local_review tool");
    expect(env.messages[0]?.text).toContain("already completed review");
    expect(env.messages[0]?.text).toContain(change.revision.headSha);
    expect(env.starts).toHaveLength(2);
    expect(env.factory.localForge.changes.currentReviews(change.revision.ref)).toEqual([]);
    expect(env.factory.localForge.checks.latest(change.revision.ref)).toBeNull();
    env.restart();
    expect(env.factory.data.loop(env.project.id)?.localReviewSubmissionRetries).toEqual([
      { sessionId: reviewer.id, priorTurnCount: 1 },
    ]);
    if (scenario === "uncertain delivery") {
      await env.setStatus(reviewer.id, "idle");
    } else if (exhausts) {
      if (scenario === "empty retry") env.ranTurn(reviewer.id);
      else recordTextReviewCall(reviewer.id);
      await env.setStatus(reviewer.id, "idle");
    } else {
      await env.factory.submitLocalReview(reviewer.id, {
        revision: change.revision,
        verdict: "approve",
        body: "Authenticated review after retry",
      });
      env.ranTurn(reviewer.id);
      await env.setStatus(reviewer.id, "idle");
    }
    if (succeeds) {
      expect((await advance())?.state).toBe("checking");
      expect((await advance())?.state).toBe("ready");
    } else {
      const blocked = await advance();
      expect(blocked?.state).toBe("blocked");
      expect(blocked?.detail).toContain(exhausts ? "retry exhausted" : "completion is unverified");
      expect(env.factory.localForge.checks.latest(change.revision.ref)).toBeNull();
    }
    await advance();
    expect(env.messages).toHaveLength(1);
    expect(env.starts).toHaveLength(2);
    if (ownerRetry) {
      const request = {
        revision: change.revision,
        reviewerSessionId: reviewer.id,
        confirmed: true as const,
      };
      expect(
        (await env.factory.status(env.project.id)).local?.assignments?.[0]?.reviewRetryAvailable,
      ).toBe(true);
      await expect(
        env.factory.retryLocalReviewForOwner({ ...request, reviewerSessionId: builder.id }),
      ).rejects.toThrow();
      await expect(
        env.factory.retryLocalReviewForOwner({
          ...request,
          revision: { ...change.revision, generation: change.revision.generation + 1 },
        }),
      ).rejects.toThrow();
      await env.factory.retryLocalReviewForOwner(request);
      expect(env.messages).toHaveLength(2);
      expect(env.messages[1]?.sessionId).toBe(reviewer.id);
      expect(env.messages[1]?.text).toContain(change.revision.headSha);
      expect(env.starts).toHaveLength(2);
      expect(env.factory.localForge.changes.currentReviews(change.revision.ref)).toEqual([]);
      expect(env.factory.localForge.checks.latest(change.revision.ref)).toBeNull();
      env.restart();
      expect(env.factory.data.loop(env.project.id)?.localReviewOwnerRetries).toEqual([
        { sessionId: reviewer.id, priorTurnCount: 2 },
      ]);
      await env.setStatus(reviewer.id, "idle");
      expect((await advance())?.detail).toContain("completion is unverified");
      if (scenario === "owner retry") {
        await env.factory.submitLocalReview(reviewer.id, {
          revision: change.revision,
          verdict: "approve",
          body: "Authenticated owner-triggered review",
        });
      }
      env.ranTurn(reviewer.id);
      await env.setStatus(reviewer.id, "idle");
      if (scenario === "owner retry") {
        expect((await advance())?.state).toBe("checking");
        expect((await advance())?.state).toBe("ready");
      } else {
        expect((await advance())?.detail).toContain("Owner reviewer retry exhausted");
        expect(env.factory.localForge.checks.latest(change.revision.ref)).toBeNull();
      }
      await expect(env.factory.retryLocalReviewForOwner(request)).rejects.toThrow();
      expect(env.messages).toHaveLength(2);
    }
  });
});

describe("local scheduler readiness", () => {
  it("pauses durably and stops active work when the daily budget is reached", async () => {
    issue();
    env.updateProject({ autonomyMode: "assisted" });
    await env.factory.setMode(env.project.id, {
      mode: "software_factory",
      limits: env.factory.ctx.projects.get(env.project.id).factoryLimits,
      tuning: {
        builderProvider: agent.provider,
        builderModel: agent.model,
        reviewerProvider: agent.provider,
        reviewerModel: agent.model,
      },
    });
    env.localEndpointEvidence = { state: "configured", reason: "loopback_config" };
    expect((await env.factory.tick(env.project.id)).localPipeline?.state).toBe("building");
    const builder = env.factory.ctx.sessions.list(env.project.id)[0];
    if (!builder) throw new Error("Missing builder");
    env.spend.usd = 10;
    const paused = await env.factory.tick(env.project.id);
    expect(paused.state).toBe("paused");
    expect(paused.pausedReason).toContain("daily budget reached");
    expect(env.stopped).toEqual([builder.id]);
    env.restart();
    env.spend.usd = 0;
    expect((await env.factory.tick(env.project.id)).state).toBe("paused");
    expect(env.starts).toHaveLength(1);
    expect(env.stopped).toEqual([builder.id]);
    await env.factory.resume(env.project.id);
    expect((await env.factory.tick(env.project.id)).localPipeline?.detail).toContain(
      "Builder needs recovery",
    );
    expect(env.starts).toHaveLength(1);
  });

  it("does not run the GitHub path or dispatch to automatic models", async () => {
    issue();
    const github = vi.spyOn(env.gh, "openIssues").mockImplementation(() => {
      throw new Error("GitHub must not be used by a local tick");
    });
    const loop = env.factory.data.loopOrNew(env.project.id);
    env.factory.data.saveLoop({ ...loop, enabledAt: env.now().toISOString() });
    expect((await env.factory.tick(env.project.id)).localPipeline?.state).toBe("blocked");
    expect(env.starts).toHaveLength(0);
    env.updateProject({ autonomyMode: "dark_factory" });
    expect((await env.factory.tick(env.project.id)).localPipeline?.state).toBe("blocked");
    expect(env.starts).toHaveLength(0);
    const status = await env.factory.status(env.project.id);
    expect(status.local?.issues).toHaveLength(1);
    expect(status.local?.pipeline?.state).toBe("blocked");
    expect(status.githubLogin).toBeNull();
    expect(status.pullRequests).toEqual([]);
    await expect(
      env.factory.setKillSwitch(env.project.id, true, { mode: "drain" }),
    ).rejects.toThrow("Local drain is not available");
    await expect(env.factory.runScout(env.project.id)).rejects.toThrow("Local Dark Factory");
    expect(github).not.toHaveBeenCalled();
  });
});
