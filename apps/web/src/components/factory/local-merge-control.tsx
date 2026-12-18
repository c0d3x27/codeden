import type { LocalChangeRevision } from "@codeden/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useClient } from "@/lib/api";
import { factoryKeys } from "@/lib/factory";

/** Confirmation is tied to the displayed immutable revision; the server rechecks all evidence. */
export function LocalMergeControl({
  revision,
  enabled,
}: {
  revision: LocalChangeRevision;
  enabled: boolean;
}) {
  const client = useClient();
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const id = revision.ref.projectId;
  const merge = useMutation({
    mutationFn: () => client.factory.mergeLocalChange(id, revision),
    onSuccess: (result) => {
      setConfirming(false);
      if (result.attempt.state === "merged" && result.issueClosed) {
        toast.success("Local change merged and issue closed");
      } else {
        toast.error("Local merge or issue closure needs inspection");
      }
    },
    onError: (error: Error) => toast.error(error.message),
    onSettled: () => void queryClient.invalidateQueries({ queryKey: factoryKeys.status(id) }),
  });
  return (
    <div className="mt-2 space-y-2">
      {confirming ? (
        <>
          <p>
            Merge generation {revision.generation} at {revision.headSha.slice(0, 12)}? Confirm that
            no external process or terminal is modifying the base checkout.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={!enabled || merge.isPending} onClick={() => merge.mutate()}>
              Confirm merge
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={merge.isPending}
              onClick={() => setConfirming(false)}
            >
              Cancel
            </Button>
          </div>
        </>
      ) : (
        <Button
          size="sm"
          variant="outline"
          disabled={!enabled || merge.isPending}
          onClick={() => setConfirming(true)}
        >
          Merge local change
        </Button>
      )}
    </div>
  );
}
