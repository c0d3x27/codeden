import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  CliTool,
  type CliUpdate,
  type CliUpdateRequest,
  type CliUpdateStatus,
  isNewerVersion,
  type SetupCheck,
} from "@codeden/contracts";
import { z } from "zod";
import { conflict, forbidden, ServiceError } from "../errors";
import type { Exec } from "../exec";
import type { SetupService } from "../setup/setup-service";
import { CLI_PACKAGES, type CliCommand, cliCommand } from "./cli-commands";
import { DEFAULT_REGISTRY } from "./registry";

const RELEASE = z.string().regex(/^\d+\.\d+\.\d+$/);
const SIX_HOURS = 6 * 3600_000;

interface Dependencies {
  setup: Pick<SetupService, "status" | "checkTool">;
  enabled: () => boolean;
  exec: Exec;
  home: string;
  fetch?: typeof fetch;
}

interface Release {
  latest: string | null;
  error: string | null;
}

interface Plan {
  tool: CliUpdate;
  command: CliCommand | null;
}

function claudeChannel(home: string): "stable" | "latest" {
  try {
    const dir = process.env.CLAUDE_CONFIG_DIR || join(home, ".claude");
    const settings = JSON.parse(readFileSync(join(dir, "settings.json"), "utf8"));
    if (settings.autoUpdatesChannel === "stable") return "stable";
  } catch {
    // The user need not have a settings file.
  }
  return "latest";
}

/** Read only public package tags. No executable paths, local versions or credentials go out. */
async function release(pkg: string, channel: string, fetcher: typeof fetch): Promise<Release> {
  try {
    const url = `${DEFAULT_REGISTRY}/-/package/${pkg.replace("/", "%2f")}/dist-tags`;
    const response = await fetcher(url, { signal: AbortSignal.timeout(5000), redirect: "error" });
    if (response.ok) {
      const body: unknown = await response.json();
      const parsed = z.object({ [channel]: RELEASE }).safeParse(body);
      const latest = parsed.success && parsed.data[channel];
      if (latest) return { latest, error: null };
    }
  } catch {
    // One offline or malformed feed shouldn't hide the other results.
  }
  return { latest: null, error: "Couldn't check npm for a release. Try again later." };
}

/**
 * Shared by all windows. Automatic reads use the existing setup cache and coalesce public
 * version checks for six hours. Only an explicit request can start an installation.
 */
export class CliUpdateService {
  private readonly cache = new Map<string, { at: number; result: Promise<Release> }>();
  private installing = false;

  constructor(private readonly deps: Dependencies) {}

  async status(refresh = false): Promise<CliUpdateStatus> {
    if (!this.deps.enabled()) return { enabled: false, checkedAt: null, tools: [] };
    const { checks } = await this.deps.setup.status({ refresh });
    const plans = await Promise.all(checks.map((check) => this.plan(check, refresh)));
    const tools = plans.flatMap((plan) => (plan ? [plan.tool] : []));
    const times = Array.from(this.cache.values(), (entry) => entry.at);
    return {
      enabled: true,
      checkedAt: times.length ? new Date(Math.max(...times)).toISOString() : null,
      tools,
    };
  }

  private async plan(check: SetupCheck, refresh: boolean): Promise<Plan | null> {
    const { id, label, version: current, executablePath } = check;
    if (!check.installed || !executablePath || !current) return null;
    const parsed = CliTool.safeParse(id);
    if (!parsed.success) return null;
    const toolId = parsed.data;
    let latest: string | null = null;
    let error: string | null = null;
    if (toolId !== "cursor" && toolId !== "antigravity") {
      const channel = id === "claude" ? claudeChannel(this.deps.home) : "latest";
      const key = `${toolId}/${channel}`;
      let entry = this.cache.get(key);
      if (refresh || !entry || Date.now() - entry.at >= SIX_HOURS) {
        entry = {
          at: Date.now(),
          result: release(CLI_PACKAGES[toolId], channel, this.deps.fetch ?? fetch),
        };
        this.cache.set(key, entry);
      }
      ({ latest, error } = await entry.result);
    }
    const updateAvailable = latest !== null && isNewerVersion(latest, current);
    let command: CliCommand | null = null;
    if (toolId === "opencode" && isNewerVersion("2.0.0", current)) {
      // OpenCode 1 has a different package and its updater cannot install OpenCode 2.
      error = "Install OpenCode 2 from First-run setup, then check again.";
    } else if (updateAvailable || toolId === "cursor" || toolId === "antigravity") {
      command = await cliCommand(toolId, executablePath, latest, this.deps.exec, this.deps.home);
      if (!command) error = "Update this copy with its original installer, then check again.";
    }
    return {
      command,
      tool: {
        id: toolId,
        label,
        current,
        executablePath,
        latest,
        updateAvailable,
        command: command?.display ?? null,
        error,
      },
    };
  }

  /** Never run a client command, update a different copy, or install an older release. */
  async install(request: CliUpdateRequest): Promise<CliUpdateStatus> {
    if (this.installing) throw conflict("Another CLI update is in progress.");
    if (!this.deps.enabled()) throw forbidden("Update checks are turned off.");
    this.installing = true;
    try {
      const check = await this.deps.setup.checkTool(request.id);
      const plan = await this.plan(check, true);
      if (plan?.tool.error) throw conflict(plan.tool.error);
      if (
        !plan?.command ||
        !this.deps.enabled() ||
        plan.tool.id !== request.id ||
        plan.tool.executablePath !== request.executablePath ||
        plan.tool.current !== request.current ||
        plan.tool.latest !== request.latest
      ) {
        throw conflict("The installation or release changed. Check for updates again.");
      }
      const { file, args } = plan.command;
      const result = await this.deps.exec(file, args, {
        cwd: this.deps.home,
        timeoutMs: 180_000,
        env: {
          npm_config_update_notifier: "false",
          npm_config_audit: "false",
          npm_config_fund: "false",
        },
      });
      // A failed installer can also change files. Re-detection refreshes the runner's models.
      await this.deps.setup.status({ refresh: true });
      const status = await this.status();
      const after = status.tools.find((tool) => tool.id === request.id);
      const label = plan.tool.label;
      if (result.code !== 0 || result.timedOut) {
        const reason = result.timedOut
          ? "timed out"
          : result.notFound
            ? "couldn't start"
            : "failed";
        // npm and CLI diagnostics can contain credentials. Never forward raw output.
        throw new ServiceError(
          502,
          "cli_update_failed",
          `${label} update ${reason}. Close active sessions using it and retry, or run the command in a terminal to see details.`,
        );
      }
      if (
        !after ||
        after.executablePath !== plan.tool.executablePath ||
        (plan.tool.latest && isNewerVersion(plan.tool.latest, after.current))
      ) {
        throw conflict(
          `Couldn't verify ${label} ${plan.tool.latest ?? ""}. Check the installation path and release channel.`,
        );
      }
      return status;
    } finally {
      this.installing = false;
    }
  }
}
