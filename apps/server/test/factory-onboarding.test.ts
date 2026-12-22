import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Project, parseVision } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runTool } from "../src/services/exec";
import { detectToolchains, vacuousCheck } from "../src/services/factory/toolchains";
import { ProjectNotes } from "../src/services/orchestration/notes";
import type { StoredStartMeta } from "../src/services/sessions/repo";
import { sampleSession } from "./helpers";
import { createFactoryEnv, type FactoryEnv } from "./support/factory-env";

const agent = { provider: "opencode", model: "local/test-model" };
const defaults = {
  mode: "dark_factory" as const,
  builder: agent,
  reviewer: agent,
  scout: agent,
  dailyBudgetUsd: 10,
  maxConcurrentAgents: 1,
  autoMerge: true,
};
const VISION = "# Vision\n\n## Goals\n- Convert temperatures on the command line\n";

let env: FactoryEnv;
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, ...args], { stdio: "pipe" })
    .toString()
    .trim();

/** An imported repository without a commit, a remote or a file. */
async function emptyProject(name = "fresh"): Promise<Project> {
  const path = join(env.dir, name);
  mkdirSync(path);
  git(path, "init", "--initial-branch=main", "--template=");
  git(path, "config", "user.name", "Test");
  git(path, "config", "user.email", "test@localhost");
  return (await env.projects.create({ source: { type: "local", path } })).project;
}

async function prepared(): Promise<Project> {
  const project = await emptyProject();
  const { onboarding } = env.factory;
  await onboarding.saveVision(project.id, VISION);
  await onboarding.saveConfig(project.id, { checks: ["npm test"] });
  await onboarding.commitSetup(project.id);
  return project;
}

beforeEach(() => {
  env = createFactoryEnv({ providers: ["opencode"], exec: runTool });
  env.gh.githubProjects.clear();
  env.models.opencode = [{ id: agent.model, label: "Local", efforts: [] }];
  env.localEndpointEvidence = { state: "configured", reason: "loopback_config" };
  env.settings.update({ factory: { defaults } });
});

afterEach(() => env.close());

describe("factory defaults", () => {
  it("are copied into new projects only, which can then change their own", async () => {
    const existing = env.projects.get(env.project.id);
    const project = await emptyProject();
    expect(project.autonomyMode).toBe("assisted");
    expect(project.factoryLimits).toMatchObject({
      maxConcurrentSessions: 1,
      autoMerge: true,
      dailyBudget: { usd: 10 },
    });
    const loop = env.factory.data.loop(project.id);
    expect(loop?.tuning).toMatchObject({ builderModel: agent.model, scoutModel: agent.model });
    expect(loop?.enabledAt).toBeNull();
    expect(env.projects.get(existing.id)).toEqual(existing);
    expect(env.factory.data.loop(existing.id)).toBeUndefined();

    await env.factory.setMode(project.id, {
      mode: "assisted",
      limits: { ...project.factoryLimits, dailyBudget: { usd: 3 } },
      tuning: { builderModel: "local/other" },
    });
    env.settings.update({ factory: { defaults: { dailyBudgetUsd: 50, autoMerge: false } } });
    expect(env.projects.get(project.id).factoryLimits).toMatchObject({
      dailyBudget: { usd: 3 },
      autoMerge: true,
    });
    expect(env.factory.data.loop(project.id)?.tuning.builderModel).toBe("local/other");
  });

  it("give new projects the daily merge limit, unlimited included, and keep existing ones", async () => {
    const before = await emptyProject("before");
    expect(before.factoryLimits.maxMergesPerDay).toBe(5);
    env.settings.update({ factory: { defaults: { maxMergesPerDay: null } } });
    expect(env.settings.get().factory.defaults).toMatchObject({
      maxMergesPerDay: null,
      ...defaults,
    });
    const unlimited = await emptyProject("unlimited");
    expect(unlimited.factoryLimits.maxMergesPerDay).toBeNull();
    await env.factory.setMode(unlimited.id, {
      mode: "assisted",
      limits: { ...unlimited.factoryLimits, maxMergesPerDay: 12 },
    });
    env.settings.update({ factory: { defaults: { maxMergesPerDay: 20 } } });
    const higher = await emptyProject("higher");
    env.restart();
    const limitOf = (id: string) => env.projects.get(id).factoryLimits.maxMergesPerDay;
    expect([before, unlimited, higher].map((p) => limitOf(p.id))).toEqual([5, 12, 20]);
  });

  it("prepare local projects for Assisted when the native local factory is off", async () => {
    env.settings.update({ factory: { defaults: { nativeLocal: false } } });
    const project = await emptyProject();
    expect((await env.factory.onboarding.inspect(project.id)).targetMode).toBe("assisted");
  });

  it("reach an existing project only when they are applied to it", async () => {
    env.settings.update({ factory: { defaults: { mode: "assisted", dailyBudgetUsd: 1 } } });
    const project = await emptyProject();
    env.settings.update({ factory: { defaults } });
    await env.factory.onboarding.applyDefaults(project.id);
    expect(env.projects.get(project.id)).toMatchObject({
      autonomyMode: "assisted",
      factoryLimits: { dailyBudget: { usd: 10 } },
    });
    expect((await env.factory.onboarding.inspect(project.id)).targetMode).toBe("dark_factory");
  });
});

describe("project onboarding", () => {
  it("prepares an empty repository without a commit, and starts only on the user's activation", async () => {
    const project = await emptyProject();
    const { onboarding } = env.factory;
    const before = await onboarding.inspect(project.id);
    expect(before).toMatchObject({
      ready: false,
      toolchains: [],
      repository: { empty: true, headSha: null, trackedFiles: 0 },
      vision: { state: "missing" },
    });
    const early = await onboarding.requestActivation(project.id, "pm-1", "Go");
    expect(early.requested).toBe(false);
    expect(early.missing.length).toBeGreaterThan(0);

    await onboarding.saveVision(project.id, VISION);
    await onboarding.saveConfig(project.id, { checks: ["npm test"] });
    // The project manager's own turn is under way while it commits.
    env.repo.create(
      {
        ...sampleSession,
        id: "pm-1",
        projectId: project.id,
        role: "pm",
        status: "running",
      },
      {} as StoredStartMeta,
    );
    const { headSha } = await onboarding.commitSetup(project.id);
    expect(git(project.path, "rev-parse", "HEAD")).toBe(headSha);
    expect(git(project.path, "status", "--porcelain")).toBe("");
    expect(git(project.path, "ls-tree", "-r", "--name-only", "HEAD").split("\n")).toEqual([
      ".codeden/VISION.md",
      ".codeden/project.json",
    ]);

    const asked = await onboarding.requestActivation(project.id, "pm-1", "A converter");
    expect(asked).toMatchObject({ requested: true, state: { ready: true } });
    expect(env.projects.get(project.id).autonomyMode).toBe("assisted");
    expect(env.inbox.list({ projectId: project.id })).toHaveLength(1);

    const { fingerprint } = await onboarding.inspect(project.id);
    await env.factory.activateOnboarding(project.id, { fingerprint, confirmed: true });
    expect(env.projects.get(project.id).autonomyMode).toBe("dark_factory");
    expect(env.factory.data.loop(project.id)).toMatchObject({
      localActivatedAt: expect.any(String),
      onboarding: { proposal: null, activatedAt: expect.any(String) },
    });
    expect(env.inbox.list({ projectId: project.id })).toHaveLength(0);
    await expect(
      env.factory.activateOnboarding(project.id, { fingerprint, confirmed: true }),
    ).rejects.toMatchObject({ code: "stale_activation" });
    await expect(onboarding.saveVision(project.id, VISION)).rejects.toMatchObject({
      code: "local_admission",
    });
  });

  it("refuses an activation once the settings or the commit it showed have changed", async () => {
    const project = await prepared();
    const { onboarding } = env.factory;
    const shown = (await onboarding.inspect(project.id)).fingerprint;
    await env.factory.setMode(project.id, {
      mode: "assisted",
      limits: { ...project.factoryLimits, dailyBudget: { usd: 99 } },
    });
    const activate = (fingerprint: string) =>
      env.factory.activateOnboarding(project.id, { fingerprint, confirmed: true });
    await expect(activate(shown)).rejects.toMatchObject({ code: "stale_activation" });
    const next = (await onboarding.inspect(project.id)).fingerprint;
    git(project.path, "commit", "--allow-empty", "--no-gpg-sign", "-m", "Other work");
    await expect(activate(next)).rejects.toMatchObject({ code: "stale_activation" });
    expect(env.projects.get(project.id).autonomyMode).toBe("assisted");
  });

  it("keeps the local-only guard: no activation without a loopback model", async () => {
    const project = await prepared();
    env.localEndpointEvidence = { state: "unverified", reason: "explicit_config_required" };
    const { onboarding } = env.factory;
    expect((await onboarding.requestActivation(project.id, "pm-1", "Go")).requested).toBe(false);
    const { fingerprint } = await onboarding.inspect(project.id);
    await expect(
      env.factory.activateOnboarding(project.id, { fingerprint, confirmed: true }),
    ).rejects.toMatchObject({ code: "local_admission" });
  });

  it("commits nothing else and waits for working agents", async () => {
    const project = await emptyProject();
    const { onboarding } = env.factory;
    await onboarding.saveVision(project.id, VISION);
    await onboarding.saveConfig(project.id, { checks: ["npm test"] });
    writeFileSync(join(project.path, "draft.txt"), "mine");
    await expect(onboarding.commitSetup(project.id)).rejects.toThrow("draft.txt");
    expect(readFileSync(join(project.path, "draft.txt"), "utf8")).toBe("mine");
    git(project.path, "add", "draft.txt");
    git(project.path, "commit", "--no-gpg-sign", "-m", "Mine", "--", "draft.txt");
    env.repo.create(
      {
        ...sampleSession,
        id: "a-1",
        projectId: project.id,
        role: "agent",
        status: "running",
      },
      {} as StoredStartMeta,
    );
    await expect(onboarding.commitSetup(project.id)).rejects.toMatchObject({
      code: "project_busy",
    });
  });

  it("never drops protected areas, the user's edits or their checks", async () => {
    const project = await prepared();
    const { onboarding } = env.factory;
    const file = join(project.path, ".codeden", "VISION.md");
    expect(parseVision(readFileSync(file, "utf8")).protectedAreas.topics).toContain("payments");

    writeFileSync(file, `${readFileSync(file, "utf8")}- \`src/core/**\`\n`);
    await expect(onboarding.saveVision(project.id, VISION)).rejects.toMatchObject({
      code: "user_edits",
    });
    const config = join(project.path, ".codeden", "project.json");
    writeFileSync(config, JSON.stringify({ checks: ["npm run audit"], custom: 1 }));
    await onboarding.saveConfig(project.id, { checks: ["npm test"] });
    expect(JSON.parse(readFileSync(config, "utf8"))).toEqual({
      checks: ["npm run audit", "npm test"],
      custom: 1,
    });
    await onboarding.commitSetup(project.id);
    const { restored } = await onboarding.saveVision(project.id, `${VISION}- And lengths\n`);
    expect(restored).toContain("`src/core/**`");
    expect(parseVision(readFileSync(file, "utf8"))).toMatchObject({
      goals: ["Convert temperatures on the command line", "And lengths"],
      protectedAreas: { globs: expect.arrayContaining(["src/core/**", "**/auth/**"]) },
    });
  });

  it("refuses a vision without goals and checks that prove nothing", async () => {
    const project = await emptyProject();
    const { onboarding } = env.factory;
    await expect(onboarding.saveVision(project.id, "# Vision\n")).rejects.toMatchObject({
      code: "invalid_vision",
    });
    for (const command of [
      "true",
      "exit 0",
      "echo ok && exit 0",
      "npm test || true",
      "npm test; exit 0",
      "npm test --if-present",
      "vitest run --passWithNoTests",
      "node --test",
    ]) {
      await expect(
        onboarding.saveConfig(project.id, { checks: [command] }),
        command,
      ).rejects.toMatchObject({ code: "vacuous_check" });
    }
    expect(existsSync(join(project.path, ".codeden", "project.json"))).toBe(false);
    expect(vacuousCheck("node --test", ["test/a.test.js"])).toBeNull();
    expect(vacuousCheck("cd web && npm test", [])).toBeNull();
  });

  it("detects toolchains only from the repository's own files", () => {
    const root = join(env.dir, "node-app");
    mkdirSync(root);
    writeFileSync(
      join(root, "package.json"),
      JSON.stringify({
        scripts: { test: "vitest run", lint: " " },
        devDependencies: { vitest: "4" },
      }),
    );
    writeFileSync(join(root, "pnpm-lock.yaml"), "");
    expect(detectToolchains(root, ["package.json", "pnpm-lock.yaml", "go.mod"])).toEqual([
      {
        name: "Node.js (pnpm)",
        evidence: "package.json",
        suggestedSetup: ["pnpm install"],
        suggestedChecks: ["pnpm install", "pnpm run test"],
      },
    ]);
  });

  it("keeps the project manager's notes out of a checkout being prepared", async () => {
    const project = await emptyProject();
    const notes = new ProjectNotes(env.projects, env.db.db, env.store);
    notes.write(project.id, "Uses npm", "replace");
    expect(notes.read(project.id)).toContain("Uses npm");
    expect(git(project.path, "status", "--porcelain")).toBe("");
  });
});
