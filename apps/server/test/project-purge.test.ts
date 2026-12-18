import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  agentEventToNewEvent,
  type Project,
  type Session,
  TranscriptSearchQuery,
} from "@codeden/contracts";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Database, openDatabase } from "../src/db/client";
import * as schema from "../src/db/schema";
import { EventStore } from "../src/events/store";
import { ensureHome } from "../src/paths";
import { ArtifactService } from "../src/services/artifacts";
import { runTool } from "../src/services/exec";
import { LocalForge } from "../src/services/factory/local-forge";
import { ProjectNotes } from "../src/services/orchestration/notes";
import { ProjectPurgeService } from "../src/services/projects/project-purge";
import { ProjectService } from "../src/services/projects/project-service";
import type { RunnerPort } from "../src/services/runner-port";
import { searchTranscripts } from "../src/services/search/search";
import { sampleSession } from "./helpers";
import { removeTree } from "./support/remove-tree";

let dir: string;
let database: Database;
let store: EventStore;
let projects: ProjectService;
let service: ProjectPurgeService;
let artifacts: ArtifactService;

function setup() {
  const paths = ensureHome(join(dir, "home"));
  store = new EventStore(database.db);
  projects = new ProjectService({
    db: database.db,
    store,
    exec: runTool,
    projectsDir: join(dir, "clones"),
    dataHome: paths.home,
  });
  const runner = { isConnected: () => false } as RunnerPort;
  service = new ProjectPurgeService({
    db: database.db,
    store,
    projects,
    paths,
    exec: runTool,
    runner,
    forge: new LocalForge(database.db, store, runTool, runner),
  });
  artifacts = new ArtifactService(database.db, store, paths.artifacts);
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "codeden-purge-"));
  database = openDatabase(join(dir, "codeden.db"));
  setup();
});
afterEach(async () => {
  database.close();
  await removeTree(dir);
});

async function create(name: string) {
  const path = join(dir, name);
  mkdirSync(path);
  writeFileSync(join(path, "source.txt"), name);
  return (await projects.create({ source: { type: "local", path } })).project;
}

function transcript(project: Project, id: string, marker: string) {
  const session: Session = {
    ...sampleSession,
    id,
    projectId: project.id,
    scope: { projectId: project.id },
    cwd: project.path,
  };
  store.append([
    { type: "session.created", sessionId: id, payload: { session } },
    agentEventToNewEvent(id, { type: "thread.started", thread: { id: "t1" } }),
    agentEventToNewEvent(id, { type: "turn.started", threadId: "t1", turnId: "u1" }),
    agentEventToNewEvent(id, {
      type: "item.completed",
      threadId: "t1",
      turnId: "u1",
      item: { id: "i1", kind: "assistant_message", status: "completed", text: marker },
    }),
    agentEventToNewEvent(id, { type: "turn.completed", threadId: "t1", turnId: "u1" }),
    {
      type: "session.updated",
      sessionId: id,
      payload: { session: { ...session, status: "stopped" } },
    },
  ]);
  const artifact = artifacts.save({
    bytes: Buffer.from(marker),
    name: "marker.txt",
    mediaType: "text/plain",
    kind: "file",
    projectId: project.id,
    sessionId: id,
  });
  return { session, artifact };
}

const search = (q: string) =>
  searchTranscripts(database.db, TranscriptSearchQuery.parse({ q })).hits.map((h) => h.sessionId);

describe("permanent project purge", () => {
  it("erases owned data and search, preserves unrelated work, and rejects late events after restart", async () => {
    const target = await create("purge-me");
    const keep = await create("keep-me");
    store.append([
      {
        type: "project.notes.updated",
        sessionId: null,
        payload: { projectId: target.id, content: "private target notes" },
      },
      {
        type: "project.notes.updated",
        sessionId: null,
        payload: { projectId: keep.id, content: "unrelated notes" },
      },
    ]);
    const a = transcript(target, "target-session", "purgetargetmarker");
    const b = transcript(keep, "keep-session", "keepothermarker");
    expect(search("purgetargetmarker")).toEqual([a.session.id]);
    expect(search("keepothermarker")).toEqual([b.session.id]);
    const preview = await service.preview(target.id);
    expect(preview.blockers).toEqual([]);
    expect(preview.sessions).toBe(1);
    expect(preview.artifacts).toBe(1);
    expect(existsSync(target.path)).toBe(true);
    await expect(
      service.execute(target.id, {
        confirmation: "wrong",
        fingerprint: preview.fingerprint,
        processesStopped: true,
      }),
    ).rejects.toThrow();
    expect(existsSync(target.path)).toBe(true);
    writeFileSync(join(target.path, "new.txt"), "changed");
    await expect(
      service.execute(target.id, {
        confirmation: preview.confirmation,
        fingerprint: preview.fingerprint,
        processesStopped: true,
      }),
    ).rejects.toThrow();
    const current = await service.preview(target.id);
    await service.execute(target.id, {
      confirmation: current.confirmation,
      fingerprint: current.fingerprint,
      processesStopped: true,
    });
    expect(existsSync(target.path)).toBe(false);
    expect(existsSync(artifacts.filePath(a.artifact))).toBe(false);
    expect(existsSync(artifacts.filePath(b.artifact))).toBe(true);
    expect(existsSync(keep.path)).toBe(true);
    expect(search("purgetargetmarker")).toEqual([]);
    expect(search("keepothermarker")).toEqual([b.session.id]);
    expect(
      database.db.select().from(schema.sessions).where(eq(schema.sessions.id, a.session.id)).all(),
    ).toEqual([]);
    expect(
      database.db
        .select()
        .from(schema.events)
        .where(eq(schema.events.sessionId, a.session.id))
        .all(),
    ).toEqual([]);
    expect(
      database.db
        .select()
        .from(schema.events)
        .where(eq(schema.events.type, "project.notes.updated"))
        .all()
        .map((row) => row.payload),
    ).toEqual([{ projectId: keep.id, content: "unrelated notes" }]);
    expect(store.purgeRecord(target.id)?.state).toBe("complete");
    expect(store.purgeRecord(target.id)?.targets).toBeUndefined();
    database.close();
    database = openDatabase(join(dir, "codeden.db"));
    setup();
    expect(
      store.append([
        { type: "project.updated", sessionId: null, payload: { project: target } },
        {
          type: "project.notes.updated",
          sessionId: null,
          payload: { projectId: target.id, content: "late target notes" },
        },
        { type: "session.updated", sessionId: a.session.id, payload: { session: a.session } },
        agentEventToNewEvent(a.session.id, { type: "thread.started", thread: { id: "late" } }),
      ]),
    ).toEqual([]);
    expect(
      store.appendSteps([
        () => [{ type: "project.updated", sessionId: null, payload: { project: target } }],
        () => [
          { type: "session.updated", sessionId: a.session.id, payload: { session: a.session } },
        ],
      ]),
    ).toEqual([]);
    expect(() => projects.get(target.id)).toThrow();
    expect(search("keepothermarker")).toEqual([b.session.id]);
    const fresh = await create("purge-me");
    expect(fresh.id).not.toBe(target.id);
  });

  it("keeps native factory notes outside the checkout and preserves legacy notes", async () => {
    const target = await create("native-notes");
    const project = { ...target, isGitRepo: true, autonomyMode: "software_factory" as const };
    store.append([{ type: "project.updated", sessionId: null, payload: { project } }]);
    mkdirSync(join(target.path, ".codeden"));
    const path = join(target.path, ".codeden", "notes.md");
    writeFileSync(path, "Legacy notes\n");
    const notes = new ProjectNotes(projects, database.db, store);
    expect(notes.read(target.id)).toBe("Legacy notes\n");
    expect(notes.write(target.id, "New memory", "append")).toBe("Legacy notes\n\nNew memory\n");
    expect(readFileSync(path, "utf8")).toBe("Legacy notes\n");
    database.close();
    database = openDatabase(join(dir, "codeden.db"));
    setup();
    store.append([
      {
        type: "project.updated",
        sessionId: null,
        payload: { project: { ...project, autonomyMode: "assisted" } },
      },
    ]);
    const reopened = new ProjectNotes(projects, database.db, store);
    expect(reopened.read(target.id)).toBe("Legacy notes\n\nNew memory\n");
    reopened.write(target.id, "Updated memory", "replace");
    expect(readFileSync(path, "utf8")).toBe("Legacy notes\n");
    expect(reopened.read(target.id)).toBe("Updated memory\n");
  });

  it("fences an interrupted purge and refuses to delete a replacement folder", async () => {
    const target = await create("pending");
    const preview = await service.preview(target.id);
    expect(preview.blockers).toEqual([]);
    store.append([
      { type: "project.archived", sessionId: null, payload: { projectId: target.id } },
      {
        type: "project.purge.updated",
        sessionId: null,
        payload: {
          purge: {
            projectId: target.id,
            sessionIds: [],
            automationIds: [],
            noticeIds: [],
            runnerIds: [],
            state: "pending",
            targets: preview.targets,
          },
        },
      },
    ]);
    renameSync(target.path, join(dir, "original"));
    mkdirSync(target.path);
    writeFileSync(join(target.path, "new-owner.txt"), "preserve");
    const retry = await service.preview(target.id);
    expect(retry.pending).toBe(true);
    expect(retry.blockers.join(" ")).toContain("replaced filesystem target");
    await expect(
      service.execute(target.id, {
        confirmation: retry.confirmation,
        fingerprint: retry.fingerprint,
        processesStopped: true,
      }),
    ).rejects.toThrow();
    await expect(
      projects.create({ source: { type: "local", path: target.path } }),
    ).rejects.toThrow();
    expect(existsSync(join(target.path, "new-owner.txt"))).toBe(true);
    expect(existsSync(join(dir, "original", "source.txt"))).toBe(true);
  });

  it("refuses a live session and an unrelated external worktree", async () => {
    const target = await create("unsafe");
    const keep = await create("unrelated");
    const session = {
      ...sampleSession,
      id: "blocked",
      projectId: target.id,
      scope: { projectId: target.id },
      cwd: target.path,
      worktreePath: keep.path,
      status: "running" as const,
    };
    store.append([{ type: "session.created", sessionId: session.id, payload: { session } }]);
    const preview = await service.preview(target.id);
    expect(preview.blockers.join(" ")).toContain("Stop every project session");
    expect(preview.blockers.join(" ")).toContain("external, shared");
    expect(existsSync(keep.path)).toBe(true);
  });
});
