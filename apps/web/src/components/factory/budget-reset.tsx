import { useMutation, useQueryClient } from "@tanstack/react-query";
import { RotateCcw } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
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
import { Button } from "@/components/ui/button";
import { useClient } from "@/lib/api";
import { factoryKeys } from "@/lib/factory";

/**
 * **Reset budget** (§10.1), with a confirmation: today's spend so far stops counting toward
 * today's daily budget, and a loop paused for the budget runs again. Usage and the digest still
 * report the whole day. A button on the daily-budget pause banner and the Factory view's header,
 * or (`link`) a small "Reset" by the Spend today meter.
 */
export function ResetBudgetButton({
  projectId,
  link = false,
  size = "xs",
}: {
  projectId: string;
  /** A small text link (by the meter) instead of a button. */
  link?: boolean;
  size?: "xs" | "sm";
}) {
  const client = useClient();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const reset = useMutation({
    mutationFn: () => client.factory.resetBudget(projectId),
    onSuccess: (status) => {
      queryClient.setQueryData(factoryKeys.status(projectId), status);
      void queryClient.invalidateQueries({ queryKey: factoryKeys.all });
      toast.success("Budget reset", { description: "Today's budget counts again from now." });
    },
    onError: (e) => toast.error("Couldn't reset the budget", { description: e.message }),
  });

  return (
    <>
      {link ? (
        <button
          type="button"
          className="text-3xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline disabled:opacity-50"
          onClick={() => setOpen(true)}
          disabled={reset.isPending}
          title="Count today's budget again from now"
          data-testid="factory-budget-reset"
        >
          Reset
        </button>
      ) : (
        <Button
          size={size}
          variant="outline"
          onClick={() => setOpen(true)}
          disabled={reset.isPending}
          data-testid="factory-budget-reset"
        >
          <RotateCcw /> Reset budget
        </Button>
      )}
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Count today's budget again from now?</AlertDialogTitle>
            <AlertDialogDescription>
              Today's spend stays in Usage. What the factory spent so far today stops counting
              toward today's limit, so it can spend up to the daily budget again before the day
              ends. A loop paused for the budget runs again.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => reset.mutate()}>Reset budget</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
