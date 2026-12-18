import type { ProviderIssue, ProviderStatus } from "@codeden/contracts";
import { agentEnv } from "../util/agent-env";
import { brokenInstallMessage, type DetectExeOptions, lookupForDetect } from "../util/detect-exe";
import { type ResolvedCommand, type RunResult, runCommand } from "../util/exec";
import { compareVersions } from "../util/version";
import type { AntigravityProbe } from "./probe";

/**
 * 1.5.26 stopped saving client MCP headers in conversations. 1.5.30 also honours the
 * user's saved deny/ask rules over ACP. Both matter when we inject CodeDen's tools.
 */
export const ANTIGRAVITY_MIN_VERSION = "1.5.30";
export const ANTIGRAVITY_UPGRADE_COMMAND = "agy update";
export const ANTIGRAVITY_LOGIN_COMMAND = "agy login";

export function antigravityInstallCommand(platform: NodeJS.Platform): string {
  return platform === "win32"
    ? 'powershell -NoProfile -Command "irm https://antigravity.google/cli/install.ps1 | iex"'
    : "curl -fsSL https://antigravity.google/cli/install.sh | bash";
}

/** Only use the status result and known method names. Never forward CLI output or credentials. */
export function antigravityLogin(run: Pick<RunResult, "code" | "stdout" | "stderr" | "timedOut">) {
  const loggedIn = run.timedOut ? null : run.code === 0 ? true : run.code === 1 ? false : null;
  const method = loggedIn
    ? /\b(oauth-personal|gemini-api-key|agent-platform)\b/i.exec(run.stdout)?.[1]
    : null;
  return { loggedIn, authMethod: method?.toLowerCase() ?? null };
}

/** Whether an Antigravity CLI version is one CodeDen supports (preview and nightly builds count by their number). */
export function isSupportedAntigravityVersion(version: string | null | undefined): boolean {
  return !!version && compareVersions(version, ANTIGRAVITY_MIN_VERSION) >= 0;
}

export function antigravityTooOldMessage(version: string | null | undefined): string {
  return `Antigravity CLI ${version || "(unknown version)"} is too old (needs ${ANTIGRAVITY_MIN_VERSION}+)`;
}

export interface AntigravityDetectOptions extends DetectExeOptions {
  /** Probe ACP without opening an account session. */
  probe?: (exe: ResolvedCommand, version: string | null) => Promise<AntigravityProbe>;
}

/** Find agy, verify ACP, then check the login cached by the CLI. */
export async function detectAntigravity(
  opts: AntigravityDetectOptions = {},
): Promise<ProviderStatus> {
  const status: ProviderStatus = {
    providerId: "antigravity",
    installed: false,
    version: null,
    executablePath: null,
    loggedIn: null,
    authMethod: null,
    account: null,
    loginExpiresAt: null,
    supported: false,
    issues: [],
    checkedAt: new Date().toISOString(),
  };
  const issues: ProviderIssue[] = [];
  const install = {
    kind: "install" as const,
    command: antigravityInstallCommand(opts.locate?.platform ?? process.platform),
  };
  const upgrade = { kind: "upgrade" as const, command: ANTIGRAVITY_UPGRADE_COMMAND };
  const lookup = await lookupForDetect("agy", {
    ...opts,
    timeoutMs: opts.timeoutMs ?? 15_000,
    minVersion: ANTIGRAVITY_MIN_VERSION,
  });
  const broken = lookup.broken.length > 0 ? { broken: lookup.broken } : {};
  const exe = lookup.command;
  if (!exe) {
    issues.push(
      lookup.broken.length > 0
        ? {
            code: "broken_install",
            message: brokenInstallMessage("Antigravity CLI", lookup.broken),
            fix: install,
          }
        : {
            code: "not_installed",
            message: "Antigravity CLI is not installed (no `agy` on PATH).",
            fix: install,
          },
    );
    return { ...status, ...broken, issues };
  }
  const found = {
    ...status,
    ...broken,
    installed: true,
    version: lookup.version,
    executablePath: exe.kind === "node-script" ? exe.script : exe.path,
  };
  if (!isSupportedAntigravityVersion(lookup.version)) {
    // Sessions refuse to open on it (`AntigravityAdapter.openSession`): `minVersion` makes it unavailable.
    issues.push({
      code: "version_unsupported",
      message: `${antigravityTooOldMessage(lookup.version)}. Update it.`,
      fix: upgrade,
      minVersion: ANTIGRAVITY_MIN_VERSION,
    });
    return { ...found, issues };
  }
  const auth = antigravityLogin(
    await runCommand(exe, ["login", "--status"], {
      env: agentEnv(),
      timeoutMs: opts.timeoutMs ?? 10_000,
    }),
  );
  let supported = true;
  const probe = await opts.probe?.(exe, lookup.version);
  if (probe && !probe.acp) {
    supported = false;
    issues.push({
      code: "version_unsupported",
      message: `Antigravity CLI ${lookup.version} did not start its ACP server (\`agy acp\`). Update it.`,
      fix: upgrade,
    });
  }
  if (auth.loggedIn === false) {
    issues.push({
      code: "not_logged_in",
      message: "Antigravity CLI is not signed in. Run `agy login`.",
      fix: { kind: "login", command: ANTIGRAVITY_LOGIN_COMMAND },
    });
  } else if (auth.loggedIn === null) {
    issues.push({
      code: "detect_failed",
      message: "Could not confirm the Antigravity CLI login.",
      fix: { kind: "login", command: ANTIGRAVITY_LOGIN_COMMAND },
    });
  }
  return {
    ...found,
    supported,
    loggedIn: auth.loggedIn,
    authMethod: auth.authMethod,
    issues,
  };
}
