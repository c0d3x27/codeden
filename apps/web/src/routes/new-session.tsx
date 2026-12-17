import type { AutonomyLevel } from "@codeden/contracts";
import { Bug, FolderX, GitPullRequest, ListChecks } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { EmptyState } from "@/components/common/bits";
import { Composer } from "@/components/composer/composer";
import { DraftOptions } from "@/components/composer/draft-options";
import { useEnabledProviders } from "@/components/composer/model-picker/use-model-settings";
import { useProjectProviders } from "@/components/composer/model-picker/use-project-models";
import { ProjectConfigProblems } from "@/components/composer/project-config-problems";
import { ConflictCard } from "@/components/project/conflict-card";
import { NewSessionHeader } from "@/components/project/new-session-header";
import { useStartDraft } from "@/components/project/use-start-draft";
import { Logo } from "@/components/shell/logo";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { resolveDraftChoice } from "@/lib/new-session";
import { useProject, useProjectChecks, useSnapshot, useSnapshotData } from "@/lib/queries";
import { getDraft, newSessionDraftKey, useComposerStore } from "@/stores/composer";
import { getNewSessionDraft, useNewSessionStore } from "@/stores/new-session";

/**
 * New session (§13): a draft that looks and works like a session, with the session composer
 * (pickers, attachments, `@` and `/`, the send keys). Nothing exists until the first send starts
 * the session; the draft (text, options, work key) is kept in the browser until then.
 */
export function NewSessionPage({ projectId }: { projectId: string }) {
  const loaded = useSnapshot().data !== undefined;
  const project = useProject(projectId);
  // Providers turned off in Settings → Providers are never the default.
  const runnerProviders = useEnabledProviders(useSnapshotData((s) => s.runner.providers, []));
  // The project's own model lists, so its default and its config's models resolve (#643).
  const { providers } = useProjectProviders(projectId, runnerProviders);
  const defaultAutonomy = useSnapshotData<AutonomyLevel>(
    (s) => s.settings.autonomy.default,
    "auto",
  );
  // Settings → Providers → Agent sessions: provider, model and effort.
  const agent = useSnapshotData((s) => s.settings.providers.agent, null);
  const draft = useNewSessionStore((s) => getNewSessionDraft(s, projectId));
  const { setChoice, setWorkKey } = useNewSessionStore.getState();
  const resolved = useMemo(
    () =>
      resolveDraftChoice(draft.choice, {
        providers,
        project,
        agent,
        defaultAutonomy,
      }),
    [draft.choice, providers, project, agent, defaultAutonomy],
  );
  const policy = useSnapshotData((s) => s.settings.worktrees, null);
  const canSubscribe =
    policy?.boxDeviceLogin &&
    resolved.provider?.capabilities.boxLogin === "device" &&
    (policy.remoteOnly === "off" ? project?.execution.backend : policy.remoteOnly) ===
      "upstash-box";
  const [subscription, setSubscription] = useState(false);
  const start = useStartDraft(projectId, resolved, draft.workKey, !!canSubscribe && subscription);
  const { checks, problems } = useProjectChecks(projectId);

  // Open ready to type, like a session.
  useEffect(() => useComposerStore.getState().focus(), []);

  // Nothing until the snapshot has loaded, so a cold start never flashes "not found".
  if (!loaded) return <Skeleton className="mx-auto my-auto h-40 w-4/5 max-w-xl rounded-2xl" />;
  if (!project) {
    return (
      <EmptyState icon={<FolderX />} title="Project not found" className="flex-1">
        It may have been archived.
      </EmptyState>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="new-session">
      <NewSessionHeader
        project={project}
        workKey={draft.workKey}
        onWorkKey={(key) => setWorkKey(projectId, key)}
      />
      <div className="workspace-enter flex min-h-0 flex-1 flex-col overflow-y-auto scroll-thin bg-[radial-gradient(ellipse_50%_55%_at_50%_0%,var(--glow),transparent)]">
        <div className="my-auto flex shrink-0 flex-col pb-5">
          <div className="mx-auto flex max-w-xl flex-col items-center gap-2 px-4 py-6 text-center sm:py-8">
            <Logo className="mb-2 size-12" />
            <h2 className="text-2xl font-semibold tracking-tight sm:text-[28px]">
              What should we work on?
            </h2>
            <p className="text-sm text-muted-foreground wrap-anywhere">
              {project.name} ·{" "}
              {resolved.workspace === "repo_root"
                ? "This isn't a git repository. The agent works directly in the project folder."
                : "The agent gets its own worktree and branch when you send."}
            </p>
            <div className="mt-3 flex flex-wrap justify-center gap-2">
              {[
                {
                  icon: ListChecks,
                  label: "Plan a change",
                  text: "Plan the following change before editing any files. ",
                },
                {
                  icon: Bug,
                  label: "Fix a test",
                  text: "Find the cause of this failing test, fix it and verify the result. ",
                },
                {
                  icon: GitPullRequest,
                  label: "Review changes",
                  text: "Review the latest changes for regressions and missing tests. ",
                },
              ].map(({ icon: Icon, label, text }) => (
                <Button
                  type="button"
                  key={label}
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    const key = newSessionDraftKey(projectId);
                    const store = useComposerStore.getState();
                    const current = getDraft(store, key).text;
                    store.setText(key, current ? `${current}\n${text}` : text);
                    store.focus();
                  }}
                >
                  <Icon />
                  {label}
                </Button>
              ))}
            </div>
          </div>
          {start.conflict && (
            <div className="mx-auto w-full max-w-[46rem] px-3 pb-2 sm:px-6">
              <ConflictCard
                conflict={start.conflict}
                decideWith={start.decide}
                onResolved={start.onConflictResolved}
                startBlocked={start.startBlocked}
                replace
              />
            </div>
          )}
          {problems.length > 0 && (
            <div className="mx-auto w-full max-w-[46rem] px-3 pb-2 sm:px-6">
              <ProjectConfigProblems problems={problems} />
            </div>
          )}
          {canSubscribe && (
            <label className="mx-auto flex w-full max-w-[46rem] items-start gap-2 px-3 pb-2 text-xs sm:px-6">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={subscription}
                onChange={(e) => setSubscription(e.target.checked)}
              />
              <span>
                <strong>Use my subscription</strong>
                <span className="block text-muted-foreground">
                  {subscription
                    ? "Sign in on the Box. This task will never fall back to API billing."
                    : "Server credentials may incur API charges. Without a key, CodeDen asks you to sign in."}{" "}
                  Box charges are separate.
                </span>
              </span>
            </label>
          )}
          <Composer
            draftKey={newSessionDraftKey(projectId)}
            source={{ kind: "project", projectId, provider: resolved.provider?.id ?? null }}
            placeholder="Describe the task — @ to mention files, / for commands and skills"
            options={
              <DraftOptions
                // The runner's lists: the picker swaps in the project's own itself.
                providers={runnerProviders}
                choice={draft.choice}
                resolved={resolved}
                checks={checks}
                projectId={projectId}
                projectPath={project.path}
                onChange={(choice) => setChoice(projectId, choice)}
              />
            }
            sending={start.sending}
            onSend={(input) => start.send(input)}
          />
        </div>
      </div>
    </div>
  );
}
