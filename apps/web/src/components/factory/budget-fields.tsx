import type { FactoryLimits } from "@codeden/contracts";
import { useId } from "react";
import { NumberField } from "@/components/common/number-field";
import { FactoryGroup, FactoryRow, SwitchRow } from "./settings-rows";

type Budget = FactoryLimits["dailyBudget"];

/** A budget with the amounts left empty removed (none set is no budget). */
function setBudget(budget: Budget, patch: Partial<Budget>): Budget {
  const next = { ...budget, ...patch };
  for (const k of ["usd", "tokens"] as const) if (!next[k]) delete next[k];
  return next;
}

/** The daily budget in USD, which factory modes require (§10.1). */
export function DailyBudgetRow({
  limits,
  onChange,
}: {
  limits: FactoryLimits;
  onChange: (l: FactoryLimits) => void;
}) {
  const id = useId();
  return (
    <FactoryRow
      label="Daily budget (USD)"
      htmlFor={id}
      help="The factory pauses until tomorrow once it's spent."
    >
      <NumberField
        id={id}
        decimal
        optional
        min={0}
        value={limits.dailyBudget.usd}
        placeholder="e.g. 10"
        onChange={(usd) =>
          onChange({
            ...limits,
            dailyBudget: setBudget(limits.dailyBudget, { usd: usd || undefined }),
          })
        }
        className="h-8 text-[13px]"
      />
    </FactoryRow>
  );
}

/**
 * The rest of the spend limits (§10.1): a token budget beside the USD one, what counts against
 * the budget, and the optional per-item cap.
 */
export function SpendingGroup({
  limits,
  onChange,
}: {
  limits: FactoryLimits;
  onChange: (l: FactoryLimits) => void;
}) {
  const id = useId();
  const item = limits.itemBudget;
  return (
    <FactoryGroup title="Spending">
      <FactoryRow
        label="Daily budget (tokens)"
        htmlFor={`${id}-tok`}
        help="Optional, alongside the USD budget."
      >
        <NumberField
          id={`${id}-tok`}
          optional
          min={0}
          value={limits.dailyBudget.tokens}
          placeholder="No token limit"
          onChange={(tokens) =>
            onChange({
              ...limits,
              dailyBudget: setBudget(limits.dailyBudget, { tokens: tokens || undefined }),
            })
          }
          className="h-8 text-[13px]"
        />
      </FactoryRow>
      <SwitchRow
        label="Count all project spend"
        help="Off: only the factory's own agents count."
        checked={limits.budgetScope === "project"}
        onChange={(all) => onChange({ ...limits, budgetScope: all ? "project" : "factory" })}
      />
      <FactoryRow
        label="Cap per item (USD)"
        htmlFor={`${id}-item-usd`}
        help="An item that spends this much stops for you."
        hint="Optional. An item that reaches the cap stops and waits for you; a retry gives it the same again. Empty: no cap."
      >
        <NumberField
          id={`${id}-item-usd`}
          decimal
          optional
          min={0}
          value={item.usd}
          placeholder="No cap"
          onChange={(usd) =>
            onChange({ ...limits, itemBudget: setBudget(item, { usd: usd || undefined }) })
          }
          className="h-8 text-[13px]"
        />
      </FactoryRow>
      <FactoryRow
        label="Cap per item (tokens)"
        htmlFor={`${id}-item-tok`}
        help="Optional, alongside the USD cap."
      >
        <NumberField
          id={`${id}-item-tok`}
          optional
          min={0}
          value={item.tokens}
          placeholder="No cap"
          onChange={(tokens) =>
            onChange({ ...limits, itemBudget: setBudget(item, { tokens: tokens || undefined }) })
          }
          className="h-8 text-[13px]"
        />
      </FactoryRow>
    </FactoryGroup>
  );
}
