import { isActiveSession, type Session } from "@codeden/contracts";
import type { SandboxService } from "../../execution/sandboxes";
import type { RunnerRouter } from "../runner-port";
import type { SessionRepo } from "../sessions/repo";

export type RunnerAudit = (
  builder: Session,
  command: string,
  head: string,
) => Promise<{ ok: boolean; detail: string } | null>;

/** Remote checks run under the session's normal process supervisor. Quote each argument
 * like the local exec path, and refuse stale results even if HEAD moved during the scan. */
export function auditCommand(command: string, head: string): string {
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(head) || !command.trim())
    throw new Error("A specific revision and audit command are required");
  const argv = command
    .trim()
    .split(/\s+/)
    .map((arg) => `'${arg.replaceAll("'", "'\\''")}'`)
    .join(" ");
  const check = `actual=$(git rev-parse --verify HEAD) && [ "$actual" = "${head}" ] && changes=$(git status --porcelain --untracked-files=normal) && [ -z "$changes" ] || exit 86`;
  return [check, `${argv} || exit 1`, check].join("\n");
}

export function runnerAudit(
  repo: SessionRepo,
  runners: RunnerRouter,
  sandboxes: Pick<SandboxService, "power" | "assertPlacement" | "recordFor">,
): RunnerAudit {
  return async (builder, command, head) => {
    const id = builder.id;
    if (!head || repo.moving(id)) return null;
    return repo.exclusive([id], async () => {
      const session = repo.get(id);
      if (
        isActiveSession(session) ||
        session.worktreeRemovedAt ||
        session.workspace?.releasing ||
        !session.runnerId ||
        session.runnerId !== builder.runnerId
      )
        return null;
      const record = sandboxes.recordFor(session);
      if (!record || record.sessionId !== id || record.backend !== session.workspace?.backend)
        return null;
      sandboxes.assertPlacement(session);
      if (session.workspace.paused || !runners.forRunnerId(session.runnerId).isConnected()) {
        await sandboxes.power(session, true);
        repo.workspaceUpdate([id], (s) => ({ ...s, workspace: { ...s.workspace, paused: false } }));
      }
      const runner = runners.forRunnerId(session.runnerId);
      if (
        !runner.isConnected() ||
        runner.runnerId() !== session.runnerId ||
        runner.remote?.().backend !== record.backend
      )
        return null;
      const timeoutMs = 300000;
      const result = await runner.request(
        {
          name: "check.run",
          sessionId: id,
          cwd: session.cwd,
          command: auditCommand(command, head),
          timeoutMs,
        },
        timeoutMs + 15000,
      );
      if (result.cancelled || repo.get(id).runnerId !== session.runnerId) return null;
      if (result.exitCode === 86)
        return {
          ok: false,
          detail: "The remote checkout must be clean at the PR head before and after the audit.",
        };
      return result.exitCode === 0 && !result.timedOut
        ? { ok: true, detail: "Remote audit passed" }
        : {
            ok: false,
            detail: result.timedOut
              ? "Remote audit timed out"
              : "Remote audit failed. Check the builder environment.",
          };
    });
  };
}
