import { PassThrough, Writable } from "node:stream";
import {
  type BackendStatus,
  CODEDEN_VERSION,
  type SandboxRef,
  type SandboxSpec,
  type SandboxSummary,
  sandboxRefFor,
} from "@codeden/contracts";
import { Box, BoxError } from "@upstash/box";
import type { ExecLinkConfig, LinkProcess } from "../runner/transport-exec";
import { ServiceError } from "../services/errors";
import { BackendError, type ExecutionBackend } from "./backend";
import { BoxBackups } from "./box-backups";
import { startDeviceFlow } from "./box-login";
import { installId } from "./docker/backend";

export const BOX_HOME = "/workspace/home/.codeden";
const runtime = `/workspace/home/.codeden-runtime/${CODEDEN_VERSION}`;
const node = `${runtime}/node_modules/.bin/node`;
const bin = `${runtime}/node_modules/codeden/dist/`;
/** Only fixed package names and the build version go in the startup script. */
export function bootstrap(fake: boolean) {
  const providers = fake ? "" : " @openai/codex @anthropic-ai/claude-code opencode-ai";
  return [
    "set -eu",
    `mkdir -p ${runtime} ${BOX_HOME}`,
    `cd ${runtime}`,
    "if [ ! -f .installed ]; then",
    " npm install --no-audit --no-fund node@24",
    ` export PATH=${runtime}/node_modules/.bin:$PATH`,
    ` npm install --no-audit --no-fund codeden@${CODEDEN_VERSION}${providers}`,
    " touch .installed",
    "fi",
    `export PATH=${runtime}/node_modules/.bin:$PATH`,
    `cd ${BOX_HOME}`,
    "exec " +
      node +
      " " +
      bin +
      "runner.js --home " +
      BOX_HOME +
      " --backend upstash-box" +
      (fake ? " --fake --no-builtin" : ""),
  ].join("\n");
}
// An advisory lock on the Box itself serializes controllers even across hosts.
// flock execs runner-link, so a crashed link releases ownership automatically.
const controllerLock = "/workspace/home/.codeden-controller.lock";

/** Keep competing links out until pause/delete has been acknowledged by the API. */
async function exclusiveBox(box: Box, op: () => Promise<unknown>) {
  let ready!: () => void;
  const acquired = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const guard = await box.exec.session({
    argv: ["flock", "-F", "-w", "5", controllerLock, "sh", "-c", "printf 1 && cat >/dev/null"],
    onStdout: (chunk) => {
      if (chunk[0] === 49) ready();
    },
  });
  let timer: NodeJS.Timeout | undefined;
  try {
    const busy = () => {
      throw new BackendError(
        "Another controller may own this Box. Close the other connection before retrying.",
      );
    };
    await Promise.race([
      acquired,
      guard.wait().then(busy, busy),
      new Promise<void>((_, reject) => {
        timer = setTimeout(
          () => reject(new BackendError("Box ownership could not be verified.")),
          12000,
        );
      }),
    ]);
    await op();
  } finally {
    clearTimeout(timer);
    guard.close();
  }
}

/** Bridge the binary runner link directly. No PTY, public port or token on argv. */
export function boxLink(
  get: () => Promise<Pick<Box, "exec">>,
  version = CODEDEN_VERSION,
): LinkProcess {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new BackendError("Invalid Box runtime version");
  const installed = `/workspace/home/.codeden-runtime/${version}/node_modules`;
  const stdout = new PassThrough();
  let killed = false;
  const live = get().then((box) =>
    box.exec.session({
      argv: [
        "flock",
        "-F",
        "-n",
        controllerLock,
        `${installed}/.bin/node`,
        `${installed}/codeden/dist/cli.js`,
        "runner-link",
        "--home",
        BOX_HOME,
      ],
      onStdout: (data) => {
        stdout.write(data);
      },
    }),
  );
  const done = live
    .then(async (session) => {
      if (killed) session.close();
      return session.wait();
    })
    .catch(() => null)
    .finally(() => stdout.end());
  const stdin = new Writable({
    write(chunk, _encoding, cb) {
      void live
        .then((session) => session.write(chunk))
        .then(
          () => cb(),
          () => cb(new Error("Box link closed")),
        );
    },
    final(cb) {
      void live
        .then((session) => session.endStdin())
        .then(
          () => cb(),
          () => cb(),
        );
    },
  });
  return {
    stdout,
    stdin,
    stderr: null,
    kill() {
      killed = true;
      void live.then((s) => s.close()).catch(() => {});
    },
    onExit(listener) {
      void done.then(listener);
    },
  };
}
export class UpstashBackend implements ExecutionBackend {
  readonly id = "upstash-box" as const;
  private readonly options;
  readonly recovery: BoxBackups;
  constructor(
    private home: string,
    apiKey = process.env.CODEDEN_UPSTASH_BOX_API_KEY,
    private readonly loginHome = "/workspace/home/.codeden-codex",
  ) {
    this.options = { apiKey, enableTelemetry: false };
    this.recovery = new BoxBackups(home, (ref) => this.owned(ref));
  }
  private get label() {
    return `cd-${installId(this.home)}`;
  }
  async detect(): Promise<BackendStatus> {
    const status = { backend: this.id, version: CODEDEN_VERSION, fix: null };
    if (!this.options.apiKey)
      return {
        ...status,
        available: false,
        code: "not_found",
        reason: "Set CODEDEN_UPSTASH_BOX_API_KEY on the server",
      };
    try {
      await this.list();
      return { ...status, available: true, code: "ok", reason: null };
    } catch {
      return {
        ...status,
        available: false,
        code: "detect_failed",
        reason: "Check the Box connection and API key",
      };
    }
  }
  async prepare() {
    return { image: `codeden@${CODEDEN_VERSION}` };
  }
  private async safe<T>(op: () => Promise<T>): Promise<T> {
    if (!this.options.apiKey) throw new BackendError("Box credentials missing");
    try {
      return await op();
    } catch (error) {
      if (error instanceof BackendError) throw error;
      if (
        error instanceof BoxError &&
        error.statusCode === 409 &&
        /box limit reached/i.test(error.message)
      )
        throw new ServiceError(
          503,
          "runner_limit",
          "Upstash Box account limit reached. Paused Boxes still count. Release a backed-up Box or increase the account limit.",
        );
      throw new BackendError(
        "Upstash Box request failed. Check connectivity and account permissions.",
      );
    }
  }
  async provision(spec: SandboxSpec) {
    if ((await this.list()).some((b) => b.recordId === spec.recordId))
      throw new BackendError(
        "A Box for this task already exists. Reconcile it before starting another.",
      );
    const box = await this.safe(() =>
      Box.create({
        ...this.options,
        runtime: "node",
        labels: [this.label],
        name: `codeden-${spec.recordId}`,
        initCommand: bootstrap(spec.fake),
      }),
    );
    return sandboxRefFor(box.id, this.id);
  }
  private async owned(ref: SandboxRef) {
    if (!(await this.state(ref)))
      throw new BackendError("Box missing or owned by a different installation");
    return this.safe(() => Box.get(ref.container, this.options));
  }
  private executable(version: string) {
    if (
      !/^[0-9]+\.[0-9]+\.[0-9]+$/.test(version) ||
      !/^\/(workspace\/home|dev\/shm)\/[.a-zA-Z0-9_-]+$/.test(this.loginHome)
    )
      throw new BackendError("Cannot determine the installed runtime for this Box.");
    return `/workspace/home/.codeden-runtime/${version}/node_modules/.bin/codex`;
  }
  async beginLogin(ref: SandboxRef, version: string) {
    const box = await this.owned(ref);
    return this.safe(() => startDeviceFlow(box, this.executable(version), this.loginHome));
  }
  async logout(ref: SandboxRef, version: string) {
    const box = await this.owned(ref);
    await this.safe(async () => {
      const proc = await box.exec.session({
        argv: [this.executable(version), "logout"],
        env: [`CODEX_HOME=${this.loginHome}`],
      });
      const timer = setTimeout(() => proc.close(), 15000);
      try {
        proc.endStdin();
        if ((await proc.wait()) !== 0) throw new BackendError("Could not sign out of the Box.");
      } finally {
        clearTimeout(timer);
        proc.close();
      }
    });
  }
  async deviceLogin(ref: SandboxRef, version: string) {
    const executable = this.executable(version);
    const box = await this.owned(ref);
    const command = `mkdir -p -m 700 ${this.loginHome} && CODEX_HOME=${this.loginHome} ${executable} login --device-auth`;
    const signedIn = await this.safe(async () => {
      const check = await box.exec.session({
        argv: [executable, "login", "status"],
        env: [`CODEX_HOME=${this.loginHome}`],
      });
      const timer = setTimeout(() => check.close(), 15000);
      try {
        check.endStdin();
        return (await check.wait()) === 0;
      } finally {
        clearTimeout(timer);
        check.close();
      }
    });
    return { signedIn, command, env: { CODEX_HOME: this.loginHome } };
  }
  openLink(ref: SandboxRef, version?: string | null): ExecLinkConfig {
    return {
      kind: "exec",
      start: () => boxLink(() => this.owned(ref), version ?? CODEDEN_VERSION),
    };
  }
  async state(ref: SandboxRef) {
    return (await this.list()).find((r) => r.container === ref.container)?.state ?? null;
  }
  async start(ref: SandboxRef) {
    const box = await this.owned(ref);
    await this.safe(() => box.resume());
  }
  async stop(ref: SandboxRef) {
    const box = await this.owned(ref);
    await this.safe(() => exclusiveBox(box, () => box.pause()));
  }
  async remove(ref: SandboxRef) {
    const state = await this.state(ref);
    if (!state) throw new BackendError("Box missing or owned by a different installation");
    const box = await this.safe(() => Box.get(ref.container, this.options));
    if (state === "exited") await this.safe(() => box.delete());
    else await this.safe(() => exclusiveBox(box, () => box.delete()));
  }
  async list(): Promise<SandboxSummary[]> {
    const boxes = await this.safe(() => Box.list({ ...this.options, label: this.label }));
    return boxes
      .filter((b) => b.labels?.includes(this.label) && b.status !== "deleted")
      .map((b) => ({
        container: b.id,
        volume: null,
        sessionId: null,
        projectId: null,
        recordId: b.name?.replace(/^codeden-/, "") ?? null,
        version: null,
        cpuSeconds: b.total_cpu_ns === undefined ? undefined : b.total_cpu_ns / 1e9,
        computeUsd: b.total_compute_cost_usd,
        state:
          b.status === "paused"
            ? "exited"
            : b.status === "running" || b.status === "idle"
              ? "running"
              : "other",
      }));
  }
}
