import { createReadStream, statSync } from "node:fs";
import { Readable } from "node:stream";
import {
  attachmentLimitBytes,
  CliUpdateRequest,
  FileReadQuery,
  FileWriteRequest,
  FsCreateDirectoryRequest,
  HideProviderHistoryRequest,
  type HideProviderHistoryResponse,
  LoginToolId,
  ProjectModelsQuery,
  type ProjectModelsResponse,
  type ProviderHistoryResponse,
  type RefreshModelsResponse,
  SecretKey,
  type SecretsStatus,
  SetSecretRequest,
} from "@codeden/contracts";
import { Hono } from "hono";
import { z } from "zod";
import type { AppServices } from "../services/container";
import { badRequest } from "../services/errors";
import { createDirectory, listDirectories } from "../services/files/fs-browser";
import { projectProviderModels } from "../services/providers/project-models";
import { refreshProviderModels } from "../services/runner-port";
import { contentDisposition } from "./content-disposition";
import { jsonBody, queryOf } from "./validate";

/** `/api/setup`: first-run detection, login commands, Claude Code support, completion (§14). */
export function setupRoutes(s: AppServices) {
  return new Hono()
    .get(
      "/cli-updates",
      queryOf(z.object({ refresh: z.enum(["1", "true"]).optional() })),
      async (c) => c.json(await s.cliUpdates.status(c.req.valid("query").refresh !== undefined)),
    )
    .post("/cli-updates", jsonBody(CliUpdateRequest), async (c) =>
      c.json(await s.cliUpdates.install(c.req.valid("json"))),
    )
    .get("/status", queryOf(z.object({ refresh: z.enum(["1", "true"]).optional() })), async (c) =>
      c.json(await s.setup.status({ refresh: c.req.valid("query").refresh !== undefined })),
    )
    .post("/login/:tool", (c) => {
      const tool = LoginToolId.safeParse(c.req.param("tool"));
      if (!tool.success) throw badRequest("Unknown tool", "unknown_tool");
      return c.json(s.setup.loginCommand(tool.data));
    })
    .get("/claude-sdk", (c) => c.json(s.claudeSdk.status()))
    .post("/claude-sdk/install", (c) => c.json(s.claudeSdk.install()))
    .post("/complete", (c) => {
      const setupCompleted = s.setup.complete();
      // Other tabs and fresh snapshots learn about it like any other settings change.
      s.store.append([
        { type: "settings.updated", sessionId: null, payload: { settings: s.settings.get() } },
      ]);
      return c.json({ setupCompleted });
    });
}

/**
 * `/api/providers`: the runner's providers. Their model lists arrive with the runner status;
 * `models?projectId=` is one provider's list for a project, with the project's own config
 * (#643). `history` finds and hides CodeDen's conversations in a provider's own apps.
 */
export function providerRoutes(s: AppServices) {
  return new Hono()
    .post("/:id/refresh-models", async (c) => {
      const body: RefreshModelsResponse = await refreshProviderModels(s.runner, c.req.param("id"));
      return c.json(body);
    })
    .get("/:id/models", queryOf(ProjectModelsQuery), async (c) => {
      const query = c.req.valid("query");
      const body: ProjectModelsResponse = await projectProviderModels(
        s.runner,
        s.projects.get(query.projectId),
        c.req.param("id"),
        query.refresh !== undefined,
      );
      return c.json(body);
    })
    .get("/:id/history", async (c) => {
      const body: ProviderHistoryResponse = await s.providerHistory.preview(c.req.param("id"));
      return c.json(body);
    })
    .post("/:id/history/hide", jsonBody(HideProviderHistoryRequest), async (c) => {
      const body: HideProviderHistoryResponse = await s.providerHistory.hide(
        c.req.param("id"),
        c.req.valid("json"),
      );
      return c.json(body);
    });
}

/** `/api/fs` (folder picker) and `/api/files` (config editors). */
export function fileRoutes(s: AppServices) {
  return new Hono()
    .get(
      "/fs/list",
      queryOf(
        z.object({ path: z.string().optional(), showHidden: z.enum(["1", "true"]).optional() }),
      ),
      (c) => {
        const q = c.req.valid("query");
        return c.json(
          listDirectories(q.path, { showHidden: q.showHidden !== undefined, home: s.userHome }),
        );
      },
    )
    .post("/fs/mkdir", jsonBody(FsCreateDirectoryRequest), (c) =>
      c.json(createDirectory(c.req.valid("json"), s.paths.home)),
    )
    .get("/files", queryOf(FileReadQuery), (c) => c.json(s.configFiles.read(c.req.valid("query"))))
    .put("/files", jsonBody(FileWriteRequest), (c) =>
      c.json(s.configFiles.write(c.req.valid("json"))),
    );
}

/**
 * What `POST /api/artifacts/uploads` takes in its query: the file's name, and the media type the
 * browser knows for it (its `content-type` header otherwise).
 */
const UploadQuery = z.object({
  name: z.string().trim().min(1).max(1024),
  mediaType: z.string().trim().min(1).max(255).optional(),
});

/**
 * `/api/artifacts`: list and serve stored files safely, and receive the files attached in the
 * app (`POST /uploads`: the raw bytes as the body, streamed to disk up to the
 * `attachments.maxFileMb` limit, answered with the id a message names them by).
 */
export function artifactRoutes(s: AppServices) {
  return new Hono()
    .post("/uploads", queryOf(UploadQuery), async (c) => {
      const { name, mediaType } = c.req.valid("query");
      const body = c.req.raw.body;
      if (!body) throw badRequest("The upload has no body", "upload_failed");
      const length = Number(c.req.header("content-length"));
      const mb = s.settings.get().attachments.maxFileMb;
      const upload = await s.uploads.receive(
        Readable.fromWeb(body as Parameters<typeof Readable.fromWeb>[0]),
        {
          name,
          mediaType:
            mediaType ??
            c.req.header("content-type")?.split(";")[0]?.trim() ??
            "application/octet-stream",
          ...(Number.isFinite(length) && length >= 0 ? { declaredBytes: length } : {}),
        },
        { bytes: attachmentLimitBytes(mb), mb },
      );
      return c.json(upload);
    })
    .get(
      "/",
      queryOf(z.object({ sessionId: z.string().optional(), projectId: z.string().optional() })),
      (c) => c.json(s.artifacts.list(c.req.valid("query"))),
    )
    .get("/:id/meta", (c) => c.json(s.artifacts.get(c.req.param("id"))))
    .get("/:id", (c) => {
      const artifact = s.artifacts.get(c.req.param("id"));
      const file = s.artifacts.filePath(artifact);
      const size = statSync(file).size;
      const inline = /^image\/(png|jpeg|gif|webp)$/.test(artifact.mediaType);
      const stream = Readable.toWeb(createReadStream(file)) as ReadableStream;
      return c.body(stream, 200, {
        "content-type": inline ? artifact.mediaType : "application/octet-stream",
        "content-length": String(size),
        "content-disposition": contentDisposition(inline ? "inline" : "attachment", artifact.name),
        "x-content-type-options": "nosniff",
        "content-security-policy": "default-src 'none'; sandbox",
        "cache-control": "private, max-age=31536000, immutable",
      });
    });
}

/** `/api/secrets`: which keychain secrets are set; set and delete. Values are never returned. */
export function secretRoutes(s: AppServices) {
  const keyParam = (raw: string) => {
    const key = SecretKey.safeParse(raw);
    if (!key.success) throw badRequest("Unknown secret", "unknown_secret");
    return key.data;
  };
  return new Hono()
    .get("/", async (c) => {
      const keys = await Promise.all(
        SecretKey.options.map(async (key) => ({ key, set: (await s.secrets.get(key)) !== null })),
      );
      const body: SecretsStatus = { backend: s.secrets.backend, keys };
      return c.json(body);
    })
    .put("/:key", jsonBody(SetSecretRequest), async (c) => {
      await s.secrets.set(keyParam(c.req.param("key")), c.req.valid("json").value);
      s.images.invalidate();
      return c.json({ ok: true as const });
    })
    .delete("/:key", async (c) => {
      await s.secrets.delete(keyParam(c.req.param("key")));
      s.images.invalidate();
      return c.json({ ok: true as const });
    });
}
