import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  checksOf,
  type DevServerConfig,
  type ProjectCheck,
  parseProjectConfig,
  parseVision,
} from "@codeden/contracts";
import { badRequest, conflict } from "../errors";
import { normalize } from "./local-commit";
import { vacuousCheck } from "./toolchains";
import { VISION_TEMPLATE } from "./vision";

export const CONFIG_PATH = ".codeden/project.json";
const MAX_FILE = 200_000;

export const contentHash = (contents: string) =>
  createHash("sha256").update(normalize(contents)).digest("hex");

/** The template's own sentences: a vision still holding one was never written. */
const PLACEHOLDERS = VISION_TEMPLATE.split("\n").filter((line) =>
  /^- (?:What should|Who uses|Things the factory)/.test(line),
);

/** What keeps a vision from saying what the project is for, or null. */
export function visionProblem(contents: string): string | null {
  const placeholder = PLACEHOLDERS.find((line) => contents.includes(line));
  if (placeholder) return `It still holds the template's placeholder "${placeholder.slice(2)}"`;
  if (!parseVision(contents).goals.length) return "It needs at least one bullet under ## Goals";
  return null;
}

/**
 * `contents` with every protected area of `current` (or the default ones for a first vision)
 * that it left out put back: a draft can add protection, only a person can take it away.
 */
export function keepProtectedAreas(
  contents: string,
  current: string | null,
): { contents: string; restored: string[] } {
  const wanted = parseVision(current ?? VISION_TEMPLATE).protectedAreas;
  const restored: string[] = [];
  let text = contents.replace(/\s*$/, "\n");
  const add = (entry: string) => {
    restored.push(entry);
    const lines = text.split("\n");
    const heading = lines.findIndex((line) => /^#{2,3}\s+protected(\s+areas?)?\b/i.test(line));
    if (heading === -1) {
      text = `${text}\n## Protected areas\n- ${entry}\n`;
      return;
    }
    let end = lines.findIndex((line, i) => i > heading && /^#{1,3}\s/.test(line));
    if (end === -1) end = lines.length;
    while (end > heading + 1 && !lines[end - 1]?.trim()) end--;
    lines.splice(end, 0, `- ${entry}`);
    text = lines.join("\n");
  };
  for (const topic of wanted.topics) {
    if (!parseVision(text).protectedAreas.topics.includes(topic)) add(topic);
  }
  for (const glob of wanted.globs) {
    if (!parseVision(text).protectedAreas.globs.includes(glob)) add(`\`${glob}\``);
  }
  return { contents: text, restored };
}

export interface ConfigDraft {
  checks: Array<string | ProjectCheck>;
  setup?: string[];
  devServer?: string | DevServerConfig;
}

/**
 * The next `.codeden/project.json`: the draft over the existing file, whose other keys stay.
 * Checks somebody else wrote (`own` false) are kept in front of the new ones.
 */
export function mergeConfig(
  current: string | null,
  draft: ConfigDraft,
  opts: { own: boolean; files: readonly string[] },
): { contents: string; kept: string[] } {
  let base: Record<string, unknown> = {};
  let existing: ProjectCheck[] = [];
  if (current !== null) {
    const { config, problems } = parseProjectConfig(current);
    if (!config) {
      throw conflict(
        `${CONFIG_PATH} is invalid and was left alone; the user has to fix it first: ${problems.join("; ")}`,
        "invalid_project_config",
      );
    }
    base = JSON.parse(current) as Record<string, unknown>;
    if (!opts.own) existing = checksOf(config);
  }
  const drafted = checksOf(draft);
  for (const { command } of drafted) {
    const why = vacuousCheck(command, opts.files);
    if (why) throw badRequest(`Refused the check \`${command}\`: ${why}`, "vacuous_check");
  }
  const kept = existing.filter((c) => !drafted.some((d) => d.command === c.command));
  const checks = [...kept, ...drafted].map((c) =>
    c.timeoutSec === undefined ? c.command : { command: c.command, timeoutSec: c.timeoutSec },
  );
  if (!checks.length) throw badRequest("At least one check is needed", "checks_required");
  const next = {
    ...base,
    ...(draft.setup ? { setup: draft.setup } : {}),
    ...(draft.devServer ? { devServer: draft.devServer } : {}),
    checks,
  };
  const contents = `${JSON.stringify(next, null, 2)}\n`;
  const { config, problems } = parseProjectConfig(contents);
  if (!config) throw badRequest(problems.join("; "), "invalid_project_config");
  return { contents, kept: kept.map((c) => c.command) };
}

export function readIfPresent(file: string): string | null {
  return existsSync(file) ? readFileSync(file, "utf8") : null;
}

/** Replace a project file atomically. */
export function writeProjectFile(root: string, path: string, contents: string): void {
  if (contents.length > MAX_FILE) throw badRequest(`${path} is too long`, "file_too_large");
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, contents);
  renameSync(tmp, file);
}
