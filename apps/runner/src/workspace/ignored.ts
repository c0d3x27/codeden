import { readFile, realpath, stat } from "node:fs/promises";
import { join } from "node:path";
import { git, gitText } from "../git/exec";

/** Folders whose contents a build, an install or a tool run makes again. */
const OUTPUT_DIRS = new RegExp(
  `(^|/)(${[
    "node_modules",
    "bower_components",
    "jspm_packages",
    "\\.pnpm",
    "\\.pnpm-store",
    "\\.yarn/cache",
    "dist",
    "build",
    "out",
    "target",
    "bin",
    "obj",
    "coverage",
    "\\.nyc_output",
    "\\.cache",
    "\\.parcel-cache",
    "\\.turbo",
    "\\.next",
    "\\.nuxt",
    "\\.output",
    "\\.svelte-kit",
    "\\.astro",
    "\\.vite",
    "\\.angular",
    "\\.expo",
    "\\.docusaurus",
    "\\.gradle",
    "\\.dart_tool",
    "__pycache__",
    "\\.pytest_cache",
    "\\.mypy_cache",
    "\\.ruff_cache",
    "\\.tox",
    "\\.venv",
    "venv",
    "playwright-report",
    "test-results",
    "storybook-static",
  ].join("|")})/`,
);

/** Single files that builds, type checks, linters and the OS write next to the sources. */
const OUTPUT_FILES =
  /(^|\/)(next-env\.d\.ts|[^/]*\.tsbuildinfo|\.eslintcache|\.stylelintcache|\.prettiercache|[^/]*\.log|[^/]*\.pyc|\.coverage|\.yarn\/install-state\.gz|\.DS_Store|Thumbs\.db|desktop\.ini)$/;

/** Larger files are never compared, so they count as possibly the only copy. */
const COPY_LIMIT = 16 * 1024 * 1024;

/** The main checkout of the repository `cwd` belongs to; null for a bare repository. */
async function mainCheckout(cwd: string): Promise<string | null> {
  const first = (await gitText(cwd, ["worktree", "list", "--porcelain"]))
    .split(/\r?\n\r?\n/)[0]
    ?.split(/\r?\n/);
  if (!first?.[0]?.startsWith("worktree ") || first.includes("bare")) return null;
  const main = first[0].slice("worktree ".length);
  const [a, b] = await Promise.all([realpath(main), realpath(cwd)]).catch(() => [null, null]);
  return a && b && a !== b ? main : null;
}

async function sameFile(a: string, b: string): Promise<boolean> {
  const [x, y] = await Promise.all([stat(a), stat(b)]).catch(() => [null, null]);
  if (!x?.isFile() || !y?.isFile() || x.size !== y.size || x.size > COPY_LIMIT) return false;
  const [p, q] = await Promise.all([readFile(a), readFile(b)]);
  return p.equals(q);
}

/**
 * The git-ignored files in worktree `cwd` that a release would lose for good: everything
 * except what a build, an install or a tool run makes again (`OUTPUT_DIRS`, `OUTPUT_FILES`) and
 * byte-for-byte copies of the file at the same path in the main checkout, such as an `.env`
 * a setup command copied in. Paths are relative to `cwd`; a folder ends in `/`.
 */
export async function irreplaceableIgnored(cwd: string): Promise<string[]> {
  const listed = (
    await git(cwd, [
      "ls-files",
      "-z",
      "--others",
      "--ignored",
      "--exclude-standard",
      "--directory",
      "--no-empty-directory",
    ])
  ).stdout
    .toString()
    .split("\0")
    .filter((f) => f && !OUTPUT_DIRS.test(f) && !OUTPUT_FILES.test(f));
  if (!listed.length) return [];
  const main = await mainCheckout(cwd);
  const kept: string[] = [];
  for (const f of listed) {
    if (main && !f.endsWith("/") && (await sameFile(join(cwd, f), join(main, f)))) continue;
    kept.push(f);
  }
  return kept;
}
