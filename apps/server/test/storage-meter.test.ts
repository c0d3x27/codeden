import { linkSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { StorageMeter } from "../src/services/sessions/storage-meter";

describe("storage meter (#752)", () => {
  it("counts a file hard-linked into several workspaces once against the budget", async () => {
    const home = mkdtempSync(join(tmpdir(), "codeden-meter-"));
    try {
      const a = join(home, "wt", "demo", "a");
      const b = join(home, "wt", "demo", "b");
      mkdirSync(a, { recursive: true });
      mkdirSync(b, { recursive: true });
      // pnpm links one store file into every worktree's node_modules.
      writeFileSync(join(a, "shared.js"), Buffer.alloc(3000));
      linkSync(join(a, "shared.js"), join(b, "shared.js"));
      writeFileSync(join(b, "own.js"), Buffer.alloc(500));

      const meter = new StorageMeter(home);
      expect(await meter.refresh()).toBe(3500);
      expect(await meter.size(b)).toEqual({ bytes: 2000, singleLinkBytes: 500 });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
