import { isActiveSession, type Project, type Session } from "@codeden/contracts";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { useState } from "react";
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
import { useProjectActions } from "@/lib/project-actions";
import { showsProject } from "@/lib/project-pages";

/** Irreversible disk deletion, distinct from the ordinary Archive flow. */
export function DeleteProjectDialog({
  project,
  sessions,
  open,
  onOpenChange,
}: {
  project: Project;
  sessions: Session[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const actions = useProjectActions();
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false);
  const working = sessions.filter(isActiveSession).length;

  function setOpen(next: boolean) {
    if (busy) return;
    if (!next) setConfirmation("");
    onOpenChange(next);
  }

  async function remove() {
    setBusy(true);
    const onProject = showsProject(pathname, project.id, sessions);
    const done = await actions.deleteFolder(project, confirmation);
    setBusy(false);
    if (!done) return;
    onOpenChange(false);
    setConfirmation("");
    if (onProject) void navigate({ to: "/" });
  }

  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete {project.name} and its files?</AlertDialogTitle>
          <AlertDialogDescription>
            This permanently deletes the entire folder and everything inside it, including source
            files, Git history, and uncommitted changes. This cannot be undone. CodeDen archives the
            project's session history; it does not erase that history.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div className="space-y-3 text-sm">
          <div className="rounded-md border border-destructive/40 bg-destructive/10 p-3">
            <p className="font-medium text-destructive">Folder to delete permanently:</p>
            <p className="mt-1 break-all font-mono">{project.path}</p>
          </div>
          <label className="block space-y-1.5">
            <span>
              Type <strong className="font-mono">{project.name}</strong> to confirm deletion.
            </span>
            <input
              type="text"
              value={confirmation}
              onChange={(event) => setConfirmation(event.target.value)}
              disabled={busy}
              autoComplete="off"
              spellCheck={false}
              className="w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-sm"
              aria-label={`Type ${project.name} to confirm permanent deletion`}
            />
          </label>
          {working > 0 && (
            <p role="status" className="text-status-waiting">
              {working === 1
                ? "1 session is still working or waiting to start. Stop it first."
                : `${working} sessions are still working or waiting to start. Stop them first.`}
            </p>
          )}
          <p className="text-xs text-muted-foreground">
            CodeDen refuses protected locations, linked directories, and paths overlapping other
            projects. If Windows cannot remove every file, deletion may be partial.
          </p>
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={busy || working > 0 || confirmation !== project.name}
            onClick={(event) => {
              event.preventDefault();
              void remove();
            }}
          >
            {busy ? "Deleting…" : "Delete project and files permanently"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
