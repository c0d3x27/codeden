import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { BoxBackup, RecoveryPoint, type SandboxRef, type Session } from "@codeden/contracts";
import type { Box } from "@upstash/box";
import { BackendError, type BoxRecovery, type SavedBox } from "./backend";
import { checkGit, exportGit, importGit, parkGit, vacantGit } from "./box-git";

// Bound both the incoming stream and the bytes sent on a restore.
export const BOX_BACKUP_LIMIT = 64 * 1024 * 1024;
const sha = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");
const failures: Record<number, string> = {
  41: "The task branch or clone identity changed.",
  42: "Finish Git operations and resolve hidden files, stashes, submodules or unsupported refs first.",
  43: "Review and move ignored files out of the Box checkout before saving.",
  44: "The restore destination already exists.",
  45: "The checkout changed or the backup did not match.",
  46: "Box backups currently support bundles up to 64 MiB.",
  48: "The checkout has local changes. Review them before backing up the Box.",
  47: "The restored files would differ. Check Git attributes, filters and line endings.",
};
async function transfer(box: Box, script: string, args: string[], input?: Buffer) {
  const chunks: Buffer[] = [];
  let size = 0;
  const limit = script === exportGit ? BOX_BACKUP_LIMIT + 512 : 0;
  try {
    const live = await box.exec.session({
      argv: ["bash", "-c", script, "codeden", ...args],
      onStdout(chunk) {
        size += chunk.length;
        if (size <= limit) chunks.push(Buffer.from(chunk));
      },
    });
    const deadline = setTimeout(() => live.close(), 120000);
    try {
      if (input)
        for (let pos = 0; pos < input.length; pos += 65536)
          live.write(input.subarray(pos, pos + 65536));
      live.endStdin();
      const code = await live.wait();
      if (script === vacantGit && code === 45) return Buffer.from([1]);
      if (code !== 0 || size > limit)
        throw new BackendError(
          failures[code] ?? "Box Git verification failed. Check the clone and retry.",
        );
      return Buffer.concat(chunks);
    } finally {
      clearTimeout(deadline);
      live.close();
    }
  } catch (e) {
    if (e instanceof BackendError) throw e;
    throw new BackendError("Box backup transfer failed. Check connectivity and retry.");
  }
}
function location(s: Session) {
  if (
    !s.branch ||
    s.cwd !== `/workspace/home/.codeden/ws/${s.id.slice(0, 8)}` ||
    !/^[a-z0-9]{8}/i.test(s.id)
  )
    throw new BackendError("Only a managed Box clone on its original branch can be saved.");
  return [s.cwd, s.branch];
}
function identity(s: Session, saved: SavedBox) {
  const { head, index, tree, branch } = saved.recovery;
  if (!index || !tree || branch !== s.branch)
    throw new BackendError("Incomplete Box recovery data.");
  return [...location(s), [head, index, tree, saved.backup.refs].join(" ")];
}

export class BoxBackups implements BoxRecovery {
  constructor(
    private home: string,
    private owned: (ref: SandboxRef) => Promise<Box>,
  ) {}
  private dir(s: Session) {
    return join(this.home, "box-backups", sha(s.id));
  }
  private file(s: Session, backup: BoxBackup) {
    return join(this.dir(s), `${BoxBackup.parse(backup).digest}.bundle`);
  }
  private async read(s: Session, saved: SavedBox) {
    identity(s, saved);
    const { backup } = saved;
    try {
      const file = this.file(s, backup);
      if (backup.bytes <= BOX_BACKUP_LIMIT && (await stat(file)).size === backup.bytes) {
        const bytes = await readFile(file);
        if (sha(bytes) === backup.digest) return bytes;
      }
    } catch {}
    throw new BackendError("Box backup missing or damaged. Restore it from the server backup.");
  }
  async verify(s: Session, saved: SavedBox) {
    await this.read(s, saved);
  }
  async save(ref: SandboxRef, s: Session, cleanOnly = false): Promise<SavedBox> {
    const data = await transfer(await this.owned(ref), exportGit, [
      ...location(s),
      String(BOX_BACKUP_LIMIT),
      cleanOnly ? "clean" : "explicit",
    ]);
    const end = data.indexOf(10);
    if (end < 0 || end > 512) throw new BackendError("Incomplete Box backup.");
    const [head, index, tree, refs, digest] = data.subarray(0, end).toString().split(" ");
    const bytes = data.subarray(end + 1);
    if (
      !/^# v[23] git bundle\n/.test(bytes.subarray(0, 16).toString()) ||
      !index ||
      !tree ||
      bytes.length > BOX_BACKUP_LIMIT ||
      sha(bytes) !== digest
    )
      throw new BackendError("Box backup checksum failed.");
    const recovery = RecoveryPoint.parse({ head, index, tree, branch: s.branch });
    const backup = BoxBackup.parse({ digest, refs, bytes: bytes.length });
    const dir = this.dir(s);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const tmp = join(dir, `${randomUUID()}.tmp`);
    try {
      const handle = await open(tmp, "wx", 0o600);
      try {
        await handle.writeFile(bytes);
        await handle.sync();
      } finally {
        await handle.close();
      }
      await rename(tmp, this.file(s, backup));
      if (process.platform !== "win32") {
        const directory = await open(dir, "r");
        try {
          await directory.sync();
        } finally {
          await directory.close();
        }
      }
    } finally {
      await rm(tmp, { force: true });
    }
    return { backup, recovery };
  }
  async check(ref: SandboxRef, s: Session, saved: SavedBox) {
    await this.verify(s, saved);
    await transfer(await this.owned(ref), checkGit, identity(s, saved));
  }
  async park(ref: SandboxRef, s: Session, saved: SavedBox) {
    await this.verify(s, saved);
    await transfer(await this.owned(ref), parkGit, identity(s, saved));
  }
  async vacant(ref: SandboxRef) {
    return (await transfer(await this.owned(ref), vacantGit, [])).length === 0;
  }
  async restore(ref: SandboxRef, s: Session, saved: SavedBox, origin: string) {
    if (!/^https:\/\/github\.com\/[a-z0-9_.-]+\/[a-z0-9_.-]+$/i.test(origin))
      throw new BackendError("Invalid project origin.");
    const bytes = await this.read(s, saved);
    await transfer(
      await this.owned(ref),
      importGit,
      [...identity(s, saved), saved.backup.digest, origin],
      bytes,
    );
  }
  async discardPrevious(s: Session, current: SavedBox) {
    const old = s.workspace?.backup;
    if (old && old.digest !== current.backup.digest) await rm(this.file(s, old), { force: true });
  }
}
