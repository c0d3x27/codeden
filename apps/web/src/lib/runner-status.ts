import type { RunnerConnectionStatus } from "@codeden/contracts";

export type RunnerStatusTone = "waiting" | "failed";

/**
 * The sidebar's one-line connection status and its tooltip. While the server waits for a
 * runner it is starting, the line says so; a runner that crashed during start-up shows why in
 * the tooltip (the server puts the end of `logs/runner.log` in `lastError`).
 */
export function runnerStatusText(
  socket: string,
  runner: RunnerConnectionStatus | null,
): { tone: RunnerStatusTone; label: string; detail: string } | null {
  if (socket !== "open") return { tone: "failed", label: "Connecting…", detail: "Connecting…" };
  if (!runner) return { tone: "waiting", label: "Runner unknown", detail: "Runner unknown" };
  const note = runner.lastError ? `\n${runner.lastError}` : "";
  switch (runner.state) {
    case "connected":
      return null;
    case "starting":
      return {
        tone: "waiting",
        label: "Starting the runner…",
        detail: `Starting the runner…${note}`,
      };
    default:
      return {
        tone: runner.lastError ? "failed" : "waiting",
        label: `Runner ${runner.state}`,
        detail: `Runner ${runner.state}${note}`,
      };
  }
}
