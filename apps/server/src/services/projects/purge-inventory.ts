import { createHash } from "node:crypto";
import { readdirSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import {
  isActiveSession,
  isFactoryMode,
  ProjectPurgePreview,
  type ProjectPurgeScope,
  type ProjectPurgeTarget,
  SessionStatus,
} from "@codeden/contracts";
import type { Db } from "../../db/client";
import * as schema from "../../db/schema";
import { filterPurgedEvent } from "../../events/purge-scope";
import type { EventStore } from "../../events/store";
import type { HomePaths } from "../../paths";
import { conflict, errorMessage } from "../errors";
import type { Exec } from "../exec";
import type { LocalForge } from "../factory/local-forge";
import { localGit } from "../factory/local-revision";
import { isInside } from "../files/path-guard";
import type { RunnerPort } from "../runner-port";
import { inspectProjectFolder } from "./delete-project-folder";
import type { ProjectService } from "./project-service";
import { inspectPurgeTarget, statIfPresent } from "./purge-files";

export interface PurgeDeps {
  db: Db;
  store: EventStore;
  projects: ProjectService;
  paths: HomePaths;
  exec: Exec;
  runner: RunnerPort;
  forge: LocalForge;
}

const sorted = (values: string[]) => [...new Set(values)].sort();
const safeId = (id: string) => /^[a-zA-Z0-9_-]+$/.test(id);
const sessionShort = (id: string) => {
  const cleaned = id.toLowerCase().replace(/[^a-z0-9]/g, "");
  return cleaned.length >= 4
    ? cleaned.slice(0, 8)
    : createHash("sha256").update(id).digest("hex").slice(0, 8);
};
const overlap = (a: string, b: string) => isInside(a, b) || isInside(b, a);

export function projectTrash(paths: HomePaths, slug: string): string[] {
  const root = join(paths.worktrees, ".trash");
  const stat = statIfPresent(root);
  if (!stat) return [];
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw conflict("Worktree trash directory is unsafe", "project_purge_unsafe");
  }
  return readdirSync(root).filter((name) => {
    const match = /^(.+)-([a-z0-9]{4,8})-([a-z0-9]{8,})$/.exec(name);
    return match?.[1] === slug;
  });
}

/** Read-only inventory. Git is inspected before the synchronous database/filesystem snapshot. */
export async function purgeInventory(deps: PurgeDeps, id: string) {
  const { db, projects, paths, forge, store } = deps;
  const before = projects.get(id);
  const git =
    before.kind === "local" && before.isGitRepo && statIfPresent(before.path)
      ? await localGit(deps.exec, before.path, ["worktree", "list", "--porcelain", "-z"])
      : null;
  const project = projects.get(id);
  if (JSON.stringify(project) !== JSON.stringify(before)) {
    throw conflict("Project changed while preparing purge", "project_purge_stale");
  }
  const prior = store.purgeRecord(id);
  const blockers: string[] = [];
  if (project.kind !== "local" || project.execution.backend !== "local") {
    blockers.push("Permanent purge is limited to native local projects");
  }
  if (!project.archivedAt && isFactoryMode(project.autonomyMode) && !project.killSwitch) {
    blockers.push("Stop the factory before purging");
  }
  if (prior?.state === "complete") blockers.push("The project has already been purged");

  const rows = db.select().from(schema.sessions).all();
  const own = rows.filter((s) => s.projectId === id);
  const ids = sorted(own.map((s) => s.id));
  const belongs = (sid: string | null) => sid !== null && ids.includes(sid);
  if (
    own.length >= 1000 ||
    own.some((s) => {
      const status = SessionStatus.parse(s.status);
      return isActiveSession({ status }) || status === "idle";
    })
  )
    blockers.push("Stop every project session, including idle provider processes");
  if (rows.some((s) => s.projectId !== id && belongs(s.parentSessionId))) {
    blockers.push("Another project has a session linked to this project");
  }
  if (
    db
      .select()
      .from(schema.queuedMessages)
      .all()
      .some((m) => belongs(m.sessionId))
  ) {
    blockers.push("Clear queued messages before purging");
  }
  const runs = db.select().from(schema.automationRuns).all();
  if (
    runs.some(
      (run) =>
        (run.projectId === id || belongs(run.sessionId)) &&
        (run.status === "running" || run.status === "queued"),
    )
  ) {
    blockers.push("Stop outstanding automation runs");
  }
  if (
    db
      .select()
      .from(schema.runners)
      .all()
      .some((runner) => runner.projectId === id || belongs(runner.sessionId))
  )
    blockers.push("This project has remote runner history; local purge is unavailable");
  if (
    project.kind === "local" &&
    project.isGitRepo &&
    (forge.checks.hasUnfinished(id) ||
      forge.merges.history(id).some((a) => a.state === "prepared" || a.state === "uncertain"))
  )
    blockers.push("Reconcile interrupted local checks and merges first");

  const ledger = db.select().from(schema.events).all();
  const automationRows = db.select().from(schema.automations).all();
  const histories = new Map<string, Set<string>>();
  const notices = db
    .select()
    .from(schema.notices)
    .all()
    .filter((n) => n.projectId === id || belongs(n.sessionId))
    .map((n) => n.id);
  for (const e of ledger) {
    if (e.type === "automation.saved") {
      const a = (e.payload as { automation?: { id: string; target: { projectId?: string } } })
        .automation;
      if (!a) continue;
      const owners = histories.get(a.id) ?? new Set<string>();
      owners.add(a.target.projectId ?? "*");
      histories.set(a.id, owners);
    } else if (e.type === "notice.created") {
      const n = (
        e.payload as { notice?: { id: string; projectId: string | null; sessionId: string | null } }
      ).notice;
      if (n && (n.projectId === id || belongs(n.sessionId))) notices.push(n.id);
    }
  }
  const automationIds = sorted([
    ...automationRows
      .filter((a) => a.target.type === "project" && a.target.projectId === id)
      .map((a) => a.id),
    ...[...histories].filter(([, owners]) => owners.has(id)).map(([aid]) => aid),
  ]);
  if (
    automationIds.some((aid) => (histories.get(aid)?.size ?? 0) > 1) ||
    automationRows.some(
      (a) =>
        automationIds.includes(a.id) && (a.target.type !== "project" || a.target.projectId !== id),
    ) ||
    runs.some(
      (run) =>
        automationIds.includes(run.automationId) && run.projectId !== id && !belongs(run.sessionId),
    )
  ) {
    blockers.push("An automation has shared or reassigned ownership");
  }
  const scope: ProjectPurgeScope = {
    projectId: id,
    sessionIds: ids,
    automationIds,
    noticeIds: sorted(notices),
    runnerIds: [],
  };
  const ledgerOwned = ledger.filter((e) => filterPurgedEvent(e, scope) !== e);

  const artifactRows = db.select().from(schema.artifacts).all();
  const artifacts = artifactRows.filter((a) => a.projectId === id || belongs(a.sessionId));
  const targets: Array<{ target: ProjectPurgeTarget; digest: string }> = [];
  const add = (path: string, kind: ProjectPurgeTarget["kind"], root?: string) => {
    try {
      const found = inspectPurgeTarget(path, kind, root);
      if (found && !targets.some((t) => t.target.path === found.target.path)) targets.push(found);
    } catch (error) {
      blockers.push(errorMessage(error));
    }
  };
  const otherProjects = projects.list({ includeArchived: true }).filter((p) => p.id !== id);
  if (otherProjects.some((p) => overlap(p.path, project.path))) {
    blockers.push("Project folder overlaps another registered project");
  }
  try {
    if (statIfPresent(project.path)) {
      inspectProjectFolder(project.path, projects.folderGuard(id, paths.home));
      add(project.path, "project");
    } else if (!project.archivedAt && !prior) {
      blockers.push("The project folder is missing; archive it before purging remaining data");
    }
  } catch (error) {
    blockers.push(errorMessage(error));
  }

  const managed = join(paths.worktrees, project.slug);
  const worktrees = sorted(
    own.flatMap((s) =>
      s.worktreePath && resolve(s.worktreePath) !== resolve(project.path)
        ? [resolve(s.worktreePath)]
        : [],
    ),
  );
  for (const path of worktrees) {
    try {
      if (!statIfPresent(path)) continue;
      if (
        dirname(path) !== resolve(managed) ||
        !ids.some((sid) => sessionShort(sid) === basename(path)) ||
        otherProjects.some((p) => overlap(p.path, path)) ||
        rows.some(
          (s) =>
            s.projectId !== id &&
            (overlap(s.cwd, path) || (s.worktreePath && overlap(s.worktreePath, path))),
        )
      ) {
        blockers.push("A worktree is external, shared, or not demonstrably project-owned");
        continue;
      }
      add(path, "worktree", paths.worktrees);
    } catch (error) {
      blockers.push(errorMessage(error));
    }
  }
  if (git) {
    if (
      git.code !== 0 ||
      !git.stdout.endsWith("\0") ||
      !statIfPresent(join(project.path, ".git"))?.isDirectory()
    ) {
      blockers.push("Could not verify the primary Git checkout");
    } else {
      const listed = git.stdout
        .split("\0")
        .filter((line) => line.startsWith("worktree "))
        .map((line) => resolve(line.slice(9)));
      if (
        !listed.includes(resolve(project.path)) ||
        listed.some((path) => path !== resolve(project.path) && !worktrees.includes(path))
      ) {
        blockers.push("Git lists worktrees outside the recorded project assignments");
      }
    }
  }
  try {
    const root = statIfPresent(managed);
    if (
      root &&
      (!root.isDirectory() ||
        root.isSymbolicLink() ||
        readdirSync(managed).some((name) => !worktrees.includes(join(resolve(managed), name))))
    ) {
      blockers.push("Unrecorded or linked project worktree storage remains");
    }
    if (projectTrash(paths, project.slug).length) {
      blockers.push("Project worktree trash is not empty; wait for its normal runner cleanup");
    }
  } catch (error) {
    blockers.push(errorMessage(error));
  }
  if (
    targets.some((t) => t.target.kind === "worktree") &&
    (!deps.runner.isConnected() || !statIfPresent(project.path))
  ) {
    blockers.push("Connected home runner and primary checkout are required to remove worktrees");
  }
  for (const sid of ids) {
    if (!safeId(sid) || sid.toLowerCase() === "shared") {
      blockers.push("Invalid session storage identity");
      continue;
    }
    add(join(paths.artifacts, sid), "artifacts", paths.artifacts);
  }
  for (const artifact of artifacts) {
    const path = resolve(paths.artifacts, artifact.path);
    const parts = artifact.path.split(/[\\/]/);
    if (artifact.sessionId) {
      const root = join(paths.artifacts, artifact.sessionId);
      if (
        !belongs(artifact.sessionId) ||
        !safeId(artifact.sessionId) ||
        artifact.sessionId.toLowerCase() === "shared" ||
        !isInside(root, path) ||
        resolve(root) === path ||
        (artifact.projectId !== null && artifact.projectId !== id)
      ) {
        blockers.push("Artifact path does not match owned session storage");
      }
      continue;
    }
    const ownedName =
      safeId(artifact.id) &&
      (parts.length === 2
        ? parts[1] === artifact.id || parts[1]?.startsWith(`${artifact.id}.`)
        : parts.length === 3 && parts[1] === artifact.id);
    if (
      artifact.projectId !== id ||
      parts[0] !== "shared" ||
      !ownedName ||
      !parts.every((part) => part && part !== ".." && part !== ".") ||
      (statIfPresent(path) && !statIfPresent(path)?.isFile())
    ) {
      blockers.push("Shared artifact path does not match its recorded identity");
      continue;
    }
    add(path, "artifacts", paths.artifacts);
  }
  if (
    targets.some(
      (t) =>
        t.target.kind === "artifacts" &&
        artifactRows.some(
          (a) => !artifacts.includes(a) && overlap(t.target.path, resolve(paths.artifacts, a.path)),
        ),
    )
  ) {
    blockers.push("An artifact target overlaps another project's artifact");
  }
  if (targets.some(({ target }) => otherProjects.some((p) => overlap(p.path, target.path)))) {
    blockers.push("A filesystem target overlaps another registered project");
  }
  if (prior?.state === "pending") {
    if (
      JSON.stringify(scope) !==
      JSON.stringify({
        projectId: prior.projectId,
        sessionIds: prior.sessionIds,
        automationIds: prior.automationIds,
        noticeIds: prior.noticeIds,
        runnerIds: prior.runnerIds,
      })
    ) {
      blockers.push("Pending purge ownership changed; inspect manually");
    }
    if (
      targets.some(
        ({ target }) =>
          !prior.targets?.some(
            (old) =>
              old.path === target.path &&
              old.kind === target.kind &&
              old.identity === target.identity,
          ),
      )
    ) {
      blockers.push("A new or replaced filesystem target appeared after purge began");
    }
  }
  targets.sort((a, b) => a.target.path.localeCompare(b.target.path));
  const confirmation = `PURGE ${project.name}`;
  const fingerprint = createHash("sha256")
    .update(
      JSON.stringify([
        project,
        scope,
        targets,
        ledgerOwned.map((e) => e.seq),
        own.map((s) => [s.id, s.updatedAt]),
        artifacts.map((a) => [a.id, a.path]),
      ]),
    )
    .digest("hex");
  const preview = ProjectPurgePreview.parse({
    projectId: id,
    name: project.name,
    path: project.path,
    confirmation,
    fingerprint,
    sessions: ids.length,
    artifacts: artifacts.length,
    automations: automationIds.length,
    events: ledgerOwned.length,
    worktrees: targets.filter((t) => t.target.kind === "worktree").map((t) => t.target.path),
    targets: targets.map((t) => t.target),
    blockers: sorted(blockers),
    pending: prior?.state === "pending",
  });
  return { preview, scope, prior, project };
}
