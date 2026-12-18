import type { FactoryStatus } from "@codeden/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { MonitorPlay, Radar, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { IconAction } from "@/components/common/icon-action";
import { Button } from "@/components/ui/button";
import { useClient } from "@/lib/api";
import { factoryKeys } from "@/lib/factory";
import { checkNowHelp, LOOP_LABEL } from "./meta";

/**
 * "Check now" and, in a dark factory, "Run scout now" on the factory panel (§10.1). Both return
 * the fresh status, which replaces the cached one.
 */
export function FactoryRunButtons({ f, stopped }: { f: FactoryStatus; stopped: boolean }) {
  const client = useClient();
  const queryClient = useQueryClient();
  const show = (s: FactoryStatus) => queryClient.setQueryData(factoryKeys.status(f.projectId), s);
  const check = useMutation({
    mutationFn: () => client.factory.tick(f.projectId),
    onSuccess: (s) => {
      show(s);
      toast.success(`Checked: loop ${LOOP_LABEL[s.loopState].label.toLowerCase()}`);
    },
    onError: (e) => toast.error("Couldn't check the factory", { description: e.message }),
  });
  const scout = useMutation({
    mutationFn: () => client.factory.runScout(f.projectId),
    onSuccess: (s) => {
      show(s);
      toast.success("Scout round started", {
        description: f.local
          ? "The local scout inspects the committed vision and repository."
          : "It plans what to review, then its area reviewers look at the app.",
      });
    },
    onError: (e) => {
      toast.error("Couldn't start the scout", { description: e.message });
      void queryClient.invalidateQueries({ queryKey: factoryKeys.status(f.projectId) });
    },
  });
  const blocked = f.local
    ? !f.local.previewAvailable ||
      stopped ||
      f.drain ||
      f.activeSessions > 0 ||
      f.local.scout?.state === "running" ||
      f.local.issues.some((i) => i.state === "open")
      ? "Native scouting requires an activated, idle factory with no open issues."
      : null
    : (f.scout?.runNowBlockedBy ?? null);
  return (
    <>
      <IconAction
        label="Check now"
        hint={
          stopped
            ? "The kill switch is on: the factory doesn't run."
            : f.local
              ? "Advance one native factory step."
              : checkNowHelp(f.mode === "dark_factory")
        }
        disabled={check.isPending || stopped || f.local?.previewAvailable === false}
        onClick={() => check.mutate()}
        testId="factory-check-now"
      >
        <RefreshCw />
      </IconAction>
      {f.mode === "dark_factory" && (f.scout || f.local) && (
        <IconAction
          label="Run scout now"
          hint={
            <>
              <span className="font-medium">Run scout now.</span>{" "}
              {blocked ??
                (f.local
                  ? "Inspect the committed local repository now, without waiting for the schedule."
                  : "Start a scout round without waiting for the schedule or for the queue to run low.")}
            </>
          }
          disabled={scout.isPending || blocked !== null}
          onClick={() => scout.mutate()}
          testId="factory-run-scout"
        >
          <Radar />
        </IconAction>
      )}
    </>
  );
}

/**
 * Opens the Factory view (`/projects/$projectId/factory/view`): the full-screen live view of the
 * factory. Only offered for projects in a factory mode.
 */
export function OpenFactoryViewButton({
  projectId,
  variant = "ghost",
}: {
  projectId: string;
  variant?: "ghost" | "outline";
}) {
  return (
    <Button size="sm" variant={variant} asChild>
      <Link
        to="/projects/$projectId/factory/view"
        params={{ projectId }}
        data-testid="open-factory-view"
      >
        <MonitorPlay /> Factory view
      </Link>
    </Button>
  );
}
