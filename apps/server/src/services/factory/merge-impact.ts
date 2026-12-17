import { type FactoryItem, type FactoryLoop, type Project, specHeld } from "@codeden/contracts";
import type { FactoryContext } from "./context";
import { covers, itemPaths } from "./overlap";
import { mayAutoMerge } from "./trust";

/** One pass can land many PRs. Remember the changed paths (including old
 * names) once, without copying commit messages into the agents' context. */
export class LandedChanges {
  readonly paths = new Set<string>();
  readonly pending = new Map<string, number>();

  record(number: number, files: readonly string[]) {
    for (const path of files) {
      this.paths.add(path);
      this.pending.set(path, number);
    }
  }

  touches(files: readonly string[]) {
    return files.some((file) => this.paths.has(file));
  }
}

/** A single reminder per busy builder per minute, even during a merge burst. */
const NOTICE_GAP = 60_000;

function overlap(
  item: FactoryItem,
  changes: Map<string, number>,
  root: string,
  edits?: Set<string>,
) {
  const targets = itemPaths(item);
  for (const [path, number] of changes) {
    if (targets.some((target) => covers(target, path))) return number;
  }
  if (!edits) return;
  const prefix = `${root.replaceAll("\\", "/").replace(/\/$/, "")}/`;
  for (const raw of edits) {
    const path = raw.replaceAll("\\", "/").replace(/^\.\//, "");
    const number = changes.get(path.startsWith(prefix) ? path.slice(prefix.length) : path);
    if (number) return number;
  }
}

/** Never create a turn or put a message behind the current one. A provider
 * without live steering gets the same sync guidance in its initial brief. */
export async function notifyOverlappingBuilders(
  ctx: FactoryContext,
  project: Project,
  loop: FactoryLoop,
  changes: LandedChanges,
) {
  if (
    !changes.pending.size ||
    loop.state === "paused" ||
    loop.drain ||
    ctx.settings.get().factory.killSwitch ||
    ctx.projects.get(project.id).killSwitch
  )
    return;
  const now = ctx.now();
  const running = ctx.store
    .items(project.id, ["building"])
    .filter(
      (item) =>
        item.builderSessionId &&
        !item.pr &&
        item.source !== "revert" &&
        !specHeld(item) &&
        mayAutoMerge(item, project.factoryLimits) &&
        (!item.nudges.merge_hint ||
          now.getTime() - Date.parse(item.nudges.merge_hint) >= NOTICE_GAP),
    );
  const edits = ctx.repo.editedPaths(
    running.flatMap((i) => (i.builderSessionId ? [i.builderSessionId] : [])),
  );
  for (let start = 0; start < running.length; start += 4) {
    await Promise.all(
      running.slice(start, start + 4).map(async (item) => {
        const id = item.builderSessionId;
        if (!id) return;
        const session = ctx.repo.find(id)?.session;
        if (
          session?.status !== "running" ||
          session.pr ||
          !session.worktreePath ||
          session.projectId !== project.id ||
          session.planMode
        )
          return;
        const number = overlap(item, changes.pending, session.worktreePath, edits.get(id));
        if (!number) return;
        if (await ctx.sessions.steerMerge(id, number)) {
          ctx.store.updateItem(
            item.id,
            (i) =>
              i.stage === "building" && i.builderSessionId === id
                ? { ...i, nudges: { ...i.nudges, merge_hint: now.toISOString() } }
                : i,
            { touch: false },
          );
        }
      }),
    );
  }
  changes.pending.clear();
}
