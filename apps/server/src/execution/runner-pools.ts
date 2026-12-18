import { randomBytes } from "node:crypto";
import {
  CODEDEN_VERSION,
  isFactorySession,
  type Project,
  type RunnerPool,
  type RunnerRecord,
  type Session,
  sandboxRefFor,
} from "@codeden/contracts";
import { and, eq } from "drizzle-orm";
import { factoryItems } from "../db/schema-factory";
import { findRunnerRecord, listRunnerRecords } from "../events/runner-projection";
import { ServiceError } from "../services/errors";
import { SessionRepo } from "../services/sessions/repo";
import { BackendError } from "./backend";
import type { RunnerLimits } from "./limits";
import type { SandboxLinks } from "./sandbox-links";
import type { SandboxServiceDeps } from "./sandboxes";

function sameGroup(r: RunnerRecord, projectId: string, scope: RunnerPool) {
  return (
    r.backend === "upstash-box" &&
    !r.home &&
    r.state !== "deleted" &&
    r.projectId === projectId &&
    r.pool?.purpose === scope.purpose &&
    r.pool.repository === scope.repository &&
    r.pool.provider === scope.provider &&
    r.pool.identity === scope.identity
  );
}
export function chooseSlot(
  records: RunnerRecord[],
  projectId: string,
  scope: RunnerPool,
  reserved: ReadonlySet<string>,
) {
  return records
    .filter(
      (r) =>
        sameGroup(r, projectId, scope) &&
        !reserved.has(r.id) &&
        r.pool?.phase === "ready" &&
        r.sessionId === null &&
        r.runnerId &&
        r.sandboxRef &&
        r.imageVersion === CODEDEN_VERSION,
    )
    .sort(
      (a, b) =>
        (a.pool?.since ?? "").localeCompare(b.pool?.since ?? "") || a.id.localeCompare(b.id),
    )[0];
}
const busy = () =>
  new ServiceError(
    503,
    "runner_limit",
    "All compatible private Boxes are in use or held. Return a Box or adjust the pool in Storage & runners.",
  );

/** One writer per server home. Reserve synchronously before any remote operations.
 * Each new task has a fresh checkout and a new session id, even on a familiar disk. */
export class RunnerPools {
  readonly reserved = new Set<string>();
  private pending = new Map<string, number>();
  constructor(
    private deps: SandboxServiceDeps,
    private links: SandboxLinks,
    private limits: RunnerLimits,
  ) {}
  private factoryTrusted(s: Session) {
    // Model input is never authority to declare a trusted issue. Reviewers and
    // integrators stay independent from the builder's filesystem.
    if (!s.projectId || !s.issue || s.workKey !== `issue:${s.issue.number}` || !isFactorySession(s))
      return false;
    const rows = this.deps.db
      .select({ item: factoryItems.item })
      .from(factoryItems)
      .where(and(eq(factoryItems.projectId, s.projectId), eq(factoryItems.workKey, s.workKey)))
      .all();
    return (
      rows.length === 1 &&
      rows[0]?.item.trust === "trusted" &&
      !!s.issue &&
      rows[0].item.issue?.number === s.issue.number
    );
  }
  scope(s: Session, p: Project | null, subscription: boolean): RunnerPool | undefined {
    const cfg = this.deps.settings?.();
    if (
      !cfg ||
      !this.deps.box?.recovery?.park ||
      !p ||
      p.kind !== "github" ||
      s.role !== "agent" ||
      s.projectId !== p.id
    )
      return;
    const purpose =
      s.startedBy.kind === "user" && !s.issue && !s.pr && cfg.personalBoxProjects?.includes(p.id)
        ? "personal"
        : cfg.factoryBoxProjects?.includes(p.id) && this.factoryTrusted(s)
          ? "factory"
          : null;
    if (!purpose) return;
    return {
      provider: s.provider,
      purpose,
      identity: purpose === "personal" && subscription ? "subscription" : "delegated",
      repository: `${p.github.owner}/${p.github.repo}`.toLowerCase(),
      phase: "leased",
      since: new Date().toISOString(),
    };
  }
  /** Scheduling hint only. Actual allocation rechecks limits and takes a reservation. */
  capacity(p: Project, backend: string, provider: string, trustedBuilder: boolean) {
    if (backend === "local") return { warm: false };
    const records = listRunnerRecords(this.deps.db);
    const cfg = this.deps.settings?.();
    let warm = false;
    try {
      if (
        backend === "upstash-box" &&
        trustedBuilder &&
        p.kind === "github" &&
        cfg?.factoryBoxProjects.includes(p.id) &&
        this.deps.box?.recovery?.park
      ) {
        const scope: RunnerPool = {
          purpose: "factory",
          provider,
          repository: `${p.github.owner}/${p.github.repo}`.toLowerCase(),
          identity: "delegated",
          phase: "leased",
          since: new Date().toISOString(),
        };
        warm = !!chooseSlot(records, p.id, scope, this.reserved);
        const pending =
          this.pending.get(JSON.stringify([p.id, provider, "factory", "delegated"])) ?? 0;
        if (
          !warm &&
          records.filter((r) => sameGroup(r, p.id, scope)).length + pending >= cfg.poolSize
        )
          throw busy();
      }
      this.limits.check(backend, records, !warm);
      return { warm };
    } catch (e) {
      if (e instanceof ServiceError) return { warm: false, reason: e.message };
      throw e;
    }
  }
  async allocate(
    s: Session,
    p: Project,
    scope: RunnerPool,
    create: (id: string) => Promise<string>,
  ) {
    const records = listRunnerRecords(this.deps.db);
    const key = JSON.stringify([p.id, scope.provider, scope.purpose, scope.identity]);
    const count = this.pending.get(key) ?? 0;
    const slot = chooseSlot(records, p.id, scope, this.reserved);
    if (slot) {
      this.reserved.add(slot.id);
      try {
        return await this.limits.admit("upstash-box", records, false, () =>
          this.borrow(s, p, scope, slot),
        );
      } finally {
        this.reserved.delete(slot.id);
      }
    }
    if (
      records.filter((r) => sameGroup(r, p.id, scope)).length + count >=
      (this.deps.settings?.().poolSize ?? 1)
    )
      throw busy();
    this.pending.set(key, count + 1);
    try {
      return await create(randomBytes(12).toString("hex"));
    } finally {
      this.pending.set(key, (this.pending.get(key) ?? 1) - 1);
    }
  }
  /** Connect under a hold. Expose the link and its session in one commit only
   * after the remote identity, provider and checkout have been verified. */
  claim(id: string, s: Session, scope: RunnerPool, runnerId: string) {
    const { db, store } = this.deps;
    const r = findRunnerRecord(db, id);
    if (
      !store ||
      !r ||
      r.sessionId !== null ||
      r.pool?.phase !== "held" ||
      r.runnerId !== runnerId ||
      !s.projectId ||
      !sameGroup(r, s.projectId, scope)
    )
      throw busy();
    const current = new SessionRepo(db, store).get(s.id);
    if (
      current.runnerId ||
      current.provider !== scope.provider ||
      current.projectId !== s.projectId ||
      current.archivedAt ||
      current.status !== s.status
    )
      throw busy();
    store.append([
      {
        type: "runner.registered",
        sessionId: null,
        payload: { runner: { ...r, sessionId: s.id, pool: scope } },
      },
      {
        type: "session.updated",
        sessionId: s.id,
        payload: {
          session: {
            ...current,
            runnerId,
            workspace: {
              ...current.workspace,
              backend: "upstash-box",
              dormant: false,
              paused: false,
            },
          },
        },
      },
    ]);
  }
  private async borrow(s: Session, p: Project, scope: RunnerPool, r: RunnerRecord) {
    const box = this.deps.box;
    if (!box?.recovery?.vacant || !r.sandboxRef || !r.runnerId || !r.pool || !this.deps.store)
      throw busy();
    const ref = sandboxRefFor(r.sandboxRef, r.backend);
    const hold = () => {
      this.deps.store?.append([
        {
          type: "runner.registered",
          sessionId: null,
          payload: { runner: { ...r, state: "paused", pool: { ...scope, phase: "held" } } },
        },
      ]);
    };
    hold();
    try {
      const state = await box.state(ref);
      if (!state) {
        await this.deps.hub.remove(r.id, { deleted: true });
        this.limits.record(r.id, r.backend, false);
        throw busy();
      }
      if (state !== "exited") throw new BackendError("Expected a paused private Box");
      await box.start(ref);
      this.limits.record(r.id, r.backend, true);
      const result = await this.links.connect(box, r.id, ref, s, p, scope);
      if (
        result.runnerId !== r.runnerId ||
        !result.providers.includes(scope.provider) ||
        !(await box.recovery.vacant(ref))
      )
        throw new BackendError("Private runner verification failed");
      this.claim(r.id, s, scope, result.runnerId);
      return result.runnerId;
    } catch {
      await this.deps.hub.remove(r.id).catch(() => undefined);
      if (findRunnerRecord(this.deps.db, r.id)?.state !== "deleted") {
        hold();
        await box
          .stop(ref)
          .then(() => this.limits.record(r.id, r.backend, false))
          .catch(() => undefined);
      }
      throw new ServiceError(
        503,
        "runner_limit",
        "Private runner unavailable. Inspect held Boxes in Storage & runners.",
      );
    }
  }
}
