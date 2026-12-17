import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { startAgent } from "../acp/process";
import type { AcpInitializeResult } from "../acp/protocol";
import { AcpRpcError, METHOD_NOT_FOUND } from "../acp/rpc";
import type { ResolvedCommand } from "../util/exec";

/** The arguments that start Antigravity CLI's ACP server. */
export const ANTIGRAVITY_ACP_ARGS = ["acp", "--process-per-session"] as const;

/** What a short-lived `agy acp` showed. */
export interface AntigravityProbe {
  /** The CLI answered `initialize` with ACP version 1. */
  acp: boolean;
  /** What it reported in `initialize` (its capabilities). */
  info?: AcpInitializeResult;
}

/** A folder of CodeDen's own to run the probe in, so it never touches a project. */
function scratchDir(): string {
  const dir = path.join(tmpdir(), "codeden-antigravity-probe");
  try {
    mkdirSync(dir, { recursive: true });
  } catch {
    // The probe still runs, in the runner's own folder.
  }
  return dir;
}

/**
 * Start `agy acp` once and check it answers `initialize` with ACP version 1. Only the
 * handshake runs. Opening a session could start user-configured hooks and MCP servers.
 * Never throws.
 */
export async function probeAntigravity(
  exe: ResolvedCommand,
  opts: { timeoutMs?: number } = {},
): Promise<AntigravityProbe> {
  try {
    const started = await startAgent(
      exe,
      {
        onNotification: () => {},
        onRequest: async () => {
          throw new AcpRpcError(METHOD_NOT_FOUND, "not supported");
        },
        onExit: () => {},
      },
      {
        args: ANTIGRAVITY_ACP_ARGS,
        label: "Antigravity CLI",
        cwd: scratchDir(),
        timeoutMs: opts.timeoutMs ?? 20_000,
      },
    );
    await started.rpc.close();
    return { acp: true, info: started.info };
  } catch {
    // A third-party process may print sensitive data. Never surface its output in setup.
    return { acp: false };
  }
}
