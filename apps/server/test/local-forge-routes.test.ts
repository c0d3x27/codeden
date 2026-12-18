import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CreateProjectResponse, LocalForgeSnapshot, LocalIssue } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type RunningServer, startServer } from "../src";
import { runTool } from "../src/services/exec";
import { removeTree } from "./support/remove-tree";

const TOKEN = "a".repeat(64);
let home: string;
let server: RunningServer;

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "codeden-forge-routes-"));
  mkdirSync(join(home, "user"));
  server = await startServer({
    port: 0,
    dataDir: join(home, "data"),
    token: TOKEN,
    runner: false,
    secrets: "memory",
    checkSetupOnStart: false,
    userHome: join(home, "user"),
    exec: async (command, args, options) =>
      command === "git"
        ? runTool(command, args, options)
        : {
            code: null,
            stdout: "",
            stderr: "",
            notFound: true,
            timedOut: false,
            path: null,
          },
  });
});

afterEach(async () => {
  await server.close();
  await removeTree(home);
});

async function call(method: string, path: string, body?: unknown) {
  const res = await fetch(`${server.url}/api${path}`, {
    method,
    headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, data: await res.json() };
}

async function project(name: string, type: "init" | "local" = "init") {
  const folder = join(home, "user", name);
  mkdirSync(folder);
  const result = await call("POST", "/projects", { source: { type, path: folder } });
  expect(result.status).toBe(201);
  return `/projects/${CreateProjectResponse.parse(result.data).project.id}`;
}

describe("authenticated local forge API", () => {
  it("creates and updates real local issues, without trusting supplied actor fields", async () => {
    const path = await project("one");
    const other = await project("two");
    const forge = `${path}/local-forge`;
    const created = await call("POST", `${forge}/issues`, {
      title: "Work offline",
      body: "Build this",
      labels: ["feature"],
      author: { kind: "session", sessionId: "spoof" },
    });
    expect(created.status).toBe(201);
    const issue = LocalIssue.parse(created.data);
    expect(issue.ref.number).toBe(1);
    expect(issue.author).toEqual({ kind: "owner" });
    expect(LocalForgeSnapshot.parse((await call("GET", forge)).data).issues).toEqual([issue]);
    expect(
      LocalForgeSnapshot.parse((await call("GET", `${other}/local-forge`)).data).issues,
    ).toEqual([]);
    expect((await call("PATCH", `${other}/local-forge/issues/1`, { title: "Wrong" })).status).toBe(
      404,
    );
    expect(
      (await call("POST", `${forge}/issues/1/comments`, { body: "Reviewed locally" })).status,
    ).toBe(201);
    expect((await call("GET", `${forge}/issues/1/comments`)).data).toMatchObject([
      { body: "Reviewed locally", author: { kind: "owner" } },
    ]);
    expect((await call("PATCH", `${forge}/issues/1`, { state: "closed" })).data).toMatchObject({
      state: "closed",
    });
    expect((await fetch(`${server.url}/api${forge}`)).status).toBe(401);
  });

  it("rejects unauthenticated, cross-project and disabled-preview merge requests", async () => {
    const path = await project("merge");
    const other = await project("other");
    const revision = {
      ref: { backend: "local", projectId: path.split("/").at(-1), number: 1 },
      generation: 1,
      baseSha: "a".repeat(40),
      headSha: "b".repeat(40),
    };
    const merge = `${path}/local-forge/merge`;
    expect((await call("POST", `${other}/local-forge/merge`, revision)).status).toBe(400);
    expect((await call("POST", merge, { ...revision, headSha: "main" })).status).toBe(400);
    expect((await call("POST", merge, revision)).status).toBe(409);
    expect((await fetch(`${server.url}/api${merge}`, { method: "POST" })).status).toBe(401);
  });

  it("requires authentication, explicit confirmation and preview for recovery", async () => {
    const path = await project("recover");
    const merge = `${path}/local-forge/reconcile-merge`;
    const check = `${path}/local-forge/recover-check`;
    const mergeRequest = { attemptId: "merge1", expectedHead: "a".repeat(40), confirmed: true };
    const checkRequest = { runId: "check1", expectedWorktreePath: null, confirmed: true };
    expect((await call("POST", merge, { ...mergeRequest, confirmed: false })).status).toBe(400);
    expect((await call("POST", check, { ...checkRequest, confirmed: false })).status).toBe(400);
    expect((await call("POST", merge, mergeRequest)).status).toBe(409);
    expect((await call("POST", check, checkRequest)).status).toBe(409);
    expect((await fetch(`${server.url}/api${merge}`, { method: "POST" })).status).toBe(401);
    expect((await fetch(`${server.url}/api${check}`, { method: "POST" })).status).toBe(401);
  });

  it("requires owner authentication, confirmation and scope for review retry", async () => {
    const path = await project("review-retry");
    const other = await project("other-review");
    const endpoint = `${path}/local-forge/retry-review`;
    const request = {
      revision: {
        ref: { backend: "local", projectId: path.split("/").at(-1), number: 1 },
        generation: 1,
        baseSha: "a".repeat(40),
        headSha: "b".repeat(40),
      },
      reviewerSessionId: "reviewer",
      confirmed: true,
    };
    expect((await call("POST", endpoint, { ...request, confirmed: false })).status).toBe(400);
    expect((await call("POST", `${other}/local-forge/retry-review`, request)).status).toBe(400);
    expect((await call("POST", endpoint, request)).status).toBe(409);
    expect((await fetch(`${server.url}/api${endpoint}`, { method: "POST" })).status).toBe(401);
  });

  it("rejects plain folders, invalid issue identifiers, and archived writes", async () => {
    const plain = await project("plain", "local");
    expect((await call("GET", `${plain}/local-forge`)).status).toBe(409);
    const path = await project("archive");
    const forge = `${path}/local-forge`;
    expect((await call("POST", `${forge}/issues`, { title: "" })).status).toBe(400);
    expect((await call("GET", `${forge}/issues/1e0/comments`)).status).toBe(400);
    expect((await call("DELETE", path)).status).toBe(200);
    expect(
      (await call("POST", `${forge}/issues`, { title: "No", body: "", labels: [] })).status,
    ).toBe(409);
  });
});
