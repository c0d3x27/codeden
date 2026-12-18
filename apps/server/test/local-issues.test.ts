import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Database, openDatabase } from "../src/db/client";
import { EventStore } from "../src/events/store";
import { runTool } from "../src/services/exec";
import { LocalIssues } from "../src/services/factory/local-issues";
import { ProjectService } from "../src/services/projects/project-service";
import { sampleSession } from "./helpers";
import { removeTree } from "./support/remove-tree";

let dir: string;
let database: Database;
let store: EventStore;
let projects: ProjectService;
let issues: LocalIssues;

function open(): void {
  database = openDatabase(join(dir, "codeden.db"));
  store = new EventStore(database.db);
  projects = new ProjectService({
    db: database.db,
    store,
    exec: runTool,
    projectsDir: join(dir, "clones"),
  });
  issues = new LocalIssues(database.db, store);
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "codeden-local-issues-"));
  open();
});

afterEach(async () => {
  database.close();
  await removeTree(dir);
});

async function project(name: string, git = true): Promise<string> {
  const path = join(dir, name);
  mkdirSync(path);
  const created = await projects.create({ source: { type: git ? "init" : "local", path } });
  return created.project.id;
}

const owner = { kind: "owner" } as const;
const draft = { title: "Build a feature", body: "Without GitHub", labels: ["factory"] };

describe("local issue ledger", () => {
  it("persists numbered issues, labels, state and comments across a database restart", async () => {
    const id = await project("one");
    const first = issues.create(id, draft, owner);
    const second = issues.create(id, draft, owner);
    expect([first.ref.number, second.ref.number]).toEqual([1, 2]);
    const closed = issues.update(first.ref, { state: "closed", labels: ["done", "done"] }, owner);
    const comment = issues.comment(first.ref, "Reviewed locally", owner);
    database.close();
    open();
    expect(issues.list(id)).toEqual([closed, second]);
    expect(issues.get(first.ref).labels).toEqual(["done"]);
    expect(issues.comments(first.ref)).toEqual([comment]);
    expect(issues.create(id, draft, owner).ref.number).toBe(3);
  });

  it("isolates issue numbers and agent authors by project", async () => {
    const a = await project("a");
    const b = await project("b");
    const one = issues.create(a, draft, owner);
    const two = issues.create(b, draft, owner);
    expect(one.ref.number).toBe(two.ref.number);
    expect(issues.list(a)).toEqual([one]);
    expect(issues.list(b)).toEqual([two]);
    const session = { ...sampleSession, projectId: a, scope: { projectId: a } };
    store.append([{ type: "session.created", sessionId: session.id, payload: { session } }]);
    const actor = { kind: "session", sessionId: session.id } as const;
    expect(issues.comment(one.ref, "Agent evidence", actor).author).toEqual(actor);
    expect(() => issues.comment(two.ref, "Wrong project", actor)).toThrow();
    expect(issues.comments(two.ref)).toEqual([]);
  });

  it("persists only server-authorized PM provenance and revokes it on agent updates", async () => {
    const id = await project("pm-request");
    const pm = {
      ...sampleSession,
      id: "pm",
      role: "pm" as const,
      projectId: id,
      scope: { projectId: id },
    };
    const agent = { ...pm, id: "agent", role: "agent" as const };
    store.append([
      { type: "session.created", sessionId: pm.id, payload: { session: pm } },
      { type: "session.created", sessionId: agent.id, payload: { session: agent } },
    ]);
    const actor = { kind: "session", sessionId: pm.id } as const;
    const forged = { ...draft, ownerRequested: true };
    expect(issues.create(id, forged, actor).ownerRequested).toBeUndefined();
    expect(() => issues.createForOwnerRequest(id, draft, agent.id)).toThrow();
    const trusted = issues.createForOwnerRequest(id, draft, pm.id);
    expect(trusted.author).toEqual(actor);
    expect(trusted.ownerRequested).toBe(true);
    database.close();
    open();
    expect(issues.get(trusted.ref).ownerRequested).toBe(true);
    expect(issues.update(trusted.ref, { body: "Owner edited" }, owner).ownerRequested).toBe(true);
    expect(
      issues.update(trusted.ref, { body: "Session edited" }, actor).ownerRequested,
    ).toBeUndefined();
  });

  it("refuses plain folders and archived project mutations", async () => {
    const plain = await project("plain", false);
    expect(() => issues.create(plain, draft, owner)).toThrow();
    const id = await project("archived");
    const issue = issues.create(id, draft, owner);
    projects.archive(id);
    expect(issues.get(issue.ref)).toEqual(issue);
    expect(() => issues.update(issue.ref, { state: "closed" }, owner)).toThrow();
    expect(() => issues.create(id, draft, owner)).toThrow();
  });
});
