import { FactoryLimits } from "@codeden/contracts";
import { useId, useRef } from "react";
import { NumberField } from "@/components/common/number-field";
import { FactoryRow, SELECT } from "./settings-rows";

const STANDARD = FactoryLimits.parse({}).maxMergesPerDay;

/** The daily limit on automatic merges: a number, or null for unlimited. */
export function MergesPerDayRow({
  value,
  onChange,
}: {
  value: number | null;
  onChange: (value: number | null) => void;
}) {
  const id = useId();
  // The number to go back to when "Unlimited" is turned off again.
  const last = useRef(value ?? STANDARD);
  if (value !== null) last.current = value;
  return (
    <FactoryRow
      label="Automatic merges per day"
      htmlFor={`${id}-kind`}
      help={
        value === null ? "Merges never wait for tomorrow." : "After that, merges wait for tomorrow."
      }
      hint="Unlimited lifts only this count. Reviews, checks, protected areas, the daily budget and the pause after failures still apply."
    >
      <div className="space-y-1.5">
        <select
          id={`${id}-kind`}
          className={SELECT}
          value={value === null ? "unlimited" : "limited"}
          onChange={(e) => onChange(e.target.value === "unlimited" ? null : last.current)}
        >
          <option value="limited">Up to a number</option>
          <option value="unlimited">Unlimited</option>
        </select>
        {value !== null && (
          <NumberField
            aria-label="Merges a day"
            min={0}
            value={value}
            onChange={onChange}
            className="h-8 text-[13px]"
          />
        )}
      </div>
    </FactoryRow>
  );
}
