import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";
import type { LocalEndpointEvidence } from "@codeden/contracts";
import { parseJsonc } from "../util/jsonc";
import { readProjectConfig } from "./project-config";

const MAX_CONFIG_BYTES = 1_000_000;

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function own(value: unknown, key: string): unknown {
  const record = object(value);
  return record && Object.hasOwn(record, key) ? record[key] : undefined;
}

/** A literal loopback address, not a hostname, URL substitution or redirect. */
export function literalLoopbackEndpoint(value: unknown): boolean {
  if (
    typeof value !== "string" ||
    !/^https?:\/\/(?:127\.0\.0\.1|\[::1\])(?::[0-9]+)?(?:\/[^\s]*)?$/.test(value) ||
    /[\\{}]/.test(value)
  ) {
    return false;
  }
  try {
    const url = new URL(value);
    return (
      (url.hostname === "127.0.0.1" || url.hostname === "[::1]") &&
      url.port !== "0" &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash
    );
  } catch {
    return false;
  }
}

const unverified = (reason: LocalEndpointEvidence["reason"]): LocalEndpointEvidence => ({
  state: "unverified",
  reason,
});

/**
 * Read only the explicit owner-selected OpenCode configuration on the runner.
 * Do not discover arbitrary credentials, follow config placeholders or call any
 * endpoint. Project and inline overrides make this initial evidence ambiguous.
 * This intentionally does not claim that OpenCode's effective session config
 * is identical, that a service is listening, or that egress is restricted.
 */
export function inspectLocalOpenCodeEndpoint(
  model: string,
  projectDir: string,
  env: NodeJS.ProcessEnv = process.env,
): LocalEndpointEvidence {
  return readLocalOpenCodeEndpoint(model, projectDir, env).evidence;
}

/** A process-local configuration fingerprint is never included in the runner response. */
export function readLocalOpenCodeEndpoint(
  model: string,
  projectDir: string,
  env: NodeJS.ProcessEnv,
): { evidence: LocalEndpointEvidence; fingerprint?: string } {
  const fail = (reason: LocalEndpointEvidence["reason"]) => ({ evidence: unverified(reason) });
  const variable = (name: string) =>
    process.platform === "win32"
      ? Object.entries(env).find(([key]) => key.toUpperCase() === name)?.[1]
      : env[name];
  const file = variable("OPENCODE_CONFIG");
  if (!file || !isAbsolute(file)) return fail("explicit_config_required");
  if (variable("OPENCODE_CONFIG_CONTENT")?.trim() || variable("OPENCODE_CONFIG_DIR")?.trim()) {
    return fail("config_override");
  }
  const project = readProjectConfig(projectDir);
  if (project.files.length || project.warnings.length) return fail("config_override");

  const slash = model.indexOf("/");
  if (slash <= 0 || slash === model.length - 1) return fail("model_not_configured");
  let config: Record<string, unknown> | undefined;
  let fingerprint: string;
  try {
    const stat = statSync(file);
    if (!stat.isFile() || stat.size > MAX_CONFIG_BYTES) return fail("config_unreadable");
    const contents = readFileSync(file, "utf8");
    if (Buffer.byteLength(contents) > MAX_CONFIG_BYTES) return fail("config_unreadable");
    config = object(parseJsonc(contents));
    fingerprint = createHash("sha256").update(file).update("\0").update(contents).digest("hex");
  } catch {
    return fail("config_unreadable");
  }
  if (!config) return fail("config_unreadable");
  // OpenCode v2 uses providers/settings; older configs use provider/options.
  // Never guess precedence when both dialects are present.
  const modern = Object.hasOwn(config, "providers");
  if (modern && Object.hasOwn(config, "provider")) return fail("config_override");
  const provider = object(
    own(own(config, modern ? "providers" : "provider"), model.slice(0, slash)),
  );
  if (provider && Object.hasOwn(provider, modern ? "options" : "settings")) {
    return fail("config_override");
  }
  if (!object(own(own(provider, "models"), model.slice(slash + 1)))) {
    return fail("model_not_configured");
  }
  if (!literalLoopbackEndpoint(own(own(provider, modern ? "settings" : "options"), "baseURL"))) {
    return fail("endpoint_not_loopback");
  }
  return { evidence: { state: "configured", reason: "loopback_config" }, fingerprint };
}
