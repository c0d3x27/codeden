import { type FactoryLoop, isBudgetPause, type Project } from "@codeden/contracts";
import { daySpend, type FactoryContext } from "./context";
import { localDay } from "./policy";

/**
 * Paused because today's budget is spent (`budgetExceeded`'s reasons, `isBudgetPause`): the next
 * local day, or the user's **Reset budget**, lifts it.
 */
export function budgetPaused(loop: Pick<FactoryLoop, "state" | "pausedReason">): boolean {
  return loop.state === "paused" && isBudgetPause(loop.pausedReason);
}

/**
 * The user's **Reset budget** (never an agent's: there is no tool for it): today's whole spend
 * so far is recorded as `budgetReset`, so it stops counting toward today's daily budget
 * (`budgetSpend`), while Usage and the digest still report the whole day. A pause for the daily
 * budget ends; any other pause stays. Resetting again later in the day counts from then.
 */
export function resetBudget(ctx: FactoryContext, project: Project, loop: FactoryLoop): FactoryLoop {
  const now = ctx.now();
  const day = localDay(now);
  const spend = daySpend(ctx, project.id, day, project.factoryLimits);
  const next: FactoryLoop = {
    ...loop,
    budgetReset: {
      day,
      usd: Math.max(0, spend.usd),
      tokens: Math.max(0, Math.round(spend.tokens)),
      at: now.toISOString(),
    },
  };
  ctx.log?.(`factory: ${project.id}: today's budget reset at $${spend.usd.toFixed(2)} spent`);
  return budgetPaused(loop) ? { ...next, state: "idle", pausedReason: null } : next;
}
