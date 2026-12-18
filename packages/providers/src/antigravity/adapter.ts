import type {
  ModelInfo,
  ProviderCapabilities,
  ProviderStatus,
  SessionOptions,
} from "@codeden/contracts";
import { modeIds, modelsOf } from "../acp/config";
import { classifyAcpError } from "../acp/errors";
import type { AcpAgentSpec } from "../acp/extensions";
import type { AcpInitializeResult, AcpSessionSetup } from "../acp/protocol";
import { AcpSession } from "../acp/session";
import { type ProviderAdapter, type ProviderSession, ProviderSessionError } from "../adapter";
import { ModelCatalog } from "../models";
import type { ResolvedCommand } from "../util/exec";
import { findExecutable, type LocateOptions } from "../util/locate";
import {
  ANTIGRAVITY_MIN_VERSION,
  ANTIGRAVITY_UPGRADE_COMMAND,
  antigravityTooOldMessage,
  detectAntigravity,
  isSupportedAntigravityVersion,
} from "./detect";
import { antigravityModelInfos } from "./models";
import { checkAntigravityPermissions } from "./permissions";
import { ANTIGRAVITY_ACP_ARGS, type AntigravityProbe, probeAntigravity } from "./probe";

export const ANTIGRAVITY_PROVIDER_ID = "antigravity";

/** Keep the user's cached login. Never initiate interactive authentication from ACP. */
export const ANTIGRAVITY_AGENT: AcpAgentSpec = {
  label: "Antigravity CLI",
  args: ANTIGRAVITY_ACP_ARGS,
  modes: { agent: "default", plan: "plan" },
  effortOption: "thought_level",
  requireMode: true,
};

/** Only capabilities wired through the client. The handshake and session refine these. */
const BASE_CAPABILITIES: ProviderCapabilities = {
  resume: true,
  steer: false,
  interrupt: true,
  approvals: true,
  userQuestions: false,
  subagents: false,
  rollback: false,
  fork: false,
  images: true,
  planMode: true,
  reasoningEffort: true,
  mcp: true,
  skills: true,
  liveAutonomy: true,
  readOnly: true,
};

export interface AntigravityAdapterOptions {
  executable?: ResolvedCommand;
  /** Where to look for the CLI (tests); default PATH, then the native installer's folder. */
  locate?: LocateOptions;
  /** Max time for a probe (detection). */
  probeTimeoutMs?: number;
  startTimeoutMs?: number;
  interruptTimeoutMs?: number;
}

/** Antigravity CLI through its ACP server (`agy acp`), one process per session (§7.2). */
export class AntigravityAdapter implements ProviderAdapter {
  readonly id = ANTIGRAVITY_PROVIDER_ID;
  readonly displayName = "Antigravity CLI";
  private readonly catalog = new ModelCatalog(antigravityModelInfos({}));
  private info: AcpInitializeResult | undefined;
  /** Whether the last session listed a `plan` mode; unknown until one has. */
  private planListed: boolean | undefined;
  private found: { command: ResolvedCommand; version: string | null } | undefined;

  constructor(private readonly options: AntigravityAdapterOptions = {}) {}

  /** The CLI to run: a given copy, the one detection found, else one looked up now. */
  private async executable(): Promise<{ command: ResolvedCommand; version: string | null }> {
    if (this.options.executable) return { command: this.options.executable, version: null };
    if (this.found) return this.found;
    const lookup = await findExecutable("agy", {
      ...(this.options.probeTimeoutMs ? { timeoutMs: this.options.probeTimeoutMs } : {}),
      minVersion: ANTIGRAVITY_MIN_VERSION,
      ...this.options.locate,
    });
    if (!lookup.command) throw new Error("Antigravity CLI is not installed (no `agy` on PATH)");
    this.found = { command: lookup.command, version: lookup.version };
    return this.found;
  }

  async detect(): Promise<ProviderStatus> {
    // A reinstall or an uninstall since the last detection: look again.
    this.found = undefined;
    const status = await detectAntigravity({
      ...(this.options.executable ? { executable: this.options.executable } : {}),
      ...(this.options.locate ? { locate: this.options.locate } : {}),
      ...(this.options.probeTimeoutMs ? { timeoutMs: this.options.probeTimeoutMs } : {}),
      probe: (exe, version) => this.probe(exe, version),
    });
    return status;
  }

  /** What the CLI reported in `initialize` refines resume, images and MCP; sessions, plan mode. */
  capabilities(): ProviderCapabilities {
    const caps = this.info?.agentCapabilities;
    return {
      ...BASE_CAPABILITIES,
      ...(caps
        ? {
            resume: caps.loadSession === true,
            images: caps.promptCapabilities?.image === true,
            mcp: caps.mcpCapabilities?.http === true,
          }
        : {}),
      ...(this.planListed === false ? { planMode: false } : {}),
    };
  }

  models(): ModelInfo[] {
    return this.catalog.list();
  }

  /** The session supplies account-specific models and thinking levels. */
  onModelsChanged(listener: () => void): () => void {
    return this.catalog.subscribe(listener);
  }

  async openSession(opts: SessionOptions): Promise<ProviderSession> {
    const { command, version } = await this.executable();
    if (version && !isSupportedAntigravityVersion(version)) {
      throw new ProviderSessionError(
        "version_unsupported",
        `${antigravityTooOldMessage(version)}. Update it with \`${ANTIGRAVITY_UPGRADE_COMMAND}\`.`,
        "setup",
      );
    }
    checkAntigravityPermissions(opts.env);
    const session = new AcpSession(opts, {
      executable: command,
      spec: ANTIGRAVITY_AGENT,
      onSetup: (setup, info) => this.onSetup(setup, info),
      ...(this.options.startTimeoutMs ? { startTimeoutMs: this.options.startTimeoutMs } : {}),
      ...(this.options.interruptTimeoutMs
        ? { interruptTimeoutMs: this.options.interruptTimeoutMs }
        : {}),
    });
    try {
      await session.start();
    } catch (error) {
      await session.close();
      throw signInError(error);
    }
    return session;
  }

  /** A session reported its models and modes: they are the account's current ones. */
  private onSetup(setup: AcpSessionSetup, info: AcpInitializeResult): void {
    this.info = info;
    const modes = modeIds(setup);
    if (modes.length) this.planListed = modes.includes(ANTIGRAVITY_AGENT.modes.plan ?? "plan");
    const reported = modelsOf(setup);
    if (reported?.models.length)
      this.catalog.set(antigravityModelInfos(setup, this.catalog.list()));
  }

  /** Detection found a supported copy: sessions run it, after the handshake shows its flags. */
  private async probe(exe: ResolvedCommand, version: string | null): Promise<AntigravityProbe> {
    this.found = { command: exe, version };
    const result = await probeAntigravity(exe, {
      ...(this.options.probeTimeoutMs ? { timeoutMs: this.options.probeTimeoutMs } : {}),
    });
    if (result.info) this.info = result.info;
    return result;
  }
}

/** A session that couldn't start because Antigravity CLI isn't signed in says how to sign in. */
function signInError(error: unknown): unknown {
  if (classifyAcpError(error) !== "auth") return error;
  return new ProviderSessionError(
    "not_logged_in",
    "Antigravity CLI is not signed in. Run `agy login`.",
    "auth",
  );
}
