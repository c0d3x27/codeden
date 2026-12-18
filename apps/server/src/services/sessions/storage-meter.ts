import { lstatSync, readdirSync } from "node:fs";
import { statfs } from "node:fs/promises";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import type { Settings } from "@codeden/contracts";

export const GiB = 1024 ** 3;
type Size = { bytes: number; singleLinkBytes: number };
export async function free(home: string) {
  const fs = await statfs(home);
  return fs.bavail * fs.bsize;
}
/**
 * Bound each slice of directory work. Never follow links, including pnpm junctions. A file
 * hard-linked from several places (pnpm's store into every worktree's `node_modules`) counts
 * its share at each link, so the workspaces together count it once, as the disk stores it.
 */
async function measure(root: string): Promise<Size> {
  let bytes = 0,
    singleLinkBytes = 0;
  const stack = [root];
  let batch = performance.now();
  while (stack.length) {
    const dir = stack.pop() as string;
    try {
      const stat = lstatSync(dir);
      if (stat.isSymbolicLink() || !stat.isDirectory()) continue;
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (performance.now() - batch > 8) {
          await setImmediate();
          batch = performance.now();
        }
        const file = join(dir, entry.name);
        if (entry.isDirectory()) stack.push(file);
        else if (entry.isFile()) {
          const s = lstatSync(file, { throwIfNoEntry: false });
          if (!s?.isFile()) continue;
          bytes += s.size / Math.max(1, s.nlink);
          if (s.nlink === 1) singleLinkBytes += s.size;
        }
      }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
  }
  return { bytes: Math.round(bytes), singleLinkBytes };
}
export function children(dir: string) {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.isSymbolicLink())
      .map((e) => join(dir, e.name));
  } catch {
    return [];
  }
}
export function inventory(home: string) {
  const base = join(home, "wt");
  return children(base)
    .filter((dir) => dir !== join(base, ".trash"))
    .flatMap(children);
}
export class StorageMeter {
  private cache = new Map<string, { size: Promise<Size>; at: number }>();
  private serial = Promise.resolve();
  private total = 0;
  private refreshed = 0;
  constructor(readonly home: string) {}
  invalidate(path: string) {
    this.cache.delete(path);
    this.refreshed = 0;
  }
  size(path: string) {
    const cached = this.cache.get(path);
    if (cached && Date.now() - cached.at < 300000) return cached.size;
    const size = this.serial.then(() => measure(path));
    this.serial = size.then(
      () => {},
      () => {
        this.cache.delete(path);
      },
    );
    this.cache.set(path, { size, at: Date.now() });
    return size;
  }
  async refresh() {
    const dirs = [...inventory(this.home), join(this.home, "box-backups")];
    this.total = (await Promise.all(dirs.map((dir) => this.size(dir)))).reduce(
      (n, s) => n + s.bytes,
      0,
    );
    this.refreshed = Date.now();
    for (const path of this.cache.keys()) if (!dirs.includes(path)) this.cache.delete(path);
    return this.total;
  }
  async blocked(policy: Settings["worktrees"], extraBytes = 0) {
    if ((await free(this.home)) < policy.reserveGiB * GiB + extraBytes)
      return "Free disk space is below the workspace reserve";
    if (Date.now() - this.refreshed > 300000) await this.refresh();
    if (this.total + extraBytes >= policy.budgetGiB * GiB)
      return "Workspace storage budget reached";
    return null;
  }
}
