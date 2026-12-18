import {
  type FactoryPreview,
  isFactoryMode,
  type PreviewAction,
  type Project,
} from "@codeden/contracts";
import { conflict, errorMessage } from "../errors";
import type { ProjectService } from "../projects/project-service";
import { type Checkout, inside } from "./checkout";
import { discover } from "./plan";
import { listening, localUrl, PreviewProcess } from "./process";

function initial(project: Project): FactoryPreview {
  return {
    phase: "idle",
    branch:
      project.kind === "github" ? project.github.defaultBranch : (project.defaultBranch ?? "main"),
    sha: null,
    syncedAt: null,
    localNote: null,
    plan: null,
    url: null,
    error: null,
    output: "",
  };
}

/** One preview per project shared across all views. Only an explicit start
 * authorizes local execution. Changing the launch plan requires another start. */
class Preview {
  readonly state: FactoryPreview;
  private generation = 0;
  private child = new PreviewProcess();
  private approved: string | null = null;
  private installed?: string;
  private pending?: Promise<void>;
  private mergedAgain = false;
  private timer?: NodeJS.Timeout;
  private closed = false;

  constructor(
    private readonly checkout: Checkout,
    private readonly project: () => Project,
  ) {
    this.state = initial(project());
  }

  private cancel() {
    this.generation++;
    this.approved = null;
    clearInterval(this.timer);
    this.state.url = null;
  }
  async stop() {
    this.cancel();
    this.state.phase = "idle";
    this.state.error = null;
    this.state.plan = null;
    this.state.output = "";
    await this.child.stop();
  }
  async close() {
    this.closed = true;
    await this.stop();
    await this.pending;
  }

  async act(req: PreviewAction) {
    if (req.action === "stop") return this.stop();
    if (this.pending)
      throw conflict("A sync is already running. Try again shortly.", "preview_busy");
    if (req.action === "start") {
      if (this.state.phase !== "ready" || req.planId !== this.state.plan?.id)
        throw conflict("The launch commands changed. Review them first.", "preview_changed");
      this.approved = req.planId;
      this.state.output = "";
      this.timer = setInterval(() => this.sync(false), 30_000);
      this.timer.unref();
    }
    this.sync(false, req.action === "refresh");
  }

  sync(background: boolean, restart = false) {
    if (this.closed) return;
    if (this.pending) {
      if (background) this.mergedAgain = true;
      return;
    }
    const launch = !!this.approved;
    if (!background && !launch && this.state.phase === "ready") this.state.plan = null;
    if (!background && this.state.phase !== "running") this.state.phase = "syncing";
    const generation = this.generation;
    this.pending = this.update(background, restart, generation)
      .catch((error) => {
        if (generation !== this.generation) return;
        const detail = errorMessage(error);
        if (background && !launch) {
          this.state.localNote = detail;
          return;
        }
        if (this.state.phase === "running") {
          this.state.error = detail;
          return;
        }
        this.failed(detail);
      })
      .finally(() => {
        this.pending = undefined;
        if (this.mergedAgain) {
          this.mergedAgain = false;
          this.sync(true);
        }
      });
  }

  private failed(detail: string) {
    this.cancel();
    this.state.phase = "failed";
    this.state.error = detail;
  }

  private async update(background: boolean, restart: boolean, generation: number) {
    const state = this.state;
    const project = this.project();
    if (
      this.approved &&
      (project.archivedAt ||
        !isFactoryMode(project.autonomyMode) ||
        project.kind !== "github" ||
        project.remoteWarning)
    )
      return this.stop();
    const target = await this.checkout.fetch(project);
    if (generation !== this.generation) return;
    state.localNote = await this.checkout.syncOriginal(target);
    if (generation !== this.generation) return;
    if (background && !this.approved) return;
    state.syncedAt = new Date().toISOString();
    state.error = null;
    if (
      !restart &&
      state.sha === target.sha &&
      (state.phase === "running" || state.phase === "starting")
    )
      return;
    const run = ++this.generation;
    state.phase = "syncing";
    state.url = null;
    try {
      await this.child.stop();
      if (run !== this.generation) return;
      await this.checkout.update(target);
      if (run !== this.generation) return;
      state.sha = target.sha;
      state.branch = target.branch;
      const { plan, dependencies } = await discover(target.root);
      if (run !== this.generation) return;
      state.plan = plan;
      if (plan.id !== this.approved) {
        if (this.approved) state.error = "Launch commands changed. Review them before continuing.";
        this.cancel();
        state.phase = "ready";
        return;
      }
      const url = plan.port ? `http://localhost:${plan.port}/` : null;
      if (url && (await listening(url)))
        throw new Error(`Port ${plan.port} is already in use. Stop the other server and retry.`);
      if (run !== this.generation) return;
      state.output = "";
      if (this.installed !== dependencies) {
        state.phase = "installing";
        for (const command of plan.setup) {
          const code = await this.child.run(target.root, command, (s) => this.append(run, s));
          if (run !== this.generation) return;
          if (code !== 0) throw new Error("Project setup failed. Check the output and retry.");
        }
        this.installed = dependencies;
      }
      const cwd = await inside(target.root, plan.cwd);
      if (run !== this.generation) return;
      state.phase = "starting";
      let log = "";
      void this.child
        .run(cwd, plan.command, (s) => {
          this.append(run, s);
          log = (log + s).slice(-4096);
        })
        .then(
          (code) => {
            if (run === this.generation) this.failed(`The app exited (code ${code ?? "unknown"}).`);
          },
          (error) => {
            if (run === this.generation) this.failed(errorMessage(error));
          },
        );
      void this.waitForApp(run, () => localUrl(log) ?? url);
    } catch (e) {
      if (run === this.generation) this.failed(errorMessage(e));
    }
  }
  private append(run: number, text: string) {
    if (run === this.generation) this.state.output = (this.state.output + text).slice(-8192);
  }
  private async waitForApp(run: number, url: () => string | null) {
    const started = Date.now();
    while (this.generation === run) {
      const candidate = url();
      if (candidate && (await listening(candidate))) {
        if (run !== this.generation) return;
        this.state.url = candidate;
        this.state.phase = "running";
        return;
      }
      if (run !== this.generation) return;
      if (Date.now() - started > 30_000) this.state.phase = "running";
      await new Promise<void>((resolve) => setTimeout(resolve, 750).unref());
    }
  }
}

export class FactoryPreviews {
  private readonly previews = new Map<string, Preview>();
  constructor(
    private readonly projects: Pick<ProjectService, "get">,
    private readonly checkout: Checkout,
  ) {}
  private get(id: string) {
    const found = this.previews.get(id);
    if (found) return found;
    const preview = new Preview(this.checkout, () => this.projects.get(id));
    this.previews.set(id, preview);
    return preview;
  }
  status(id: string) {
    return this.previews.get(id)?.state ?? initial(this.projects.get(id));
  }
  async act(id: string, req: PreviewAction) {
    const preview = this.get(id);
    await preview.act(req);
    return preview.state;
  }
  merged(id: string) {
    this.get(id).sync(true);
  }
  async close() {
    await Promise.all([...this.previews.values()].map((p) => p.close()));
  }
}
