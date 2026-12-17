import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { packageTerm } from "./coding-terms";

/**
 * Words from a project's own manifests for dictation (§11.3): its well-known packages, as
 * they are written in prose, and its script names. Reads `package.json` (with workspace packages one
 * level down), `requirements.txt`, `pyproject.toml`, `Cargo.toml` and `go.mod`.
 */

/** Manifests larger than this are skipped. */
const MAX_MANIFEST_BYTES = 512 * 1024;
/** At most this many `package.json` files per project. */
const MAX_PACKAGE_FILES = 40;
/** At most this many package terms. */
const MAX_TERMS = 30;
/** Folders that usually hold a monorepo's packages. */
const WORKSPACE_DIRS = ["apps", "packages", "libs", "services", "crates"];
/** Script names too common to help. */
const COMMON_SCRIPTS = new Set([
  "dev",
  "build",
  "test",
  "start",
  "preview",
  "prepare",
  "preinstall",
  "install",
  "postinstall",
  "prepack",
  "postpack",
  "prepublish",
  "prepublishOnly",
]);

function read(path: string): string | null {
  try {
    if (statSync(path).size > MAX_MANIFEST_BYTES) return null;
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

function packageFiles(dir: string): string[] {
  const files = [join(dir, "package.json")];
  for (const group of WORKSPACE_DIRS) {
    const folder = join(dir, group);
    if (!existsSync(folder)) continue;
    try {
      for (const entry of readdirSync(folder, { withFileTypes: true })) {
        if (entry.isDirectory()) files.push(join(folder, entry.name, "package.json"));
      }
    } catch {}
  }
  return files.slice(0, MAX_PACKAGE_FILES);
}

interface PackageJson {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  scripts?: Record<string, string>;
}

/** Package names from Python, Rust and Go manifests at the project root. */
function otherPackages(dir: string): string[] {
  const names: string[] = [];
  const requirements = read(join(dir, "requirements.txt"));
  for (const line of requirements?.split("\n") ?? []) {
    const name = /^\s*([A-Za-z][\w.-]*)/.exec(line)?.[1];
    if (name) names.push(name.toLowerCase());
  }
  const pyproject = read(join(dir, "pyproject.toml"));
  const pyDeps = /\bdependencies\s*=\s*\[([^\]]*)\]/.exec(pyproject ?? "")?.[1] ?? "";
  for (const m of pyDeps.matchAll(/["']\s*([A-Za-z][\w.-]*)/g))
    names.push((m[1] ?? "").toLowerCase());
  const cargo = read(join(dir, "Cargo.toml"));
  const cargoDeps = /\[(?:workspace\.)?dependencies\]([\s\S]*?)(?:\n\[|$)/.exec(cargo ?? "")?.[1];
  for (const m of cargoDeps?.matchAll(/^\s*([A-Za-z][\w-]*)\s*=/gm) ?? [])
    if (m[1]) names.push(m[1]);
  const goMod = read(join(dir, "go.mod"));
  for (const m of goMod?.matchAll(/^\s*(?:require\s+)?([\w.-]+\.[a-z]+\/[\w./-]+)\s+v/gm) ?? []) {
    const last = m[1]?.split("/").pop();
    if (last && !/^v\d+$/.test(last)) names.push(last);
  }
  return names;
}

/** A project's words, most central first (the root manifest before workspace packages). */
export interface ProjectVocabulary {
  /** Well-known packages, as they are written (`TanStack Query`). */
  packages: string[];
  /** Script names people say (`typecheck`, `lint`). */
  scripts: string[];
}

export function projectVocabulary(dir: string): ProjectVocabulary {
  const packages = new Set<string>();
  const add = (name: string) => {
    const found = packageTerm(name);
    // Less known packages rarely come up in speech and crowd out the ones that do.
    if (found?.known) packages.add(found.term);
  };
  const scripts = new Set<string>();
  for (const file of packageFiles(dir)) {
    const text = read(file);
    if (!text) continue;
    let pkg: PackageJson;
    try {
      pkg = JSON.parse(text) as PackageJson;
    } catch {
      continue;
    }
    for (const deps of [pkg.dependencies, pkg.devDependencies, pkg.peerDependencies]) {
      for (const [name, version] of Object.entries(deps ?? {})) {
        // The workspace's own packages are named after the project, which is added anyway.
        if (!version.startsWith("workspace:")) add(name);
      }
    }
    for (const name of Object.keys(pkg.scripts ?? {})) {
      if (/^[a-z][a-z0-9-]{2,}$/.test(name) && !COMMON_SCRIPTS.has(name)) scripts.add(name);
    }
  }
  for (const name of otherPackages(dir)) add(name);
  return { packages: [...packages].slice(0, MAX_TERMS), scripts: [...scripts].slice(0, 8) };
}
