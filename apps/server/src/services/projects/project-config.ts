import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type ProjectConfigFile,
  type ProjectConfigParse,
  parseProjectConfig,
} from "@codeden/contracts";

/**
 * The repository's `.codeden/project.json` (§9) read from the project root, with what is wrong
 * with it (`parseProjectConfig`): a null config and no problems when it is missing. Small and
 * read on demand (new sessions), so edits apply right away.
 */
export function inspectProjectConfig(projectPath: string): ProjectConfigParse {
  const file = join(projectPath, ".codeden", "project.json");
  if (!existsSync(file)) return { config: null, problems: [] };
  let raw: string;
  try {
    raw = readFileSync(file, "utf8");
  } catch (error) {
    return { config: null, problems: [`can't be read: ${(error as Error).message}`] };
  }
  return parseProjectConfig(raw);
}

/** The project's `.codeden/project.json`, or null when it is missing or invalid. */
export function readProjectConfig(projectPath: string): ProjectConfigFile | null {
  return inspectProjectConfig(projectPath).config;
}

/**
 * The provider new sessions in a project default to: the project's own setting, else the
 * repository's `.codeden/project.json` `defaultProvider`, else null (role default / auto).
 */
export function projectDefaultProvider(project: {
  defaultProvider: string | null;
  path: string;
}): string | null {
  return project.defaultProvider ?? readProjectConfig(project.path)?.defaultProvider ?? null;
}
