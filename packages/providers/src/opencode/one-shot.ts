import { tmpdir } from "node:os";
import type { ResolvedCommand } from "../util/exec";
import { explicitModel } from "../util/model";
import { type OneShotRequest, oneShotSignal, type UtilityModel } from "../utility";
import type { OpenCodeClient } from "./client";
import { modelRef } from "./config";
import { cheapUtilityModel } from "./models";
import type { OcModelRef, OcPermissionRule } from "./protocol";
import { type CatalogPolling, readProviderCatalog } from "./ready";
import { OpenCodeServer } from "./server";

/** Empty string = no model chosen in Settings: a cheap one is picked (`cheapUtilityModel`). */
export const OPENCODE_UTILITY_MODEL = "";

/** How long deleting the temporary session may take once the answer is in (or abandoned). */
const CLEANUP_TIMEOUT_MS = 5_000;

/** The utility session may use no tool at all: it only writes text. */
const NO_TOOLS: readonly OcPermissionRule[] = [
  "*",
  "edit",
  "shell",
  "external_directory",
  "webfetch",
].map((action) => ({ action, resource: "*", effect: "deny" as const }));

/**
 * One-shot OpenCode call for the utility model (§7.4). A short-lived private server opens a
 * temporary session on the exact model (every tool denied), asks `POST /api/session/:id/generate`
 * for transient text, which records nothing in the session, and deletes the session again.
 * OpenCode's sessionless `/api/experimental/generate/text` is not used: it only knows the
 * server's base providers, so models of providers defined in the user's config (local
 * endpoints) fail there with ModelNotFoundError. The endpoint takes no system prompt, so
 * `system` goes in front of the prompt. With no model chosen in Settings, the cheapest model
 * from the default model's provider is used, or the catalog's known default if no prices are
 * listed. No model, or a session on any other model, fails the call: nothing falls back.
 */
export class OpenCodeUtilityModel implements UtilityModel {
  readonly providerId = "opencode";
  readonly defaultModel = OPENCODE_UTILITY_MODEL;

  constructor(
    private readonly resolveExecutable: () => ResolvedCommand | undefined,
    /** How the model lists are polled for the cheap model (tests shorten it). */
    private readonly catalog: CatalogPolling = {},
  ) {}

  async runOneShot(request: OneShotRequest): Promise<string> {
    const exe = this.resolveExecutable();
    if (!exe) throw new Error("OpenCode is not installed");
    const { signal, dispose } = oneShotSignal(request);
    let server: OpenCodeServer | undefined;
    let sessionId: string | undefined;
    try {
      // The server is not tied to `signal`: an aborted call still deletes its session first.
      server = await startServer(exe, signal, request.timeoutMs);
      const model = explicitModel(request.model)
        ? modelRef(request.model)
        : await cheapModel(server.client, signal, this.catalog);
      if (!model) throw new Error("OpenCode has no utility model to run");
      // Not aborted midway (the client's own timeout bounds it): a session that was created
      // must be known, so it can be deleted.
      const session = await server.client.post<{ data?: { id?: string; model?: OcModelRef } }>(
        "/api/session",
        { location: { directory: tmpdir() }, permissions: NO_TOOLS, model },
      );
      sessionId = session?.data?.id;
      if (!sessionId) throw new Error("OpenCode did not open a utility session");
      signal.throwIfAborted();
      const got = session.data?.model;
      if (got?.providerID !== model.providerID || got?.id !== model.id) {
        const name = got ? `${got.providerID}/${got.id}` : "no model";
        throw new Error(
          `OpenCode opened the utility session on ${name}, not ${model.providerID}/${model.id}`,
        );
      }
      const prompt = request.system
        ? `${request.system.trim()}\n\n---\n\n${request.prompt}`
        : request.prompt;
      const res = await server.client.post<{ data?: { text?: string } }>(
        `/api/session/${encodeURIComponent(sessionId)}/generate`,
        { prompt },
        signal,
      );
      return (res?.data?.text ?? "").trim();
    } catch (error) {
      if (signal.aborted) {
        throw signal.reason instanceof Error ? signal.reason : new Error("Aborted");
      }
      throw error;
    } finally {
      dispose();
      if (server && sessionId) await deleteSession(server.client, sessionId);
      await server?.close();
    }
  }
}

/** Start the server; aborting during start-up stops it, aborting later leaves closing to us. */
async function startServer(
  exe: ResolvedCommand,
  signal: AbortSignal,
  timeoutMs = 60_000,
): Promise<OpenCodeServer> {
  const startup = new AbortController();
  const onAbort = () => startup.abort(signal.reason);
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    const server = await OpenCodeServer.start(exe, {
      cwd: tmpdir(),
      signal: startup.signal,
      // The generation is bounded by `signal`, not by the client's per-request default.
      requestTimeoutMs: timeoutMs + CLEANUP_TIMEOUT_MS,
    });
    if (signal.aborted) {
      await server.close();
      throw signal.reason instanceof Error ? signal.reason : new Error("Aborted");
    }
    return server;
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

/** Delete the temporary session, so utility calls never pile up in OpenCode's history. */
async function deleteSession(client: OpenCodeClient, sessionId: string): Promise<void> {
  try {
    await client.request(
      "DELETE",
      `/api/session/${encodeURIComponent(sessionId)}`,
      undefined,
      AbortSignal.timeout(CLEANUP_TIMEOUT_MS),
    );
  } catch (error) {
    console.warn(
      `[codeden] OpenCode utility session ${sessionId} was not deleted: ${(error as Error).message}`,
    );
  }
}

/** The cheap utility model, the known default, or undefined when neither can be chosen. */
async function cheapModel(
  client: OpenCodeClient,
  signal: AbortSignal,
  polling: CatalogPolling,
): Promise<OcModelRef | undefined> {
  try {
    // The lists load asynchronously after the server prints its URL (#651): read them the
    // same settling way the picker probe does, so utility jobs keep their cheap model.
    const catalog = await readProviderCatalog(client, signal, polling);
    const cheap = cheapUtilityModel(catalog.models, catalog.defaultModel);
    if (cheap) return cheap;
    // With no listed prices, keep the catalog's known default (DESIGN §7.4), but
    // still require an exact model before opening the temporary session.
    const fallback = catalog.defaultModel;
    if (
      !fallback?.providerID ||
      !fallback.id ||
      fallback.enabled === false ||
      fallback.status === "deprecated"
    ) {
      return undefined;
    }
    return { providerID: fallback.providerID, id: fallback.id };
  } catch (error) {
    if (signal.aborted) throw error;
    return undefined;
  }
}
