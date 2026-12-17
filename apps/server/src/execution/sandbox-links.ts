import {
  CODEDEN_VERSION,
  type Project,
  type RunnerRecord,
  type SandboxRef,
  type Session,
  type StorageReport,
  sandboxRefFor,
} from "@codeden/contracts";
import { findRunnerByRunnerId, listRunnerRecords } from "../events/runner-projection";
import { errorMessage } from "../services/errors";
import { BackendError, type ExecutionBackend } from "./backend";
import { SANDBOX_HOME } from "./docker/args";
import type { RunnerLimits } from "./limits";
import type { SandboxServiceDeps } from "./sandboxes";
import { BOX_HOME } from "./upstash";

/** Poll until `done` or the deadline; true when `done` came true. */
async function waitFor(done: () => boolean, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (!done()) {
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return true;
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new BackendError(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** Registered sandbox connections, including cold starts and reconnects after restart. */
export class SandboxLinks {
  /** Settles once the sandboxes from before a server restart are linked again (`reattach`). */
  reattached: Promise<void> = Promise.resolve();

  constructor(
    private deps: SandboxServiceDeps,
    private limits: RunnerLimits,
  ) {}
  private backend(id: string) {
    return id === "upstash-box" ? this.deps.box : this.deps.docker;
  }
  async inventory() {
    const unknown: string[] = [];
    let live: Map<string, string> | undefined;
    let boxes: StorageReport["boxes"];
    const records = listRunnerRecords(this.deps.db).filter((r) => r.state !== "deleted");
    for (const backend of [this.deps.docker, this.deps.box]) {
      if (!backend) continue;
      const items = await backend.list().catch(() => null);
      if (!items) continue;
      if (backend.id === "upstash-box") live = new Map(items.map((i) => [i.container, i.state]));
      if (backend.id === "upstash-box" && items.length) {
        this.limits.observe(records, items);
        const sum = (key: "cpuSeconds" | "computeUsd") =>
          items.every((b) => typeof b[key] === "number")
            ? items.reduce((n, b) => n + (b[key] ?? 0), 0)
            : undefined;
        boxes = {
          count: items.length,
          cpuSeconds: sum("cpuSeconds"),
          computeUsd: sum("computeUsd"),
        };
      }
      for (const item of items) {
        if (!records.some((r) => r.backend === backend.id && r.sandboxRef === item.container))
          unknown.push(`${backend.id} · ${item.container}`);
      }
    }
    return { unknown, boxes, live, usage: this.limits.usage() };
  }
  async power(session: Session, wake: boolean) {
    const record = this.recordFor(session);
    const backend = record && this.backend(record.backend);
    if (!record || !backend || !record.sandboxRef || record.sessionId !== session.id)
      throw new BackendError("No owned runner available");
    const ref = sandboxRefFor(record.sandboxRef, record.backend);
    if (wake) {
      if (this.deps.hub.client(record.id)?.status.state === "connected") return;
      await this.limits.admit(backend.id, listRunnerRecords(this.deps.db), false, async () => {
        const state = await backend.state(ref);
        if (state === "exited") await backend.start(ref);
        else if (state !== "running") throw new BackendError("Runner is missing or unavailable");
        this.limits.record(record.id, backend.id, true);
        await this.deps.hub.remove(record.id);
        const client = this.addRunner(backend, record.id, ref, record);
        await withTimeout(
          client.start(),
          this.deps.connectTimeoutMs ?? 120000,
          "Runner did not answer",
        );
        if (client.status.runnerId !== session.runnerId)
          throw new BackendError("Runner identity changed");
        await waitFor(() => client.mcpProxyUrl !== null, 15000);
      });
    } else {
      const port = this.deps.hub.forRunnerId(session.runnerId as string);
      if (
        !port.isConnected() ||
        (
          await port.request({
            name: "workspace.busy",
            path: session.cwd,
            sessionIds: [session.id],
          })
        ).busy
      )
        throw new BackendError("Runner is busy or unavailable");
      await this.deps.hub.remove(record.id);
      try {
        await backend.stop(ref);
      } catch (error) {
        void this.addRunner(backend, record.id, ref, record)
          .start()
          .catch(() => {});
        throw error;
      }
      this.limits.record(record.id, backend.id, false);
      if (backend.id === "upstash-box")
        this.limits.observe([record], await backend.list().catch(() => []));
    }
  }

  /** Add the sandbox's runner to the hub and wait until it is connected and configured. */
  async connect(
    docker: ExecutionBackend,
    recordId: string,
    ref: SandboxRef,
    session: Pick<Session, "id">,
    project: Pick<Project, "id"> | null,
    pool?: RunnerRecord["pool"],
  ): Promise<{ runnerId: string; providers: string[] }> {
    const client = this.addRunner(docker, recordId, ref, {
      pool: pool ? { ...pool, phase: "held" } : undefined,
      sessionId: pool ? null : session.id,
      projectId: project?.id ?? null,
      imageVersion: CODEDEN_VERSION,
    });
    const ms = this.deps.connectTimeoutMs ?? (docker.id === "upstash-box" ? 300000 : 120_000);
    await withTimeout(
      client.start(),
      ms,
      `The runner in ${ref.container} did not answer within ${Math.round(ms / 1000)} s`,
    );
    const runnerId = client.status.runnerId;
    if (!runnerId) throw new BackendError(`The runner in ${ref.container} reported no id`);
    // The MCP proxy is configured right after the handshake; the session's tools need it.
    await waitFor(() => client.mcpProxyUrl !== null, 15_000);
    return { runnerId, providers: client.status.providers.map((p) => p.id) };
  }

  private addRunner(
    docker: ExecutionBackend,
    recordId: string,
    ref: SandboxRef,
    owner: {
      pool?: RunnerRecord["pool"];
      sessionId: string | null;
      projectId: string | null;
      imageVersion: string | null;
    },
  ) {
    return this.deps.hub.add({
      id: recordId,
      backend: docker.id,
      link: docker.openLink(ref, owner.imageVersion),
      // Reached only through the link: there is no lock file on this machine to find.
      dir: docker.id === "upstash-box" ? BOX_HOME : SANDBOX_HOME,
      lockFile: `${SANDBOX_HOME}/runner/runner.json`,
      launch: null,
      sandboxRef: ref.container,
      projectId: owner.projectId,
      pool: owner.pool,
      sessionId: owner.sessionId,
      imageVersion: owner.imageVersion,
    });
  }

  /**
   * After a server restart: link again to every sandbox that wasn't deleted, starting its
   * container first when it had stopped. Sessions then continue in the same container and the
   * client resumes the runner's journal from its ack position. A container that is gone marks
   * its runner deleted, so its sessions fail naming it.
   */
  reattach(): Promise<void> {
    this.reattached = this.reattachAll().catch((error: unknown) =>
      this.deps.log?.(`sandboxes: reattach failed: ${errorMessage(error)}`),
    );
    return this.reattached;
  }

  private async reattachAll(): Promise<void> {
    const records = listRunnerRecords(this.deps.db).filter(
      (r) => r.backend !== "local" && r.state !== "deleted" && r.sandboxRef,
    );
    for (const record of records) {
      if (record.pool && (record.pool.phase !== "leased" || !record.sessionId)) continue;
      if (this.deps.hub.client(record.id) || this.limits.paused(record.id)) continue;
      const docker = this.backend(record.backend);
      if (!docker) {
        this.deps.log?.(`sandboxes: ${record.id} needs Docker, which this copy can't drive`);
        continue;
      }
      const ref = sandboxRefFor(record.sandboxRef as string, record.backend);
      try {
        const state = await docker.state(ref);
        if (state === null) {
          this.deps.log?.(`sandboxes: ${ref.container} is gone; runner ${record.id} deleted`);
          await this.deps.hub.remove(record.id, { deleted: true });
          this.limits.record(record.id, record.backend, false);
          continue;
        }
        if (docker.id === "upstash-box" && state === "other") continue;
        if (state === "exited") {
          if (docker.id === "upstash-box") {
            this.limits.record(record.id, docker.id, false);
            continue;
          }
          await docker.start(ref);
        }
      } catch (error) {
        if (docker.id === "upstash-box") {
          this.deps.log?.(
            "Box state unavailable. Reconnect explicitly when the backend is reachable.",
          );
          continue;
        }
        // Docker isn't reachable now: link anyway, the client retries until it is.
        this.deps.log?.(`sandboxes: checking ${ref.container}: ${errorMessage(error)}`);
      }
      const client = this.addRunner(docker, record.id, ref, record);
      client
        .start()
        .catch((error: unknown) =>
          this.deps.log?.(`sandboxes: ${record.id}: ${errorMessage(error)}`),
        );
    }
  }

  /** The live sandbox runner record of a session, if it runs in one. */
  recordFor(session: Pick<Session, "runnerId">): RunnerRecord | undefined {
    if (!session.runnerId) return undefined;
    const record = findRunnerByRunnerId(this.deps.db, session.runnerId);
    if (!record || record.home || record.backend === "local" || record.state === "deleted") {
      return undefined;
    }
    return record.sandboxRef ? record : undefined;
  }
}
