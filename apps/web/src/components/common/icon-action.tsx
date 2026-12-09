import type { ComponentProps, ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

/**
 * An icon-only toolbar button with its name in a tooltip (and as its accessible name), the
 * app's way of keeping headers and toolbars quiet. `hint` replaces the tooltip text when the
 * action needs a sentence; `asChild` wraps a link. The tooltip sits on a wrapper while the
 * button is disabled, so the reason still shows.
 */
export function IconAction({
  label,
  hint,
  children,
  className,
  disabled,
  testId,
  ...props
}: Omit<ComponentProps<typeof Button>, "size" | "aria-label"> & {
  label: string;
  hint?: ReactNode;
  testId?: string;
}) {
  const button = (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label={label}
      disabled={disabled}
      className={cn("text-muted-foreground hover:text-foreground", className)}
      data-testid={disabled ? undefined : testId}
      {...props}
    >
      {children}
    </Button>
  );
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {disabled ? (
          // Focusable only while disabled, so the reason is reachable by keyboard too.
          // biome-ignore lint/a11y/noNoninteractiveTabindex: the tooltip says why it's disabled
          <span className="inline-flex" tabIndex={0} data-testid={testId}>
            {button}
          </span>
        ) : (
          button
        )}
      </TooltipTrigger>
      <TooltipContent className="max-w-64 text-left leading-snug">{hint ?? label}</TooltipContent>
    </Tooltip>
  );
}
