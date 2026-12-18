import type { LocalCheckRun, LocalMergeAttempt } from "@codeden/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useClient } from "@/lib/api";
import { factoryKeys } from "@/lib/factory";

export function LocalCheckRecovery({ run, enabled }: { run: LocalCheckRun; enabled: boolean }) {
  const client = useClient();
  const queryClient = useQueryClient();
  const [confirmed, setConfirmed] = useState(false);
  const id = run.revision.ref.projectId;
  const recovery = useMutation({
    mutationFn: () =>
      client.factory.recoverLocalCheck(id, {
        runId: run.id,
        expectedWorktreePath: run.worktreePath,
        confirmed: true,
      }),
    onSuccess: () => {
      setConfirmed(false);
      toast.success("Check recovery recorded; a fresh check suite is required");
    },
    onError: (error: Error) => toast.error(error.message),
    onSettled: () => void queryClient.invalidateQueries({ queryKey: factoryKeys.status(id) }),
  });
  return (
    <div className="space-y-2 rounded-lg border p-3 text-sm">
      <p>
        Interrupted check {run.id} · {run.state}
      </p>
      {run.worktreePath && (
        <p className="break-all font-mono text-xs">Retained worktree: {run.worktreePath}</p>
      )}
      <label className="flex items-start gap-2">
        <input
          type="checkbox"
          checked={confirmed}
          disabled={!enabled || recovery.isPending}
          onChange={(event) => setConfirmed(event.target.checked)}
        />
        I verified the old check process has exited and its retained worktree is absent and
        unregistered.
      </label>
      <Button
        size="sm"
        variant="outline"
        disabled={!enabled || !confirmed || recovery.isPending}
        onClick={() => recovery.mutate()}
      >
        Recover interrupted check
      </Button>
    </div>
  );
}

export function LocalMergeRecovery({
  attempt,
  enabled,
}: {
  attempt: LocalMergeAttempt;
  enabled: boolean;
}) {
  const client = useClient();
  const queryClient = useQueryClient();
  const [confirmed, setConfirmed] = useState(false);
  const [head, setHead] = useState("");
  const id = attempt.revision.ref.projectId;
  const recovery = useMutation({
    mutationFn: () =>
      client.factory.reconcileLocalMerge(id, {
        attemptId: attempt.id,
        expectedHead: head.trim(),
        confirmed: true,
      }),
    onSuccess: (result) => {
      setConfirmed(false);
      toast.success(`Merge reconciled: ${result.attempt.state}`);
    },
    onError: (error: Error) => toast.error(error.message),
    onSettled: () => void queryClient.invalidateQueries({ queryKey: factoryKeys.status(id) }),
  });
  const valid =
    head.trim() === attempt.revision.headSha ||
    (attempt.state !== "merged" && head.trim() === attempt.revision.baseSha);
  return (
    <div className="space-y-2 rounded-lg border p-3 text-sm">
      <p>
        Merge recovery · change #{attempt.revision.ref.number} · {attempt.state}
      </p>
      <p className="break-all font-mono text-xs">Before: {attempt.revision.baseSha}</p>
      <p className="break-all font-mono text-xs">After: {attempt.revision.headSha}</p>
      <label className="flex items-start gap-2">
        <input
          type="checkbox"
          checked={confirmed}
          disabled={!enabled || recovery.isPending}
          onChange={(event) => setConfirmed(event.target.checked)}
        />
        I verified all old Git processes and external checkout writers have stopped.
      </label>
      <Input
        aria-label="Observed checkout HEAD"
        placeholder="Paste the actual git rev-parse HEAD"
        value={head}
        disabled={!enabled || recovery.isPending}
        onChange={(event) => setHead(event.target.value)}
      />
      <Button
        size="sm"
        variant="outline"
        disabled={!enabled || !confirmed || !valid || recovery.isPending}
        onClick={() => recovery.mutate()}
      >
        Reconcile interrupted merge
      </Button>
    </div>
  );
}
