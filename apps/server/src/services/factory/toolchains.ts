import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { DetectedToolchain } from "@codeden/contracts";

/** Test files by the names the common runners look for. */
const TEST_FILE =
  /(?:^|\/)(?:tests?|__tests__|spec)\/.+\.\w+$|\.(?:test|spec)\.\w+$|(?:^|\/)test_[^/]+\.py$|_test\.(?:go|py)$/i;

export const hasTestFiles = (files: readonly string[]) => files.some((f) => TEST_FILE.test(f));

interface PackageJson {
  scripts?: Record<string, unknown>;
  dependencies?: object;
  devDependencies?: object;
  packageManager?: unknown;
}

/** `npm init`'s placeholder always fails and tests nothing. */
const NO_TEST = /no test specified/i;

function nodeToolchain(root: string, has: (file: string) => boolean): DetectedToolchain {
  let pkg: PackageJson = {};
  try {
    pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as PackageJson;
  } catch {
    // Unreadable: no script is known to exist, so none is suggested.
  }
  const pinned = typeof pkg.packageManager === "string" ? pkg.packageManager.split("@")[0] : null;
  const manager = has("pnpm-lock.yaml")
    ? "pnpm"
    : has("yarn.lock")
      ? "yarn"
      : has("bun.lock") || has("bun.lockb")
        ? "bun"
        : has("package-lock.json")
          ? "npm"
          : (pinned ?? "npm");
  const needsInstall =
    Object.keys(pkg.dependencies ?? {}).length + Object.keys(pkg.devDependencies ?? {}).length > 0;
  const install = manager === "npm" && has("package-lock.json") ? "npm ci" : `${manager} install`;
  const scripts = ["typecheck", "lint", "test", "build"].filter((name) => {
    const script = pkg.scripts?.[name];
    return typeof script === "string" && script.trim() && !NO_TEST.test(script);
  });
  return {
    name: `Node.js (${manager})`,
    evidence: "package.json",
    suggestedSetup: needsInstall ? [install] : [],
    // The factory's checks run in a fresh checkout without the setup commands.
    suggestedChecks: scripts.length
      ? [...(needsInstall ? [install] : []), ...scripts.map((name) => `${manager} run ${name}`)]
      : [],
  };
}

/**
 * The toolchains the repository's own root files prove, with the commands those files define. A
 * repository without any has none: nothing is guessed from its name or its description.
 */
export function detectToolchains(root: string, files: readonly string[]): DetectedToolchain[] {
  const top = files.filter((f) => !f.includes("/") && existsSync(join(root, f)));
  const has = (file: string) => top.includes(file);
  const read = (file: string) => {
    try {
      return readFileSync(join(root, file), "utf8");
    } catch {
      return "";
    }
  };
  const found: DetectedToolchain[] = [];
  if (has("package.json")) found.push(nodeToolchain(root, has));
  const python = ["pyproject.toml", "requirements.txt", "setup.py", "setup.cfg"].find(has);
  if (python) {
    const pytest = has("pytest.ini") || /pytest/.test(read(python)) || has("conftest.py");
    const tests = hasTestFiles(files);
    const checks = pytest ? ["python -m pytest"] : tests ? ["python -m unittest"] : [];
    found.push({
      name: "Python",
      evidence: python,
      suggestedSetup: [],
      suggestedChecks: checks,
    });
  }
  const simple: Array<[string, string | undefined, string[]]> = [
    ["Rust", has("Cargo.toml") ? "Cargo.toml" : undefined, ["cargo test"]],
    ["Go", has("go.mod") ? "go.mod" : undefined, ["go vet ./...", "go test ./..."]],
    [".NET", top.find((f) => /\.(?:slnx?|csproj|fsproj)$/i.test(f)), ["dotnet test"]],
    [
      "Make",
      has("Makefile") && /^test\s*:/m.test(read("Makefile")) ? "Makefile" : undefined,
      ["make test"],
    ],
  ];
  for (const [name, evidence, suggestedChecks] of simple) {
    if (evidence) found.push({ name, evidence, suggestedSetup: [], suggestedChecks });
  }
  return found;
}

/** Commands that do nothing: a check made only of these always passes. */
const NOOP =
  /^(?:true|:|exit(?:\s+0)?|echo\b.*|rem\b.*|printf\b.*|pwd|cd\b.*|sleep\b.*|node\s+(?:-v|--version)|\S+\s+--version|node\s+-e\s+(?:""|''|"process\.exit\(0\)"))$/i;

/**
 * Why a command proves nothing as a check, or null. It catches commands that cannot fail and
 * runners that pass without a single test; what a real test covers stays the reviewer's call.
 */
export function vacuousCheck(command: string, files: readonly string[]): string | null {
  const text = command.trim();
  if (
    /\|\|\s*(?:true|:|exit\s+0|echo\b|cd\b|ver\b)/i.test(text) ||
    /[;&]\s*(?:true|exit\s+0)\s*$/i.test(text)
  ) {
    return "it passes even when the command fails";
  }
  if (text.split(/&&|;|&/).every((part) => !part.trim() || NOOP.test(part.trim()))) {
    return "it always passes without checking anything";
  }
  if (/--pass-?with-?no-?tests\b|--if-present\b/i.test(text)) {
    return "it passes when there are no tests";
  }
  if (/\bnode\b[^&|;]*\s--test\b/.test(text) && !hasTestFiles(files)) {
    return "`node --test` passes when there are no tests, and this repository has none yet; use `npm test`, which fails until package.json defines a real test script";
  }
  return null;
}
