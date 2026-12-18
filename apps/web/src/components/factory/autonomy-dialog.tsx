import {
  type AutonomyMode,
  type FactoryLimits,
  isFactoryMode,
  type Project,
  ROOT_VISION_FILE,
} from "@codeden/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Check, X } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { toast } from "sonner";
import { CheckRemoteButton } from "@/components/github/remote-check";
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
import { factoryKeys, modeErrorText, useFactoryStatus, useVision } from "@/lib/factory";
import { cn } from "@/lib/utils";
import { hasBudget, LimitsEditor, type TuningDraft, tuningDraft } from "./limits-editor";
import { MODE_LABEL, MODES } from "./meta";

export function ExperimentalBadge({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        "rounded-full border border-primary/30 px-1.5 py-px text-3xs font-normal text-primary",
        className,
      )}
    >
      experimental
    </span>
  );
}

function Requirement({ ok, children }: { ok: boolean; children: ReactNode }) {
  return (
    <li className="flex items-start gap-2 text-xs" data-ok={ok}>
      <span
        className={cn(
          "mt-px flex size-4 shrink-0 items-center justify-center rounded-full",
          ok ? "bg-status-done/15 text-status-done" : "bg-status-failed/12 text-status-failed",
        )}
      >
        {ok ? <Check className="size-3" /> : <X className="size-3" />}
      </span>
      <span className="min-w-0">{children}</span>
    </li>
  );
}

/**
 * Pick a project's autonomy mode (§10.1). The software and dark factory are experimental and need
 * a GitHub project, a vision file and limits with a daily budget; the dialog shows what is
 * missing and edits the limits in place.
 */
export function AutonomyDialog({
  project,
  open,
  onOpenChange,
  initialMode,
}: {
  project: Project;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialMode?: AutonomyMode;
}) {
  const client = useClient();
  const queryClient = useQueryClient();
  const vision = useVision(project.id);
  const [mode, setMode] = useState<AutonomyMode>(initialMode ?? project.autonomyMode);
  const [confirmLocal, setConfirmLocal] = useState(false);
  const [limits, setLimits] = useState<FactoryLimits>(project.factoryLimits);
  // The loop's merge-check tuning (saved with the limits).
  const status = useFactoryStatus(project.id, open);
  const savedTuning = status.data?.tuning;
  const [tuning, setTuning] = useState<TuningDraft | null>(null);
  useEffect(() => {
    if (!open) return;
    setMode(initialMode ?? project.autonomyMode);
    setLimits(project.factoryLimits);
    setConfirmLocal(false);
  }, [open, initialMode, project.autonomyMode, project.factoryLimits]);
  useEffect(() => {
    if (open && savedTuning) setTuning(tuningDraft(savedTuning));
    if (!open) setTuning(null);
  }, [open, savedTuning]);

  const factory = isFactoryMode(mode);
  const github = project.kind === "github";
  const visionOk = vision.data?.exists ?? false;
  const budgetOk = hasBudget(limits);
  const local = status.data?.local;
  const localReady = Boolean(
    (local?.previewAvailable || local?.activationAvailable) && mode === "software_factory",
  );
  const needsConsent = Boolean(
    factory &&
      local?.activationAvailable &&
      (!local.previewAvailable || mode !== project.autonomyMode),
  );
  const ready =
    !factory || ((github || localReady) && visionOk && budgetOk && (!needsConsent || confirmLocal));
  const same = mode === project.autonomyMode;

  const save = useMutation({
    mutationFn: () =>
      client.factory.setMode(project.id, {
        mode,
        ...(factory ? { limits, ...(tuning ? { tuning } : {}) } : {}),
        ...(needsConsent && confirmLocal ? { localActivation: true as const } : {}),
      }),
    onSuccess: (res) => {
      toast.success(
        same ? "Settings saved" : `${project.name} switched to ${MODE_LABEL[res.mode]}`,
      );
      void queryClient.invalidateQueries({ queryKey: factoryKeys.all });
      onOpenChange(false);
    },
    onError: (e) => toast.error("Couldn't change the mode", { description: modeErrorText(e) }),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[90vh] flex-col sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Project mode</DialogTitle>
          <DialogDescription>
            How much {project.name} runs on its own. Protected areas always come back to you.
          </DialogDescription>
        </DialogHeader>
        <div className="-mx-4 min-h-0 flex-1 space-y-5 overflow-y-auto px-4 pb-1">
          <div className="grid gap-2 sm:grid-cols-2" data-testid="autonomy-modes">
            {MODES.map((m) => (
              <button
                key={m.id}
                type="button"
                aria-pressed={mode === m.id}
                onClick={() => setMode(m.id)}
                className={cn(
                  "flex flex-col gap-1 rounded-lg border border-border bg-card px-3 py-2.5 text-left transition-colors hover:border-primary/40",
                  mode === m.id && "border-primary/60 bg-primary/[0.05] ring-1 ring-primary/30",
                )}
              >
                <span className="flex items-center gap-2 text-[13px] font-medium">
                  {m.label}
                  {m.experimental && <ExperimentalBadge />}
                  {project.autonomyMode === m.id && (
                    <span className="ml-auto text-3xs font-normal text-muted-foreground">
                      Current
                    </span>
                  )}
                </span>
                <span className="text-2xs leading-snug text-muted-foreground">{m.summary}</span>
              </button>
            ))}
          </div>
          {factory && (
            <section>
              <h3 className="text-[13px] font-semibold">Before it can run</h3>
              <ul
                className="mt-2 grid gap-1.5 rounded-lg border border-border bg-card px-3 py-2.5"
                data-testid="mode-requirements"
              >
                {local ? (
                  <Requirement ok={localReady}>
                    Native local Git factory —{" "}
                    {localReady
                      ? "explicit local activation available"
                      : "not available for this mode"}
                  </Requirement>
                ) : (
                  <Requirement ok={github}>
                    A GitHub project{" "}
                    <span className="text-muted-foreground">
                      {project.kind === "github"
                        ? `(${project.github.owner}/${project.github.repo})`
                        : "— this folder has no GitHub remote, so there are no issues or PRs to merge"}
                    </span>
                    {project.kind !== "github" && (
                      <CheckRemoteButton
                        projectId={project.id}
                        layout="inline"
                        className="mt-1.5"
                      />
                    )}
                  </Requirement>
                )}
                <Requirement ok={visionOk}>
                  A vision file{" "}
                  <code className="font-mono text-3xs text-muted-foreground">
                    {project.visionPath}
                  </code>
                  {!visionOk && (
                    <>
                      {" "}
                      <span className="text-muted-foreground">
                        (or <code className="font-mono text-3xs">{ROOT_VISION_FILE}</code> at the
                        root)
                      </span>{" "}
                      <Link
                        to="/projects/$projectId/vision"
                        params={{ projectId: project.id }}
                        className="text-primary hover:underline"
                      >
                        Write the vision →
                      </Link>
                    </>
                  )}
                </Requirement>
                <Requirement ok={budgetOk}>
                  A daily budget <span className="text-muted-foreground">(below)</span>
                </Requirement>
              </ul>
              <p className="mt-3 text-3xs leading-relaxed text-muted-foreground">
                {local
                  ? "Local issues use isolated Git worktrees, an independent review and local checks. Activation requires committed vision and checks, a clean base and explicit OpenCode models. Automatic merges are opt-in and subject to local policy checks."
                  : "Issues are classified as a bug, a feature or a docs change and each runs its own pipeline: reproduce, fix and review a bug; analyze, implement and review a feature; change the docs. Every pull request carries its test results, and screenshots for UI changes."}
              </p>
              {needsConsent && (
                <label className="flex items-start gap-2 text-xs">
                  <input
                    type="checkbox"
                    checked={confirmLocal}
                    onChange={(event) => setConfirmLocal(event.target.checked)}
                  />
                  Enable native execution on this local repository. I understand the server checks
                  readiness and that this is not an operating-system network sandbox.
                </label>
              )}
            </section>
          )}
          {factory && (
            <LimitsEditor
              limits={limits}
              onChange={setLimits}
              tuning={tuning ?? undefined}
              onTuningChange={setTuning}
              githubLogin={status.data?.githubLogin ?? null}
              dark={mode === "dark_factory"}
              projectId={project.id}
            />
          )}
          {!factory && isFactoryMode(project.autonomyMode) && (
            <p className="text-2xs text-muted-foreground">
              Leaving the {MODE_LABEL[project.autonomyMode].toLowerCase()} stops the factory loop;
              its open pull requests stay open for you.
            </p>
          )}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            disabled={!ready || save.isPending || (same && !factory)}
            onClick={() => save.mutate()}
          >
            {same ? "Save settings" : `Switch to ${MODE_LABEL[mode]}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
