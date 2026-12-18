import { type Session, sandboxRefFor } from "@codeden/contracts";
import { findRunnerByRunnerId } from "../events/runner-projection";
import type { SessionRepo } from "../services/sessions/repo";
import { BackendError, type SavedBox } from "./backend";
import type { BoxAccounts } from "./box-accounts";
import type { RunnerLimits } from "./limits";
import type { SandboxServiceDeps } from "./sandboxes";

/** One server owns the exclusive transition. A crash may leave a recorded intent,
 * never an instruction to retry deletion without checking the source again. */
export class BoxTransfer {
  constructor(
    private deps: SandboxServiceDeps,
    private limits: RunnerLimits,
    private accounts?: BoxAccounts,
  ) {}
  private source(s: Session) {
    const box = this.deps.box;
    const record = s.runnerId && findRunnerByRunnerId(this.deps.db, s.runnerId);
    if (
      !box?.recovery ||
      !record ||
      record.home ||
      !record.sandboxRef ||
      record.backend !== "upstash-box" ||
      record.sessionId !== s.id ||
      record.projectId !== s.projectId ||
      s.workspace?.backend !== record.backend
    )
      throw new BackendError("No owned Box available for this workspace.");
    return {
      box,
      recovery: box.recovery,
      record,
      ref: sandboxRefFor(record.sandboxRef, record.backend),
    };
  }
  private async finish(repo: SessionRepo, s: Session, saved: SavedBox) {
    const { box, record } = this.source(s);
    if (record.state !== "deleted") await this.deps.hub.remove(record.id, { deleted: true });
    this.limits.record(record.id, box.id, false);
    repo.workspaceUpdate([s.id], (current) => ({
      ...current,
      runnerId: null,
      resumeToken: null,
      worktreeRemovedAt: new Date().toISOString(),
      workspace: {
        ...current.workspace,
        ...saved,
        paused: false,
        releasing: false,
        returning: false,
      },
    }));
  }
  private async park(repo: SessionRepo, s: Session, saved: SavedBox, held = false) {
    const { box, record, ref } = this.source(s);
    const store = this.deps.store;
    if (!record.pool || !store) throw new BackendError("Missing runner pool");
    await this.deps.hub.remove(record.id);
    if (!held) await box.stop(ref);
    this.limits.record(record.id, box.id, false);
    const now = new Date().toISOString();
    const current = repo.get(s.id);
    // Free the slot in the same transaction that detaches the old task.
    store.append([
      {
        type: "runner.registered",
        sessionId: null,
        payload: {
          runner: {
            ...record,
            sessionId: null,
            state: "paused",
            pool: { ...record.pool, since: now, phase: held ? "held" : "ready" },
          },
        },
      },
      {
        type: "session.updated",
        sessionId: s.id,
        payload: {
          session: {
            ...current,
            runnerId: null,
            resumeToken: null,
            worktreeRemovedAt: now,
            workspace: {
              ...current.workspace,
              ...saved,
              paused: false,
              releasing: false,
              returning: false,
            },
          },
        },
      },
    ]);
  }
  async reconcile(repo: SessionRepo, s: Session) {
    const { backup, recovery: point, releasing } = s.workspace ?? {};
    if (!backup || !point || !releasing || repo.moving(s.id)) return;
    await repo.exclusive([s.id], async () => {
      const { box, record, recovery, ref } = this.source(s);
      const saved = { backup, recovery: point };
      const state = record.state === "deleted" ? null : await box.state(ref);
      if (state === null) {
        await recovery.verify(s, saved);
        await this.finish(repo, s, saved);
      } else {
        if (s.workspace?.returning) {
          await recovery.verify(s, saved);
          // A lost stop acknowledgement can leave a paused disk. Quarantine it
          // until the owner inspects it. Never wake a Box to retry a removal.
          if (state === "exited") return this.park(repo, s, saved, true);
          if (await recovery.vacant?.(ref)) return this.park(repo, s, saved);
          await recovery.check(ref, s, saved);
        }
        repo.workspaceUpdate([s.id], (current) => ({
          ...current,
          workspace: { ...current.workspace, releasing: false, returning: false },
        }));
      }
    });
  }
  async release(
    repo: SessionRepo,
    s: Session,
    blocked: () => boolean,
    stop: () => Promise<unknown>,
    cleanOnly = false,
    returning = false,
  ) {
    const { box, record, recovery, ref } = this.source(s);
    if (
      returning &&
      (!this.deps.store || record.pool?.phase !== "leased" || !recovery.park || !recovery.vacant)
    )
      throw new BackendError("Select an assigned private Box.");
    this.accounts?.cancel(record.id);
    const port = this.deps.hub.forRunnerId(s.runnerId as string);
    const idle = async () => {
      const current = repo.get(s.id);
      if (
        blocked() ||
        current.runnerId !== s.runnerId ||
        current.branch !== s.branch ||
        current.cwd !== s.cwd ||
        !port.isConnected() ||
        (await port.request({ name: "workspace.busy", sessionIds: [s.id], path: s.cwd })).busy
      )
        throw new BackendError(
          "The workspace is in use or disconnected. Close open tools before retrying.",
        );
    };
    if (
      record.state === "deleted" ||
      s.workspace?.paused ||
      s.workspace?.releasing ||
      s.worktreeRemovedAt
    )
      throw new BackendError("Resume the Box before backing it up.");
    await idle();
    if (s.status === "idle") await stop();
    await idle();
    const saved = await recovery.save(ref, s, cleanOnly || returning);
    // Write the recovery pointer before any action that can destroy the source.
    repo.workspaceUpdate([s.id], (current) => ({
      ...current,
      workspace: { ...current.workspace, ...saved, releasing: true, returning },
    }));
    await recovery.discardPrevious(s, saved).catch(() => undefined);
    this.limits.observe([record], await box.list().catch(() => []));
    await recovery.check(ref, s, saved);
    await idle();
    if (returning && recovery.park) {
      await recovery.park(ref, s, saved);
      return this.park(repo, s, saved);
    }
    await this.deps.hub.remove(record.id);
    await box.remove(ref);
    await this.finish(repo, s, saved);
  }
}
