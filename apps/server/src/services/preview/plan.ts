import { existsSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { devServerOf, type FactoryPreview, parseProjectConfig } from "@codeden/contracts";
import { digest, inside } from "./checkout";

async function file(root: string, path: string) {
  if (!existsSync(join(root, path))) return "";
  const target = await inside(root, path);
  if ((await stat(target)).size > 16 * 1024 * 1024)
    throw new Error(`${path} is too large for automatic preview setup.`);
  return readFile(target, "utf8");
}

export type Plan = NonNullable<FactoryPreview["plan"]>;

/** Only project-declared setup or known package-manager commands. Without a
 * configured dev server choose a fixed script name, never interpolate package text. */
export async function discover(root: string) {
  const raw = await file(root, ".codeden/project.json");
  const config = parseProjectConfig(raw || "{}").config;
  if (!config) throw new Error("Fix .codeden/project.json before starting the app.");
  const configured = devServerOf(config);
  const cwd = configured?.cwd ?? ".";
  await inside(root, cwd);
  const manifest = await file(root, "package.json");
  const pkg = JSON.parse(manifest || "{}");
  const locks = ["pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb", "package-lock.json"];
  const lock = locks.find((name) => existsSync(join(root, name)));
  const manager = lock?.startsWith("pnpm")
    ? "pnpm"
    : lock?.startsWith("yarn")
      ? "yarn"
      : lock?.startsWith("bun")
        ? "bun"
        : (/^(pnpm|yarn|bun)@/.exec(String(pkg.packageManager))?.[1] ?? "npm");
  const script = ["dev", "start"].find((key) => typeof pkg.scripts?.[key] === "string");
  const command = configured?.command ?? (script ? `${manager} run ${script}` : null);
  if (!command)
    throw new Error(
      "Set devServer in .codeden/project.json on the default branch, or add a dev or start script in package.json.",
    );
  const install =
    manager === "npm"
      ? lock === "package-lock.json"
        ? "npm ci"
        : "npm install --no-package-lock"
      : `${manager} install${lock && manager !== "yarn" ? " --frozen-lockfile" : ""}`;
  const setup = config.setup.length ? config.setup : manifest ? [install] : [];
  const spec = { setup, command, cwd, port: configured?.port ?? null };
  return {
    plan: { ...spec, id: digest([root, spec, pkg.scripts]) },
    dependencies: digest([root, setup, manifest, lock && (await file(root, lock))]),
  };
}
