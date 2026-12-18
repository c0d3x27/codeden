import {
  type BoxAccount,
  type BoxAccountRequest,
  type BoxAccountResult,
  CODEDEN_VERSION,
  isFactorySession,
  type RunnerRecord,
  type Session,
  sandboxRefFor,
} from "@codeden/contracts";
import { findRunnerRecord, listRunnerRecords } from "../events/runner-projection";
import { ServiceError } from "../services/errors";
import type { SessionRepo } from "../services/sessions/repo";
import type { DeviceFlow } from "./box-login";
import { type RunnerLimits, remoteEnv } from "./limits";
import type { RunnerPools } from "./runner-pools";
import type { SandboxServiceDeps } from "./sandboxes";

const denied = () =>
  new ServiceError(
    409,
    "runner_account",
    "Box unavailable or in use. Refresh Storage & runners and check its owner.",
  );
export class BoxAccounts {
  private flows = new Map<string, DeviceFlow>();
  private checked = new Map<string, { status: "connected" | "signed-out"; checkedAt: string }>();
  constructor(
    private deps: SandboxServiceDeps,
    private pools: RunnerPools,
    private limits: RunnerLimits,
  ) {}
  observe(id: string, signedIn: boolean) {
    this.checked.set(id, {
      status: signedIn ? "connected" : "signed-out",
      checkedAt: new Date().toISOString(),
    });
  }
  cancel(id: string) {
    this.flows.get(id)?.cancel();
    this.flows.delete(id);
  }
  close() {
    for (const id of this.flows.keys()) this.cancel(id);
  }
  private identity(r: RunnerRecord, s?: Session): BoxAccount["identity"] {
    if (r.pool) return r.pool.identity;
    if (!s) return "unconfigured";
    if (s.boxIdentity) return s.boxIdentity;
    const caps = this.deps.providers?.().find((p) => p.id === s.provider)?.capabilities;
    try {
      if (remoteEnv(s.provider, caps)) return "delegated";
    } catch {
      return "unconfigured";
    }
    if (s.startedBy.kind === "user" && caps?.boxLogin === "device") return "subscription";
    return "unconfigured";
  }
  list(repo: SessionRepo, live?: Map<string, string>): BoxAccount[] {
    return listRunnerRecords(this.deps.db).flatMap((r): BoxAccount[] => {
      if (r.backend !== "upstash-box" || !r.sandboxRef || r.state === "deleted") return [];
      const s = r.sessionId ? repo.find(r.sessionId)?.session : undefined;
      const check = this.checked.get(r.id);
      const actual = live?.get(r.sandboxRef);
      const connected = this.deps.hub.client(r.id)?.status.state === "connected";
      const identity = this.identity(r, s);
      return [
        {
          recordId: r.id,
          sessionId: r.sessionId,
          projectId: r.projectId,
          provider: r.pool?.provider ?? s?.provider ?? "unknown",
          purpose: r.pool?.purpose ?? "dedicated",
          identity,
          status: this.flows.has(r.id) ? "pending" : (check?.status ?? "unknown"),
          checkedAt: check?.checkedAt,
          lastSeenAt: r.lastSeenAt,
          state:
            live && !actual
              ? "missing"
              : r.pool?.phase === "held"
                ? "held"
                : r.pool?.phase === "ready"
                  ? r.imageVersion !== CODEDEN_VERSION
                    ? "outdated"
                    : !live
                      ? "offline"
                      : actual === "exited"
                        ? "ready"
                        : "held"
                  : actual === "exited" || this.limits.paused(r.id)
                    ? "paused"
                    : connected
                      ? "leased"
                      : "offline",
        },
      ];
    });
  }
  async act(repo: SessionRepo, q: BoxAccountRequest): Promise<BoxAccountResult> {
    const box = this.deps.box;
    const r = findRunnerRecord(this.deps.db, q.recordId);
    if (
      !box ||
      !r ||
      r.home ||
      r.backend !== "upstash-box" ||
      r.state === "deleted" ||
      !r.sandboxRef ||
      r.sessionId !== q.sessionId ||
      !r.imageVersion ||
      this.pools.reserved.has(r.id)
    )
      throw denied();
    const ref = sandboxRefFor(r.sandboxRef, r.backend);
    const version = r.imageVersion;
    this.pools.reserved.add(r.id);
    try {
      if (q.action === "disconnect") {
        if (!r.pool || r.sessionId || r.pool.phase === "leased" || this.deps.hub.client(r.id))
          throw denied();
        this.cancel(r.id);
        // The operator explicitly discards a vacant slot. Never delete an assigned Box.
        if ((await box.state(ref)) !== null) await box.remove(ref);
        await this.deps.hub.remove(r.id, { deleted: true });
        this.limits.record(r.id, r.backend, false);
        this.checked.delete(r.id);
        return { state: "disconnected" };
      }
      if (!r.sessionId || !r.runnerId || !box.deviceLogin || !box.beginLogin || !box.logout)
        throw denied();
      const id = r.sessionId;
      const s = repo.get(id);
      if (
        s.runnerId !== r.runnerId ||
        isFactorySession(s) ||
        s.startedBy.kind !== "user" ||
        this.identity(r, s) !== "subscription" ||
        s.provider !== (r.pool?.provider ?? s.provider) ||
        s.workspace?.releasing ||
        s.worktreeRemovedAt ||
        repo.moving(s.id)
      )
        throw denied();
      if (q.action === "cancel") {
        this.cancel(r.id);
        if (s.workspace?.waiting?.login)
          repo.workspaceUpdate([id], (a) => ({
            ...a,
            workspace: {
              ...a.workspace,
              waiting: a.workspace?.waiting
                ? { ...a.workspace.waiting, retryAt: new Date(Date.now() + 15000).toISOString() }
                : undefined,
            },
          }));
        return { state: "cancelled" };
      }
      if (!this.deps.settings?.().boxDeviceLogin && q.action === "login") throw denied();
      if (this.deps.hub.client(r.id)?.status.state !== "connected" || this.limits.paused(r.id))
        throw denied();
      if (q.action === "logout") {
        if (!["failed", "stopped", "completed"].includes(s.status))
          throw new ServiceError(409, "runner_busy", "Stop the task before signing out.");
        await repo.exclusive([id], async () => {
          this.cancel(r.id);
          await box.logout?.(ref, version);
        });
      } else {
        const pending = this.flows.get(r.id);
        if (pending) return pending.prompt;
      }
      const result = await box.deviceLogin(ref, version);
      this.observe(r.id, result.signedIn);
      if (result.signedIn) {
        if (repo.get(id).workspace?.waiting?.login)
          repo.workspaceUpdate([id], (a) => ({
            ...a,
            workspace: { ...a.workspace, waiting: undefined, loginSince: undefined },
          }));
        return { state: "connected" };
      }
      if (q.action !== "login") return { state: "signed-out" };
      const current = repo.get(id);
      if (
        current.runnerId !== r.runnerId ||
        current.workspace?.releasing ||
        (!["queued", "failed", "completed", "stopped", "idle"].includes(current.status) &&
          !(current.status === "starting" && current.workspace?.loginSince))
      )
        throw denied();
      const flow = await box.beginLogin(ref, version);
      if (
        repo.get(id).runnerId !== r.runnerId ||
        repo.moving(id) ||
        repo.get(id).workspace?.releasing ||
        !this.deps.hub.client(r.id)
      ) {
        flow.cancel();
        throw denied();
      }
      this.flows.set(r.id, flow);
      if (current.workspace?.waiting?.login)
        repo.workspaceUpdate([id], (a) => ({
          ...a,
          workspace: {
            ...a.workspace,
            loginSince: new Date().toISOString(),
            waiting: a.workspace?.waiting
              ? { ...a.workspace.waiting, retryAt: flow.prompt.expiresAt }
              : undefined,
          },
        }));
      void flow.done
        .then((success) => {
          if (this.flows.get(r.id) !== flow) return;
          this.flows.delete(r.id);
          this.observe(r.id, success);
          const a = repo.find(id)?.session;
          if (a?.runnerId === r.runnerId && a.workspace?.waiting?.login)
            repo.workspaceUpdate([id], (b) => ({
              ...b,
              workspace: {
                ...b.workspace,
                waiting: success
                  ? undefined
                  : b.workspace?.waiting
                    ? {
                        ...b.workspace.waiting,
                        retryAt: new Date(Date.now() + 15000).toISOString(),
                      }
                    : undefined,
                loginSince: success ? undefined : b.workspace?.loginSince,
              },
            }));
        })
        .catch(() => {});
      return flow.prompt;
    } catch (e) {
      if (e instanceof ServiceError) throw e;
      throw new ServiceError(
        503,
        "runner_account",
        "Could not verify the Box account. Check connectivity and device sign-in permissions.",
      );
    } finally {
      this.pools.reserved.delete(r.id);
    }
  }
}
