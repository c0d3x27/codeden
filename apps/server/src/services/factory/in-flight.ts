import type { FactoryItem, FactoryLoop, Project } from "@codeden/contracts";
import { errorMessage } from "../errors";
import { PR_BATCH_SIZE } from "../github/graphql";
import type { PolicyReads } from "./ci-policy";
import { readVerification } from "./ci-watch";
import type { FactoryContext } from "./context";
import { LandedChanges, notifyOverlappingBuilders } from "./merge-impact";
import { advanceOwned } from "./owned";
import { advanceBuilding, advanceWatching, inMergeOrder } from "./progress";
import { compareQueue, isRebasing } from "./queue";
import { advanceQueue, QueuePass } from "./queue-pass";
import { trackedHead } from "./rebase";
import { OWNED_STAGES } from "./store";
import { mayAutoMerge } from "./trust";
import { advanceVerifying } from "./verify";

/** Overlap only independent GitHub reads. Consume results in order so a
 * regression, an agent slot or a merge never races another decision. */
const READ_BATCH = 4;
function* readAhead<T>(items: FactoryItem[], read: (item: FactoryItem) => Promise<T> | undefined) {
  for (let start = 0; start < items.length; start += READ_BATCH) {
    const batch = items.slice(start, start + READ_BATCH).map((item) => {
      const result = read(item);
      // A later read may fail before its turn, or become obsolete when an
      // agent replaces the PR. The item step awaits the original promise.
      void result?.catch(() => {});
      return { item, result };
    });
    yield batch;
  }
}

/** Judge previous merges first, then collect new PRs from completed builds.
 * Verify them on this pass, drain the queue, then maintain stopped work. */
export async function advanceInFlight(root: FactoryContext, project: Project, loop: FactoryLoop) {
  const changes = new LandedChanges();
  const ctx: FactoryContext = {
    ...root,
    onMerged(id, number, files) {
      changes.record(number, files);
      root.onMerged?.(id, number, files);
    },
  };
  const sendHints = () =>
    notifyOverlappingBuilders(ctx, project, loop, changes).catch((error) =>
      ctx.log?.(`factory: notifying builders: ${errorMessage(error)}`),
    );
  const affected = (i: FactoryItem) =>
    !!i.pr && changes.touches(ctx.prFiles.get(project.id, i.pr.number) ?? []);
  const watching = inMergeOrder(ctx.store.items(project.id, ["watching"]));
  // Bulk reads are an optimization. On a failed or incomplete response fall
  // back to the ordinary per-commit checks, never assume anything passed.
  const shas = watching.flatMap((i) => (i.mergeSha ? [i.mergeSha] : []));
  const empty =
    shas.length > 1
      ? await ctx.github.emptyRollups?.(project.id, shas).catch(() => undefined)
      : undefined;
  for (const batch of readAhead(watching, (i) =>
    i.mergeSha
      ? empty?.has(i.mergeSha)
        ? Promise.resolve("none" as const)
        : ctx.github.commitChecks(project.id, i.mergeSha)
      : undefined,
  )) {
    for (const { item, result } of batch)
      loop = await step(ctx, item, loop, () => advanceWatching(ctx, project, loop, item, result));
  }
  for (const item of ctx.store.items(project.id, ["building"])) {
    loop = await step(ctx, item, loop, () => advanceBuilding(ctx, project, loop, item));
  }
  // Start at the front of the queue, including reverts. A ready PR should
  // not wait on the other 99 PRs' files, audits and agent handoffs.
  const verifying = ctx.store.items(project.id, ["verifying"]).sort(compareQueue);
  const pass = new QueuePass();
  const needsRead = (i: FactoryItem) => !i.nudges.ready || mayAutoMerge(i, project.factoryLimits);
  for (let offset = 0; offset < verifying.length; offset += PR_BATCH_SIZE) {
    const page = verifying.slice(offset, offset + PR_BATCH_SIZE);
    const reads = await snapshot(ctx, project, page.filter(needsRead));
    for (const batch of verificationBatches(ctx, loop, page, reads, needsRead)) {
      const verified: FactoryItem[] = [];
      for (const { item, result } of batch) {
        loop = await step(ctx, item, loop, async () => {
          const next = await advanceVerifying(ctx, project, loop, item, result);
          const current = ctx.store.item(item.id);
          if (current) verified.push(current);
          return next;
        });
      }
      loop = await advanceQueue(ctx, project, loop, pass, verified);
      await sendHints();
    }
  }
  pass.finish(ctx, project);
  // PRs still in review or waiting on CI were not ready for the queue.
  // Revisit only overlapping heads, once after the burst of merges.
  if (
    changes.paths.size &&
    loop.state !== "paused" &&
    !loop.drain &&
    !ctx.settings.get().factory.killSwitch &&
    !ctx.projects.get(project.id).killSwitch
  ) {
    const pending = ctx.store
      .items(project.id, ["verifying"])
      .filter((i) => affected(i) && !isRebasing(i) && mayAutoMerge(i, project.factoryLimits));
    const reads = await snapshot(ctx, project, pending);
    for (const batch of readAhead(pending, (i) =>
      i.pr
        ? (reads?.get(i.pr.number)?.() ?? ctx.github.prDetails(project.id, i.pr.number))
        : undefined,
    )) {
      for (const { item, result } of batch) {
        loop = await step(ctx, item, loop, async () => {
          const pr = await result;
          if (
            pr?.ref.state !== "open" ||
            pr.mergeable !== "conflicting" ||
            !pr.headSha ||
            trackedHead(item) !== pr.headSha
          )
            return loop;
          return advanceVerifying(ctx, project, loop, item, { pr });
        });
      }
    }
  }
  for (const stage of OWNED_STAGES) {
    for (const item of ctx.store.items(project.id, [stage])) {
      loop = await step(ctx, item, loop, () =>
        advanceOwned(ctx, project, loop, item, affected(item) && !isRebasing(item)),
      );
    }
  }
  await sendHints();
  return loop;
}

async function snapshot(ctx: FactoryContext, project: Project, items: FactoryItem[]) {
  const numbers = items.flatMap((i) => (i.pr ? [i.pr.number] : []));
  return numbers.length > 1
    ? ctx.github.verificationReads?.(project.id, numbers).catch(() => undefined)
    : undefined;
}

function verificationBatches(
  ctx: FactoryContext,
  loop: FactoryLoop,
  items: FactoryItem[],
  reads: Awaited<ReturnType<typeof snapshot>>,
  needsRead: (i: FactoryItem) => boolean,
) {
  const policies: PolicyReads = new Map();
  return readAhead(items, (i) =>
    i.pr && needsRead(i)
      ? readVerification(ctx, loop, i, i.pr.number, reads?.get(i.pr.number), policies)
      : undefined,
  );
}

/** One item's step: an error is noted on the item and never stops the tick. */
async function step(
  ctx: FactoryContext,
  item: FactoryItem,
  loop: FactoryLoop,
  run: () => Promise<FactoryLoop>,
): Promise<FactoryLoop> {
  try {
    return await run();
  } catch (error) {
    ctx.log?.(`factory: ${item.id}: ${errorMessage(error)}`);
    ctx.store.updateItem(item.id, (i) => ({ ...i, note: `Loop error: ${errorMessage(error)}` }));
    return loop;
  }
}
