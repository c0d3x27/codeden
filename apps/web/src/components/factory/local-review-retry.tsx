import type { LocalChangeRevision } from "@codeden/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useClient } from "@/lib/api";
import { factoryKeys } from "@/lib/factory";

/** A separate owner confirmation retries the assigned reviewer, not the builder or merge. */
export function LocalReviewRetry({
  revision,
  reviewerSessionId,
  enabled,
}: {
  revision: LocalChangeRevision;
  reviewerSessionId: string;
  enabled: boolean;
}) {
  const client = useClient();
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const id = revision.ref.projectId;
  const retry = useMutation({
    mutationFn: () =>
      client.factory.retryLocalReview(id, { revision, reviewerSessionId, confirmed: true }),
    onSuccess: () => {
      setConfirming(false);
      toast.success("Independent reviewer retry started");
    },
    onError: (error: Error) => toast.error(error.message),
    onSettled: () => void queryClient.invalidateQueries({ queryKey: factoryKeys.status(id) }),
  });
  return (
    <div className="mt-2 space-y-2">
      {confirming ? (
        <>
          <p>
            Retry the assigned read-only reviewer once for generation {revision.generation} at{" "}
            {revision.headSha.slice(0, 12)}? The reviewer must submit its own verdict and checks
            must still pass.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={!enabled || retry.isPending} onClick={() => retry.mutate()}>
              Confirm reviewer retry
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={retry.isPending}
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
          disabled={!enabled || retry.isPending || retry.isSuccess}
          onClick={() => setConfirming(true)}
        >
          Retry reviewer
        </Button>
      )}
    </div>
  );
}
