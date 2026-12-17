import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { createConnection } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { stripVTControlCharacters } from "node:util";
import { agentEnv } from "@codeden/providers";
import { redactUrls } from "../projects/detect";

const windows = process.platform === "win32";

export function localUrl(output: string): string | null {
  const urls = output.matchAll(
    /\b(https?):\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):(\d{1,5})(?=[/\s]|$)/gi,
  );
  for (const [, protocol, host, port] of urls) {
    if (!port || !host || !protocol || Number(port) < 1 || Number(port) > 65535) continue;
    return `${protocol.toLowerCase()}://${host === "0.0.0.0" ? "127.0.0.1" : host.toLowerCase()}:${port}/`;
  }
  return null;
}

export function listening(url: string) {
  const target = new URL(url);
  return new Promise<boolean>((resolve) => {
    const socket = createConnection({
      host: target.hostname.replace(/[[\]]/g, ""),
      port: Number(target.port || (target.protocol === "https:" ? 443 : 80)),
    });
    const finish = (ready: boolean) => {
      socket.destroy();
      resolve(ready);
    };
    socket
      .setTimeout(800, () => finish(false))
      .once("connect", () => finish(true))
      .once("error", () => finish(false));
  });
}

/** User-approved noninteractive process. Own the process group, including the
 * package manager, shell and development server it starts. */
export class PreviewProcess {
  private child?: ChildProcess;
  run(cwd: string, command: string, output: (s: string) => void) {
    const child = spawn(command, {
      cwd,
      env: agentEnv({
        BROWSER: "none",
        NO_COLOR: "1",
        HOST: "127.0.0.1",
        GIT_TERMINAL_PROMPT: "0",
      }),
      shell: true,
      windowsHide: true,
      detached: !windows,
      stdio: ["ignore", "pipe", "pipe"],
    });
    this.child = child;
    const receive = (data: string) => output(redactUrls(stripVTControlCharacters(data)));
    child.stdout.setEncoding("utf8").on("data", receive);
    child.stderr.setEncoding("utf8").on("data", receive);
    return new Promise<number | null>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", (code) => {
        if (this.child === child) this.child = undefined;
        resolve(code);
      });
    });
  }
  async stop() {
    const child = this.child;
    if (!child?.pid) return;
    const pid = child.pid;
    const closed = once(child, "close").catch(() => null);
    if (windows) {
      const killer = spawn("taskkill", ["/pid", String(pid), "/t", "/f"], {
        windowsHide: true,
        stdio: "ignore",
      });
      killer.on("error", () => child.kill());
    } else {
      try {
        process.kill(-pid, "SIGTERM");
      } catch {}
    }
    await Promise.race([closed, delay(2500, undefined, { ref: false })]);
    if (!windows) {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {}
    }
    if (this.child === child && child.exitCode === null && child.signalCode === null)
      throw new Error("The previous app did not stop. Close it before restarting.");
  }
}
