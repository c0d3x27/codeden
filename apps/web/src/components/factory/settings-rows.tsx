import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { InfoHint } from "@/components/common/info-hint";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";

/**
 * The building blocks of the factory's settings: titled groups of rows, each row a label with a
 * few words on what the value does, an optional "?" for the long story, and its control on the
 * right. The same shape as the app's Settings page, so the two read alike.
 */
export function FactoryGroup({
  title,
  description,
  children,
  testId,
}: {
  title: string;
  description?: string;
  children: ReactNode;
  testId?: string;
}) {
  return (
    <section data-testid={testId}>
      <h3 className="text-[13px] font-semibold">{title}</h3>
      {description && <p className="mt-0.5 text-2xs text-muted-foreground">{description}</p>}
      <div className="mt-2 divide-y divide-border rounded-lg border border-border bg-card">
        {children}
      </div>
    </section>
  );
}

/** One setting: label, a short line on what it does, and the control. */
export function FactoryRow({
  label,
  htmlFor,
  help,
  hint,
  children,
  stacked = false,
  fit = false,
  note,
}: {
  label: string;
  htmlFor?: string;
  /** A few words on what the value does. */
  help?: ReactNode;
  /** The longer explanation, behind a "?". */
  hint?: ReactNode;
  children: ReactNode;
  /** Put the control under the label (text areas, groups of pickers). */
  stacked?: boolean;
  /** Size the control to its content (a model picker) instead of the fixed column. */
  fit?: boolean;
  /** A message under the row, such as a warning about the chosen value. */
  note?: ReactNode;
}) {
  return (
    <div className="px-3 py-2.5">
      <div className={cn("gap-4", stacked ? "space-y-2" : "flex items-center justify-between")}>
        <div className="min-w-0">
          <div className="flex items-center gap-1">
            <label htmlFor={htmlFor} className="text-[13px] font-medium">
              {label}
            </label>
            {hint && <InfoHint label={label}>{hint}</InfoHint>}
          </div>
          {help && <p className="text-2xs leading-snug text-muted-foreground">{help}</p>}
        </div>
        <div className={cn(!stacked && (fit ? "min-w-0 shrink-0" : "w-40 shrink-0"))}>
          {children}
        </div>
      </div>
      {note && <div className="mt-1.5 text-2xs leading-snug">{note}</div>}
    </div>
  );
}

/** A setting that is on or off. */
export function SwitchRow({
  label,
  help,
  hint,
  checked,
  onChange,
}: {
  label: string;
  help?: ReactNode;
  hint?: ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-4 px-3 py-2.5">
      <div className="min-w-0">
        <div className="flex items-center gap-1">
          <span className="text-[13px] font-medium">{label}</span>
          {hint && <InfoHint label={label}>{hint}</InfoHint>}
        </div>
        {help && <p className="text-2xs leading-snug text-muted-foreground">{help}</p>}
      </div>
      <Switch checked={checked} aria-label={label} onCheckedChange={onChange} />
    </div>
  );
}

/** "Advanced settings": a toggle that shows or hides the rest. */
export function AdvancedToggle({
  open,
  onToggle,
  summary,
}: {
  open: boolean;
  onToggle: (open: boolean) => void;
  /** What's inside, shown while it's closed. */
  summary: string;
}) {
  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={() => onToggle(!open)}
      data-testid="factory-advanced-toggle"
      className="flex w-full items-center gap-1.5 rounded-md py-1 text-[13px] font-medium text-muted-foreground transition-colors hover:text-foreground"
    >
      <ChevronRight className={cn("size-3.5 transition-transform", open && "rotate-90")} />
      Advanced settings
      <span className="font-normal text-muted-foreground/70">{open ? "" : `· ${summary}`}</span>
    </button>
  );
}

/** The select of the factory settings. */
export const SELECT =
  "h-8 w-full rounded-md border border-border bg-background px-2 text-[13px] disabled:opacity-60";
