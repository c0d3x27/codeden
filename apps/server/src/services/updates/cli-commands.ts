import { realpathSync } from "node:fs";
import { posix, win32 } from "node:path";
import type { CliTool } from "@codeden/contracts";
import { defaultShell, inspectFile, shellCommandLine } from "@codeden/providers";
import type { Exec } from "../exec";

/** OpenCode 2 is published separately from the original opencode-ai package. */
export const CLI_PACKAGES = {
  claude: "@anthropic-ai/claude-code",
  codex: "@openai/codex",
  opencode: "@opencode/cli",
} satisfies Record<Exclude<CliTool, "cursor" | "antigravity">, string>;

export interface CliCommand {
  file: string;
  args: string[];
  display: string;
}

/**
 * Recognise a global npm launcher by its actual destination. Pin --prefix to this installation
 * even if npm on PATH now belongs to a different Node installation. Never turn a project-local
 * binary, another package manager's shim or a standalone installation into an npm install.
 */
export function npmInstallPrefix(
  file: string,
  target: string,
  pkg: string,
  windows: boolean,
): string | null {
  const path = windows ? win32 : posix;
  const dir = path.dirname(file);
  const prefix = windows ? dir : path.dirname(dir);
  if (windows ? !/\.cmd$/i.test(file) : path.basename(dir) !== "bin") return null;
  const root = path.join(prefix, windows ? "" : "lib", "node_modules", pkg);
  const relative = path.relative(root, target);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) return null;
  return prefix;
}

function npmPrefix(file: string, pkg: string): string | null {
  const windows = process.platform === "win32";
  try {
    const entry = inspectFile(file, windows);
    if (entry.kind !== "candidate") return null;
    const target = realpathSync(entry.target ?? file);
    return npmInstallPrefix(file, target, pkg, windows);
  } catch {
    return null;
  }
}

/** Only the detected tool, a fixed subcommand or a fixed package with a numeric release. */
export async function cliCommand(
  id: CliTool,
  file: string,
  latest: string | null,
  exec: Exec,
  home: string,
): Promise<CliCommand | null> {
  const command = (program: string, ...args: string[]): CliCommand => ({
    file: program,
    args,
    display: shellCommandLine(defaultShell(), program, args),
  });
  if (/[\r\n]/.test(file) || (process.platform === "win32" && /[%!"^]/.test(file))) return null;
  if (id === "cursor" || id === "antigravity") return command(file, "update");
  if (!latest || !/^\d+\.\d+\.\d+$/.test(latest)) return null;
  const pkg = CLI_PACKAGES[id];
  const prefix = npmPrefix(file, pkg);
  if (prefix) return command("npm", "install", "--global", "--prefix", prefix, `${pkg}@${latest}`);

  // Run the provider's own updater on the copy detected at setup. It knows its release
  // channel and the package managers it supports.
  if (id === "claude") return command(file, "update");
  if (id === "opencode") return command(file, "upgrade", latest);
  if (id === "codex") {
    // On older versions an unknown subcommand can be interpreted as a prompt.
    const help = await exec(file, ["--help"], { cwd: home, timeoutMs: 5000 });
    if (help.code === 0 && /^\s*update\s+Update Codex\b/im.test(help.stdout)) {
      return command(file, "update");
    }
  }
  return null;
}
