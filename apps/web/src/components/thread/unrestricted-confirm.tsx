import type { AutonomyLevel } from "@codeden/contracts";
import { type ReactNode, useState } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

/** Why Unrestricted needs a confirmation (§11.2), shown before it is chosen. */
export const UNRESTRICTED_WARNING =
  "The agent, and every subagent it runs, stops asking for approval, also outside its worktree: it can change anything on this machine your account can. Only CodeDen's own home and credentials, the agent CLIs' logins and the agents' own allow-lists still ask. Sessions the factory, a PM or an automation starts stay at Full. Use it only on a machine or sandbox you can afford to lose.";

/**
 * Guard a permission picker's `onChange`: choosing Unrestricted from another level opens one
 * confirmation, and only confirming applies it. Every other level applies at once. Render
 * `dialog` next to the picker.
 */
export function useUnrestrictedConfirm(
  current: AutonomyLevel | null | undefined,
  onChange: (level: AutonomyLevel) => void,
): { choose: (level: AutonomyLevel) => void; dialog: ReactNode } {
  const [asking, setAsking] = useState(false);
  const choose = (level: AutonomyLevel) => {
    if (level === "unrestricted" && current !== "unrestricted") setAsking(true);
    else onChange(level);
  };
  const dialog = (
    <AlertDialog open={asking} onOpenChange={setAsking}>
      <AlertDialogContent data-testid="unrestricted-confirm">
        <AlertDialogHeader>
          <AlertDialogTitle>Switch to Unrestricted?</AlertDialogTitle>
          <AlertDialogDescription>{UNRESTRICTED_WARNING}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={() => onChange("unrestricted")}>
            Use Unrestricted
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
  return { choose, dialog };
}
