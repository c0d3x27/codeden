import { createHash, randomBytes } from "node:crypto";
import type { Settings } from "@codeden/contracts";
import {
  type BackendStatus,
  type Project,
  type ProjectExecutionBackend,
  type ProviderInfo,
  type Role,
  type Session,
  sandboxRefFor,
  type WorktreeCleanupOutcome,
} from "@codeden/contracts";
import type { Db } from "../db/client";
import { listRunnerRecords } from "../events/runner-projection";
import type { EventStore } from "../events/store";
import type { RunnerHub } from "../runner/hub";
import { errorMessage, RunnerLoginRequired, ServiceError } from "../services/errors";
import { githubCloneUrl } from "../services/git-broker";
import type { RunnerPort } from "../services/runner-port";
import { BackendError, type ExecutionBackend } from "./backend";
import { BoxAccounts } from "./box-accounts";
import { BoxTransfer } from "./box-transfer";
import { checkClone, deletedMessage, keptOutcome } from "./clone-check";
import { RunnerLimits, remoteEnv } from "./limits";
import { RunnerPools } from "./runner-pools";
import { SandboxLinks } from "./sandbox-links";

/** What sandboxes need of the runner hub: adding, finding and removing their runners. */
export type SandboxHub = Pick<RunnerHub, "add" | "remove" | "client" | "forRunnerId">;

export interface SandboxServiceDeps {
  db: Db;
  store?: EventStore;
  providers?: () => ProviderInfo[];
  hub: SandboxHub;
  /** The Docker backend; absent where it can't be offered at all. */
  docker?: ExecutionBackend;
  box?: ExecutionBackend;
  settings?: () => Settings["worktrees"];
  home?: string;
  /** Load the Fake provider in sandboxes' runners (when the server has it on). */
  fake: boolean;
  /** CPU and memory per sandbox (default `DEFAULT_SANDBOX_LIMITS`). */
  limits?: { cpus: number; memoryMb: number };
  /** How long a new sandbox's runner may take to answer (default 2 minutes). */
  connectTimeoutMs?: number;
  log?: (message: string) => void;
}

/**
 * Sandboxes without a backend (a server whose services were made without a runner hub): every
 * project runs locally, and nothing is added to a hub.
 */
export function noSandboxes(db: Db, runner: RunnerPort): SandboxService {
  const hub: SandboxHub = {
    add: () => {
      throw new Error("No runner hub for sandboxes");
    },
    remove: async () => undefined,
    client: () => undefined,
    forRunnerId: () => runner,
  };
  return new SandboxService({ db, hub, fake: false });
}

/** Each sandbox's CPU and memory until they are settings (`docs/remote-runners.md` §16). */
export const DEFAULT_SANDBOX_LIMITS = { cpus: 2, memoryMb: 4096 };

/** A sandbox may only receive credentials explicitly delegated by the operator. */
export const CREDENTIALS_UNAVAILABLE =
  "Configure credentials and install the provider on the sandbox runner";

const NOT_GITHUB = "Sandbox runners need a GitHub project to clone the repository";

/** Placement and lifecycle of one isolated runner per task. */
export class SandboxService {
  private readonly links: SandboxLinks;
  get reattached() {
    return this.links.reattached;
  }
  reattach() {
    return this.links.reattach();
  }
  inventory() {
    return this.links.inventory();
  }
  power(session: Session, wake: boolean) {
    if (!wake) {
      const r = this.recordFor(session);
      if (r && r.sessionId === session.id) this.accounts.cancel(r.id);
    }
    return this.links.power(session, wake);
  }
  recordFor(session: Pick<Session, "runnerId">) {
    return this.links.recordFor(session);
  }
  readonly limits: RunnerLimits;
  readonly transfer: BoxTransfer;
  readonly pools: RunnerPools;
  readonly accounts: BoxAccounts;
  private readonly placing = new Set<string>();
  constructor(private readonly deps: SandboxServiceDeps) {
    this.limits = new RunnerLimits(deps.settings, deps.home);
    this.links = new SandboxLinks(deps, this.limits);
    this.pools = new RunnerPools(deps, this.links, this.limits);
    this.accounts = new BoxAccounts(deps, this.pools, this.limits);
    this.transfer = new BoxTransfer(deps, this.limits, this.accounts);
  }
  private backend(id: string) {
    return id === "upstash-box" ? this.deps.box : this.deps.docker;
  }
  target(project: Project | null) {
    const policy = this.deps.settings?.().remoteOnly ?? "off";
    return policy !== "off" ? policy : (project?.execution.backend ?? "local");
  }
  assertPlacement(s: Session) {
    const current = s.runnerId ? this.recordFor(s) : undefined;
    if (
      current?.pool &&
      (current.sessionId !== s.id ||
        current.projectId !== s.projectId ||
        current.pool.phase !== "leased" ||
        current.pool.provider !== s.provider ||
        current.pool.identity !== (s.boxIdentity ?? current.pool.identity))
    )
      throw new ServiceError(
        409,
        "runner_required",
        "The private Box belongs to a different task or provider. Start a new task.",
      );
    const required = this.deps.settings?.().remoteOnly ?? "off";
    if (required === "off") return;
    if ((s.runnerId && this.recordFor(s)?.backend !== required) || (!s.runnerId && s.worktreePath))
      throw new ServiceError(
        409,
        "runner_required",
        `This conversation belongs to a different runner. Start a new task on ${required}.`,
      );
  }
  /** Every backend and whether it can be used now; for `project`, also whether it may. */
  async statuses(project?: Project, opts: { refresh?: boolean } = {}): Promise<BackendStatus[]> {
    const local: BackendStatus = {
      backend: "local",
      available: true,
      code: "ok",
      version: null,
      reason: null,
      fix: null,
    };
    return [
      local,
      await this.dockerStatus(project, opts),
      ...(this.deps.box ? [await this.dockerStatus(project, opts, "upstash-box")] : []),
    ];
  }

  private async dockerStatus(
    project?: Project,
    opts: { refresh?: boolean } = {},
    kind: ProjectExecutionBackend = "docker",
  ): Promise<BackendStatus> {
    const docker = this.backend(kind);
    if (!docker) {
      return {
        backend: kind,
        available: false,
        code: "detect_failed",
        version: null,
        reason: "Docker sandboxes are not available in this copy of CodeDen",
        fix: null,
      };
    }
    const status = await docker.detect(opts).catch(
      (error: unknown): BackendStatus => ({
        backend: kind,
        available: false,
        code: "detect_failed",
        version: null,
        reason: `Docker could not be checked: ${errorMessage(error)}`,
        fix: null,
      }),
    );
    if (status.available && project && project.kind !== "github") {
      return { ...status, available: false, code: "unsupported_project", reason: NOT_GITHUB };
    }
    return status;
  }

  /** Refuse switching `project` to `backend` when it can't use it, with the reason (PATCH). */
  async assertUsable(project: Project, backend: ProjectExecutionBackend): Promise<void> {
    if (backend === "local" || project.execution.backend === backend) return;
    const status = await this.dockerStatus(project, { refresh: true }, backend);
    if (!status.available) {
      const reason = [status.reason, status.fix].filter(Boolean).join(". ");
      throw new ServiceError(400, "backend_unavailable", reason || "Docker isn't available");
    }
  }

  /** Whether a session of `role` in `project` would run in a sandbox. */
  private sandboxed(role: Role, project: Project | null): boolean {
    return (
      this.target(project) !== "local" &&
      (role === "agent" || (this.deps.settings?.().remoteOnly !== "off" && !!this.deps.settings))
    );
  }

  private interactive(backend: string, capabilities: ProviderInfo["capabilities"]) {
    return (
      backend === "upstash-box" &&
      this.deps.settings?.().boxDeviceLogin &&
      capabilities.boxLogin === "device"
    );
  }
  async deviceCredentials(s: Session, capabilities: ProviderInfo["capabilities"]) {
    const r = this.recordFor(s);
    if (
      !r ||
      r.sessionId !== s.id ||
      !r.sandboxRef ||
      !r.imageVersion ||
      s.startedBy?.kind !== "user" ||
      !this.interactive(r.backend, capabilities) ||
      !this.deps.box?.deviceLogin
    )
      return undefined;
    const result = await this.deps.box.deviceLogin(
      sandboxRefFor(r.sandboxRef, r.backend),
      r.imageVersion,
    );
    this.accounts.observe(r.id, result.signedIn);
    if (!result.signedIn)
      throw new RunnerLoginRequired({ name: `codeden-${r.id}`, command: result.command });
    return result.env;
  }
  identityFor(
    s: { role: Role; startedBy: Session["startedBy"]; useSubscription?: boolean },
    project: Project | null,
    provider?: ProviderInfo,
  ): Session["boxIdentity"] {
    const manual = s.role === "agent" && s.startedBy.kind === "user";
    const target = this.target(project);
    const canLogin = manual && provider && this.interactive(target, provider.capabilities);
    if (s.useSubscription && !canLogin)
      throw new ServiceError(
        400,
        "runner_login",
        "Select a supported private Box and enable device sign-in first.",
      );
    if (
      !this.sandboxed(s.role, project) ||
      !provider ||
      target !== "upstash-box" ||
      provider.capabilities.credentialFree
    )
      return;
    if (canLogin && (s.useSubscription || !remoteEnv(provider.id, provider.capabilities)))
      return "subscription";
    if (!remoteEnv(provider.id, provider.capabilities))
      throw new ServiceError(400, "sandbox_credentials_unavailable", CREDENTIALS_UNAVAILABLE);
    return "delegated";
  }
  /** Refuse incompatible project and provider configurations before provisioning. */
  assertStartable(role: Role, project: Project | null, provider: ProviderInfo | undefined): void {
    if (!this.sandboxed(role, project)) return;
    if (project && project.kind !== "github")
      throw new ServiceError(400, "backend_unavailable", NOT_GITHUB);
    if (
      provider &&
      !provider.capabilities.credentialFree &&
      !remoteEnv(provider.id, provider.capabilities) &&
      !this.interactive(this.target(project), provider.capabilities)
    ) {
      throw new ServiceError(400, "sandbox_credentials_unavailable", CREDENTIALS_UNAVAILABLE);
    }
  }

  /** Placement is decided before an agent or role can start. */
  wants(session: Session, project: Project | null, opts: { fork?: boolean } = {}): boolean {
    this.assertPlacement(session);
    if (session.boxIdentity && !session.runnerId && this.target(project) !== "upstash-box")
      throw new ServiceError(
        409,
        "runner_required",
        "Restore the Upstash Box execution policy to continue this task.",
      );
    if (opts.fork && this.sandboxed(session.role, project))
      throw new ServiceError(409, "runner_required", "Start a new task for this runner");
    return this.sandboxed(session.role, project) && !session.runnerId;
  }

  /**
   * Make the session's sandbox and connect to its runner: check Docker, build the image if
   * needed, start a container, link to it and wait for the runner's handshake and MCP proxy.
   * Returns the runner's journal id, for `sessions.runnerId`. On failure, what was made is
   * removed and the error says what went wrong. `home` is the session's provider as the home
   * runner loaded it; unknown there, the sandbox's own runner decides.
   */
  async place(
    session: Session,
    project: Project | null,
    home: Pick<ProviderInfo, "capabilities"> | undefined,
  ): Promise<string> {
    if (this.placing.has(session.id))
      throw new ServiceError(
        409,
        "runner_exists",
        "A runner is already being prepared for this task.",
      );
    this.placing.add(session.id);
    try {
      return await this.placeOnce(session, project, home);
    } finally {
      this.placing.delete(session.id);
    }
  }
  private async placeOnce(
    session: Session,
    project: Project | null,
    home: Pick<ProviderInfo, "capabilities"> | undefined,
  ) {
    const target = this.target(project);
    const restoring = !!(session.worktreeRemovedAt && session.workspace?.backup);
    const existing = listRunnerRecords(this.deps.db).some(
      (r) => r.sessionId === session.id && r.state !== "deleted" && !r.home,
    );
    if (existing)
      throw new ServiceError(
        409,
        "runner_exists",
        "Reconcile the existing runner for this task before starting another.",
      );
    if (target === "upstash-box" && this.deps.box && this.deps.settings?.().monthlyUsd) {
      const items = await this.deps.box.list();
      this.limits.observe(listRunnerRecords(this.deps.db), items);
    }
    if (
      session.boxIdentity === "subscription" &&
      (target !== "upstash-box" || !home || !this.interactive(target, home.capabilities))
    )
      throw new ServiceError(
        400,
        "sandbox_credentials_unavailable",
        "Enable private Box sign-in to resume this subscription task.",
      );
    const pool =
      target === "upstash-box" && !restoring && home
        ? this.pools.scope(
            session,
            project,
            session.boxIdentity === "subscription" ||
              (!session.boxIdentity &&
                !remoteEnv(session.provider, home.capabilities) &&
                !!this.interactive(target, home.capabilities)),
          )
        : undefined;
    const create = (newId?: string) =>
      this.limits.admit(target, listRunnerRecords(this.deps.db), true, async () => {
        const docker = this.backend(target);
        const status = await this.dockerStatus(project ?? undefined, {}, target);
        if (!docker || !status.available) {
          const reason = [status.reason, status.fix].filter(Boolean).join(". ");
          throw new ServiceError(503, "backend_unavailable", reason || "Docker isn't available");
        }
        if (
          home &&
          !home.capabilities.credentialFree &&
          !remoteEnv(session.provider, home.capabilities) &&
          !(session.startedBy?.kind === "user" && this.interactive(target, home.capabilities))
        ) {
          throw new ServiceError(400, "sandbox_credentials_unavailable", CREDENTIALS_UNAVAILABLE);
        }
        const saved =
          restoring && session.workspace?.backup && session.workspace.recovery
            ? { backup: session.workspace.backup, recovery: session.workspace.recovery }
            : null;
        if (restoring) {
          if (
            !saved ||
            !docker.recovery ||
            target !== "upstash-box" ||
            project?.kind !== "github" ||
            session.workspace?.backend !== target
          )
            throw new BackendError("Restore this workspace on its original Upstash Box backend.");
          await docker.recovery.verify(session, saved);
        }
        const { image } = await docker.prepare((line) => this.deps.log?.(`docker: ${line}`));
        const limits = this.deps.limits ?? DEFAULT_SANDBOX_LIMITS;
        const generation = listRunnerRecords(this.deps.db).filter(
          (r) => r.sessionId === session.id && r.backend === target,
        ).length;
        const recordId =
          newId ??
          (restoring
            ? randomBytes(12).toString("hex")
            : target === "upstash-box"
              ? createHash("sha256")
                  .update(generation ? `${session.id}/${generation}` : session.id)
                  .digest("hex")
                  .slice(0, 24)
              : `${session.id.slice(0, 8)}-${randomBytes(3).toString("hex")}`);
        const ref = await docker.provision({
          recordId,
          sessionId: session.id,
          projectId: project?.id ?? session.id,
          image,
          cpus: limits.cpus,
          memoryMb: limits.memoryMb,
          fake: this.deps.fake,
        });
        try {
          this.limits.record(recordId, target, true);
          const { runnerId, providers } = await this.links.connect(
            docker,
            recordId,
            ref,
            session,
            project,
            pool,
          );
          if (!providers.includes(session.provider)) {
            throw new ServiceError(400, "sandbox_credentials_unavailable", CREDENTIALS_UNAVAILABLE);
          }
          if (saved && docker.recovery && project?.kind === "github")
            await docker.recovery.restore(
              ref,
              session,
              saved,
              githubCloneUrl(project.github.owner, project.github.repo),
            );
          if (pool) this.pools.claim(recordId, session, pool, runnerId);
          return runnerId;
        } catch (error) {
          await this.deps.hub.remove(recordId).catch(() => undefined);
          try {
            await docker.remove(ref);
            await this.deps.hub.remove(recordId, { deleted: true });
            this.limits.record(recordId, target, false);
          } catch {
            throw new BackendError(
              "The new runner failed and cleanup could not be confirmed. Check Storage & runners before retrying.",
            );
          }
          throw error;
        }
      });
    return pool && project ? this.pools.allocate(session, project, pool, create) : create();
  }

  /**
   * Remove an archived session's sandbox: its container and volume, with the clone in it. The
   * clone is the only copy of what it hasn't pushed (#337), so uncommitted changes, unpushed
   * commits and stashes keep the sandbox unless `force`, and so does a clone that can't be
   * checked: a stopped container is started to check it, and if that fails nothing is deleted.
   * A forced removal says what it deleted. Null when the session has no sandbox.
   */
  async release(
    session: Session,
    opts: { force: boolean },
  ): Promise<WorktreeCleanupOutcome | null> {
    const record = this.recordFor(session);
    if (!record) return null;
    if (record.sessionId !== session.id || session.workspace?.releasing)
      return { status: "failed", message: "The runner is not available for release." };
    const docker = this.backend(record.backend);
    if (!opts.force && this.limits.paused(record.id))
      return { status: "failed", message: "Resume the runner to verify its clone before removal" };
    if (!docker) {
      return { status: "failed", message: "Docker sandboxes can't be removed by this copy" };
    }
    const ref = sandboxRefFor(record.sandboxRef as string, record.backend);
    if (!opts.force && record.backend === "upstash-box")
      return {
        status: "failed",
        message:
          "The Box disk is retained until an independent recovery source has been verified. Use Back up and delete Box in Storage & runners.",
      };
    this.accounts.cancel(record.id);
    if (record.backend === "upstash-box")
      this.limits.observe([record], await docker.list().catch(() => []));
    const check = await checkClone({
      runner: this.deps.hub.forRunnerId(session.runnerId as string),
      docker,
      ref,
      cwd: session.cwd,
      // Forced: what is connected is checked, to say what is deleted; nothing is started for it.
      wakeMs: opts.force ? 0 : (this.deps.connectTimeoutMs ?? 120_000),
    });
    if (!opts.force) {
      const kept = keptOutcome(check);
      if (kept) {
        this.deps.log?.(
          `sandboxes: kept ${ref.container} of session ${session.id}: ${kept.message}`,
        );
        return kept;
      }
    }
    try {
      await this.deps.hub.remove(record.id);
      await docker.remove(ref);
    } catch (error) {
      return { status: "failed", message: errorMessage(error) };
    }
    await this.deps.hub.remove(record.id, { deleted: true });
    this.limits.record(record.id, record.backend, false);
    const deleted = deletedMessage(check);
    this.deps.log?.(
      `sandboxes: removed ${ref.container} with session ${session.id}${deleted ? ` (${deleted})` : ""}`,
    );
    return {
      status: "removed",
      message: deleted,
      ...(check.kind === "work" ? { unpushed: check.work } : {}),
    };
  }
}
