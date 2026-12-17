import {
  type ClaudeSdkStatus,
  CliTool,
  type CliUpdateStatus,
  CODEDEN_VERSION,
  type DiffResult,
  READ_ALOUD_SUMMARY_MAX_CHARS,
  type SetupStatus,
  type SystemUsage,
  speechExcerpt,
} from "@codeden/contracts";
import type { CodeDenClient } from "../client";
import { mockAuthApi, mockNetworkApi } from "../network-api";
import { mockUpdatesApi } from "../updates-api";
import { mockTerminal } from "./channels";
import {
  ciFailureShot,
  contrastComparison,
  generatedIllustration,
  storefrontFrame,
} from "./fixtures/images";
import { listDir, setupChecks } from "./fixtures/ops";
import {
  allPaths,
  fileContents,
  fileTree,
  sessionDiffs,
  slashCommands,
} from "./fixtures/workbench";
import type { MockWorld } from "./world";

const delay = <T>(value: T, ms = 120): Promise<T> =>
  new Promise((resolve) => setTimeout(() => resolve(structuredClone(value)), ms));

/** Providers whose (mock) history was hidden in this page load. */
const hiddenHistory = new Set<string>();

/**
 * Open the mock UI with `?mock-update` to see the update banner and Settings > About as a
 * packaged install with a newer release out (read once per page load, so it survives navigation).
 */
const mockUpdate =
  typeof window !== "undefined" && /[?&]mock-update\b/.test(window.location.search);
const [major = 0, minor = 0, patch = 0] = CODEDEN_VERSION.split(".").map((n) => Number(n) || 0);

const artifacts: Record<string, () => string> = {
  "art-storefront": () => storefrontFrame(1, "http://localhost:5173/products"),
  "art-ci-shot": ciFailureShot,
  "art-contrast": contrastComparison,
  "art-hero": () => generatedIllustration(1),
};

type WorkbenchApi = Pick<
  CodeDenClient,
  | "getSetupStatus"
  | "getCliUpdates"
  | "installCliUpdate"
  | "getUpdates"
  | "getSystemUsage"
  | "updates"
  | "network"
  | "auth"
  | "loginCommand"
  | "refreshModels"
  | "projectModels"
  | "getProviderHistory"
  | "hideProviderHistory"
  | "getClaudeSdkStatus"
  | "installClaudeSdk"
  | "completeSetup"
  | "listDirectory"
  | "createDirectory"
  | "getDiff"
  | "restoreFiles"
  | "gitStatus"
  | "gitCommit"
  | "gitPush"
  | "speechSummary"
  | "listFiles"
  | "readFile"
  | "searchMentions"
  | "listSlashCommands"
  | "searchProjectMentions"
  | "listProjectSlashCommands"
  | "listProjectChecks"
  | "openTerminal"
  | "artifactUrl"
  | "remoteImageUrl"
>;

/** Setup, workbench and agent-configuration parts of the mock client. */
export function workbenchApi(world: MockWorld): WorkbenchApi {
  const createdFolders = new Map<string, string[]>();
  let codexFixed = false;
  const upgraded = new Map<string, string>();
  const cliUpdates = (): CliUpdateStatus => ({
    enabled: true,
    checkedAt: new Date().toISOString(),
    tools: setupChecks.flatMap(({ id, label, version }) => {
      const tool = CliTool.safeParse(id);
      if (!tool.success || !version) return [];
      const latest = id === "codex" ? "0.177.4" : id === "cursor" ? null : version;
      const current = upgraded.get(id) ?? version;
      const updateAvailable = latest !== null && latest !== current;
      return [
        {
          id: tool.data,
          label,
          current,
          latest,
          updateAvailable,
          error: null,
          executablePath: `/usr/local/bin/${id}`,
          command: updateAvailable
            ? `npm install -g @openai/codex@${latest}`
            : !latest
              ? "agent update"
              : null,
        },
      ];
    }),
  });
  // Claude Code support "installs" over ~2.5s so the setup screen shows its progress.
  let sdkInstallStarted: number | null = null;
  const sdkStatus = (): ClaudeSdkStatus => {
    const elapsed = sdkInstallStarted === null ? -1 : Date.now() - sdkInstallStarted;
    const state = elapsed < 0 ? "missing" : elapsed < 2500 ? "installing" : "ready";
    return {
      state,
      version: "0.3.318",
      source: "deps",
      location: "~/.codeden/deps",
      progress:
        state !== "installing"
          ? null
          : elapsed < 1200
            ? "Downloading @anthropic-ai/claude-agent-sdk@0.3.318 from npm"
            : "Checking the install",
      error: null,
    };
  };

  const mentionHits = (query: string) => {
    const q = query.toLowerCase();
    return allPaths()
      .filter((p) => p.path.toLowerCase().includes(q))
      .sort((a, b) => a.path.length - b.path.length)
      .slice(0, 8);
  };

  const setupStatus = (): SetupStatus => {
    const checks = setupChecks.map((check) => {
      if (check.id !== "codex") return check;
      const version = upgraded.get(check.id) ?? check.version;
      return codexFixed
        ? {
            ...check,
            version,
            state: "ok" as const,
            loggedIn: true,
            message: `v${version} · signed in with ChatGPT`,
            fix: null,
          }
        : { ...check, version, message: `Installed (${version}) but not signed in` };
    });
    const ready = checks.some(
      (c) => world.snapshot.runner.providers.some((p) => p.id === c.id) && c.state === "ok",
    );
    return {
      checkedAt: new Date().toISOString(),
      setupCompleted: false,
      ready,
      checks,
      warnings: [],
    };
  };

  return {
    getSetupStatus: (opts) => delay(setupStatus(), opts?.refresh ? 900 : 400),
    getCliUpdates: () => delay(cliUpdates()),
    installCliUpdate: ({ id, latest }) => {
      if (latest) upgraded.set(id, latest);
      return delay(cliUpdates(), 900);
    },
    getSystemUsage: () => delay(mockSystemUsage(), 120),
    getUpdates: () =>
      delay({
        current: CODEDEN_VERSION,
        latest: mockUpdate ? `${major}.${minor}.${patch + 1}` : CODEDEN_VERSION,
        updateAvailable: mockUpdate,
        enabled: true,
        mode: "notify" as const,
        checkedAt: new Date().toISOString(),
        error: null,
        command: "npm i -g codeden@latest",
        source: mockUpdate ? ("packaged" as const) : ("source" as const),
        state: "idle" as const,
        target: null,
        progress: null,
        installError: null,
        canRestart: false,
        restartCommand: "pnpm dev",
        installed: [],
        rollbackTo: null,
        canRollback: false,
        warning: null,
      }),
    // The fixtures are the provider lists; a refresh finds them unchanged.
    refreshModels: (providerId) =>
      world.snapshot.runner.providers.some((p) => p.id === providerId)
        ? delay({ providers: world.snapshot.runner.providers }, 700)
        : Promise.reject(new Error(`No provider "${providerId}" is loaded`)),
    // A project's list is the provider's own: the fixtures hold no project config.
    projectModels: (providerId, projectId) => {
      const provider = world.snapshot.runner.providers.find((p) => p.id === providerId);
      return provider
        ? delay({ providerId, projectId, models: provider.models, warnings: [] }, 300)
        : Promise.reject(new Error(`No provider "${providerId}" is loaded`));
    },
    // Three reviewer threads the vendor's app still lists, until they are hidden.
    getProviderHistory: (providerId) =>
      delay(
        {
          providerId,
          recorded: 5,
          entries: hiddenHistory.has(providerId)
            ? []
            : [1, 2, 3].map((n) => ({
                resumeToken: `mock-thread-${n}`,
                preview: `You are the independent reviewer of pull request #${40 + n}.`,
                updatedAt: new Date(Date.now() - n * 3_600_000).toISOString(),
                sessionId: `mock-review-${n}`,
                sessionTitle: `Review PR #${40 + n}`,
              })),
        },
        500,
      ),
    hideProviderHistory: (providerId) => {
      const hidden = hiddenHistory.has(providerId)
        ? []
        : ["mock-thread-1", "mock-thread-2", "mock-thread-3"];
      hiddenHistory.add(providerId);
      return delay({ providerId, hidden, missing: [], failed: [] }, 700);
    },
    updates: mockUpdatesApi(),
    network: mockNetworkApi(),
    auth: mockAuthApi(),
    loginCommand: (tool) => {
      if (tool === "codex") codexFixed = true;
      const command = {
        claude: "claude auth login",
        codex: "codex login",
        opencode: "opencode auth login",
        cursor: "agent login",
        antigravity: "agy login",
        gh: "gh auth login",
      }[tool];
      const [bin = tool, ...args] = command.split(" ");
      return delay({ tool, command: bin, args });
    },
    getClaudeSdkStatus: () => delay(sdkStatus(), 120),
    installClaudeSdk: () => {
      sdkInstallStarted ??= Date.now();
      return delay(sdkStatus(), 120);
    },
    completeSetup: () => delay(undefined),
    listDirectory: (path, opts) => {
      const result = listDir(path, opts?.showHidden);
      for (const name of createdFolders.get(result.path ?? "") ?? []) {
        if (!opts?.showHidden && name.startsWith(".")) continue;
        result.entries.push({
          name,
          path: `${result.path?.replace(/\\$/, "")}\\${name}`,
          hidden: name.startsWith("."),
          isGitRepo: false,
        });
      }
      return delay(result, 90);
    },
    async createDirectory({ parent, name }) {
      const names = createdFolders.get(parent) ?? [];
      if (
        names.some((n) => n.toLowerCase() === name.toLowerCase()) ||
        listDir(parent, true).entries.some((e) => e.name.toLowerCase() === name.toLowerCase())
      ) {
        throw new Error("That name is already in use");
      }
      createdFolders.set(parent, [...names, name]);
      return delay({ path: `${parent.replace(/\\$/, "")}\\${name}` });
    },

    getDiff: (sessionId, scope) => {
      const files = sessionDiffs[sessionId] ?? [];
      const turns = Object.values(world.transcript(sessionId).turns)
        .filter((t) => t.threadId === world.transcript(sessionId).rootThreadId)
        .map((t, i) => ({ id: t.id, index: i + 1, label: `Turn ${i + 1}`, at: t.startedAt }));
      const scoped =
        scope.kind === "turn" && scope.turnId !== turns[0]?.id ? files.slice(0, 1) : files;
      const result: DiffResult = {
        scope,
        files: scope.kind === "uncommitted" ? [] : scoped,
        turns,
        // A comparison starts from the other session's latest checkpoint, a few minutes old.
        ...(scope.kind === "compare"
          ? {
              against: {
                sessionId: scope.sessionId,
                index: 1,
                at: new Date(Date.now() - 4 * 60_000).toISOString(),
              },
            }
          : {}),
      };
      return delay(result, 150);
    },
    restoreFiles: (_sessionId, req) =>
      delay({ index: req.index ?? 0, restored: req.paths ?? [], deleted: [] }, 300),
    gitStatus: () =>
      delay({
        branch: "codeden/fix-checkout-flake",
        baseBranch: "main",
        ahead: 2,
        behind: 0,
        files: [
          { path: "src/checkout/useCart.ts", status: "M" },
          { path: "tests/e2e/checkout.spec.ts", status: "M" },
        ],
      }),
    gitCommit: () => delay({ commit: "4f2a91c" }, 400),
    gitPush: () => delay({ remote: "origin", branch: "codeden/fix-checkout-flake" }, 600),
    speechSummary: (text) =>
      delay({
        text: speechExcerpt(text, READ_ALOUD_SUMMARY_MAX_CHARS, 2),
        source: "plain" as const,
      }),
    listFiles: () =>
      delay({
        root: "~/.codeden/wt/storefront/fix-checkout-flake",
        entries: allPaths(fileTree),
        truncated: false,
      }),
    readFile: (_sessionId, path) => {
      const content =
        world.files.get(path) ??
        fileContents[path] ??
        `// ${path}\n// (mock) File contents are loaded from the session worktree.\n\nexport {};\n`;
      return delay({ path, content, sizeBytes: content.length, binary: false, truncated: false });
    },
    searchMentions: (_sessionId, query) => delay(mentionHits(query), 40),
    listSlashCommands: () => delay(slashCommands, 20),
    searchProjectMentions: (_projectId, query) => delay(mentionHits(query), 40),
    listProjectSlashCommands: () => delay(slashCommands, 20),
    listProjectChecks: () =>
      delay(
        {
          checks: [{ command: "pnpm typecheck" }, { command: "pnpm test", timeoutSec: 900 }],
          problems: [],
        },
        20,
      ),
    openTerminal: (opts) => mockTerminal(opts),
    artifactUrl: (id) => artifacts[id]?.() ?? generatedIllustration(id.length),
    // No server to fetch through in mock mode (dev only): the image loads directly.
    remoteImageUrl: (url) => delay(url),
  };
}

/** A busy-looking machine whose load drifts a little between samples. */
function mockSystemUsage(): SystemUsage {
  const t = Date.now() / 7000;
  const gib = 1024 ** 3;
  return {
    sampledAt: new Date().toISOString(),
    cpu: { percent: Math.round(38 + 22 * Math.sin(t)), cores: 16 },
    memory: { usedBytes: Math.round((19.4 + 1.2 * Math.sin(t / 3)) * gib), totalBytes: 32 * gib },
    gpus: [
      {
        name: "NVIDIA GeForce RTX 4070",
        percent: Math.round(12 + 9 * Math.cos(t * 1.7)),
        memoryUsedBytes: Math.round(3.1 * gib),
        memoryTotalBytes: 12 * gib,
      },
    ],
  };
}
