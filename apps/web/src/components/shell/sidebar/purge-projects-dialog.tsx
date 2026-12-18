import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useClient } from "@/lib/api";
import { snapshotKey } from "@/lib/queries";

/** Deliberately separate from ordinary Delete folder and Archive. Archived projects can retry. */
export function PurgeProjectsDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const client = useClient();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [id, setId] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [processesStopped, setProcessesStopped] = useState(false);
  const [busy, setBusy] = useState(false);
  const projects = useQuery({
    queryKey: ["purge-projects"],
    queryFn: () => client.listPurgeProjects(),
    enabled: open,
    staleTime: 0,
  });
  const inventory = useQuery({
    queryKey: ["purge-preview", id],
    queryFn: () => client.previewProjectPurge(id),
    enabled: open && Boolean(id),
    staleTime: 0,
  });
  const preview = inventory.data;
  const reset = () => {
    setConfirmation("");
    setProcessesStopped(false);
  };
  function close(next: boolean) {
    if (busy) return;
    if (!next) {
      setId("");
      reset();
    }
    onOpenChange(next);
  }
  async function purge() {
    if (
      !preview ||
      preview.projectId !== id ||
      confirmation !== preview.confirmation ||
      !processesStopped ||
      preview.blockers.length ||
      inventory.isFetching
    )
      return;
    setBusy(true);
    try {
      await client.purgeProject(id, {
        confirmation,
        processesStopped: true,
        fingerprint: preview.fingerprint,
      });
      toast.success("Project permanently purged");
      await queryClient.invalidateQueries({ queryKey: snapshotKey });
      await queryClient.invalidateQueries({ queryKey: ["purge-projects"] });
      setId("");
      reset();
      onOpenChange(false);
      void navigate({ to: "/" });
    } catch (error) {
      toast.error("Purge did not complete", {
        description: error instanceof Error ? error.message : String(error),
      });
      reset();
      await inventory.refetch();
      await projects.refetch();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Permanently purge a local project</DialogTitle>
          <DialogDescription>
            Unlike Archive or Delete folder, this removes CodeDen's owned project files and history.
            This cannot be undone. Provider-owned history, backups, logs and independent copies are
            not included. Close all external processes and terminals first.
          </DialogDescription>
        </DialogHeader>
        <label className="space-y-1 text-sm">
          <span className="block font-medium">Project (including archived)</span>
          <select
            className="w-full rounded-md border border-input bg-background p-2"
            value={id}
            disabled={busy || projects.isFetching}
            onChange={(event) => {
              setId(event.target.value);
              reset();
            }}
          >
            <option value="">Select a local project</option>
            {projects.data
              ?.filter((p) => p.kind === "local")
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                  {p.archivedAt ? " (archived)" : ""}
                </option>
              ))}
          </select>
        </label>
        {projects.error && <p role="alert">{projects.error.message}</p>}
        {inventory.isFetching && <p role="status">Checking exact project ownership…</p>}
        {inventory.error && <p role="alert">{inventory.error.message}</p>}
        {preview && preview.projectId === id && (
          <div className="space-y-3 text-sm">
            {preview.pending && (
              <p role="alert" className="text-status-waiting">
                A previous purge is fenced and may be partial. Review the remaining inventory.
              </p>
            )}
            <p className="break-all font-mono">{preview.path}</p>
            <p>
              {preview.sessions} sessions · {preview.artifacts} artifacts · {preview.automations}{" "}
              automation definitions · {preview.events} affected events
            </p>
            <ul className="max-h-40 overflow-y-auto rounded-md border border-border p-2">
              {preview.targets.map((target) => (
                <li key={target.path} className="break-all">
                  {target.kind}: {target.path}
                </li>
              ))}
            </ul>
            {preview.blockers.length > 0 && (
              <ul className="list-disc space-y-1 pl-5 text-destructive">
                {preview.blockers.map((blocker) => (
                  <li key={blocker}>{blocker}</li>
                ))}
              </ul>
            )}
            <Button
              variant="outline"
              size="sm"
              disabled={busy || inventory.isFetching}
              onClick={() => {
                reset();
                void inventory.refetch();
              }}
            >
              Refresh preview
            </Button>
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                checked={processesStopped}
                disabled={busy}
                onChange={(event) => setProcessesStopped(event.target.checked)}
              />
              I have stopped all external processes using this project and its worktrees.
            </label>
            <label className="block space-y-1">
              <span>
                Type <strong>{preview.confirmation}</strong> exactly.
              </span>
              <input
                type="text"
                className="w-full rounded-md border border-input bg-background p-2 font-mono"
                value={confirmation}
                disabled={busy}
                onChange={(event) => setConfirmation(event.target.value)}
                autoComplete="off"
                spellCheck={false}
              />
            </label>
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={() => close(false)}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            disabled={
              busy ||
              inventory.isFetching ||
              Boolean(inventory.error) ||
              !preview ||
              preview.projectId !== id ||
              preview.blockers.length > 0 ||
              confirmation !== preview.confirmation ||
              !processesStopped
            }
            onClick={() => void purge()}
          >
            {busy ? "Purging…" : "Permanently purge"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
