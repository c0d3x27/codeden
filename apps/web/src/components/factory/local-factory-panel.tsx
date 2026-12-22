import { type FactoryStatus, isFactoryMode, type Project } from "@codeden/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useClient } from "@/lib/api";
import { factoryKeys } from "@/lib/factory";
import { AutonomyDialog } from "./autonomy-dialog";
import { LocalIssueDetails } from "./local-issue-details";
import { LocalMergeControl } from "./local-merge-control";
import { LocalCheckRecovery, LocalMergeRecovery } from "./local-recovery-controls";
import { LocalReviewRetry } from "./local-review-retry";

/** Real native issue and revision evidence. No GitHub-shaped placeholder objects. */
export function LocalFactoryPanel({
  project,
  status,
  focusIssueNumber,
}: {
  project: Project;
  status: FactoryStatus;
  focusIssueNumber?: number;
}) {
  const local = status.local;
  const client = useClient();
  const queryClient = useQueryClient();
  const [settings, setSettings] = useState(false);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const refresh = () =>
    void queryClient.invalidateQueries({ queryKey: factoryKeys.status(project.id) });
  const fail = (error: Error) => toast.error(error.message);
  const create = useMutation({
    mutationFn: () =>
      client.factory.createLocalIssue(project.id, { title: title.trim(), body, labels: [] }),
    onSuccess: () => {
      setTitle("");
      setBody("");
      refresh();
    },
    onError: fail,
  });
  const tick = useMutation({
    mutationFn: () => client.factory.tick(project.id),
    onSuccess: (next) => queryClient.setQueryData(factoryKeys.status(project.id), next),
    onError: fail,
  });
  const scout = useMutation({
    mutationFn: () => client.factory.runScout(project.id),
    onSuccess: refresh,
    onError: fail,
  });
  const stop = useMutation({
    mutationFn: () => client.factory.killSwitch({ projectId: project.id }, !status.killSwitch),
    onSuccess: refresh,
    onError: fail,
  });
  const drain = useMutation({
    mutationFn: () =>
      client.factory.killSwitch({ projectId: project.id }, !status.drain, {
        mode: "drain",
      }),
    onSuccess: refresh,
    onError: fail,
  });
  const resume = useMutation({
    mutationFn: () => client.factory.resume(project.id),
    onSuccess: refresh,
    onError: fail,
  });
  if (!local) return null;
  const issues = local.issues.filter(
    (issue) => focusIssueNumber === undefined || issue.ref.number === focusIssueNumber,
  );
  const changes = local.changes.filter(
    ({ change }) => focusIssueNumber === undefined || change.issueNumber === focusIssueNumber,
  );
  const running = isFactoryMode(status.mode);
  const stopped = status.killSwitch || status.globalKillSwitch;
  const blockedIssue = local.pipeline?.state === "blocked" ? local.pipeline.issue?.number : null;
  const retryAssignment = local.assignments?.find(
    (entry) => entry.issueNumber === blockedIssue && entry.reviewRetryAvailable,
  );
  const retryChange = local.changes.find(({ change }) => change.issueNumber === blockedIssue);
  return (
    <section
      className="space-y-4 rounded-xl border border-border bg-card p-4"
      data-testid="local-factory-panel"
    >
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-medium">Local factory</h2>
          <p className="text-xs text-muted-foreground">Native Git and local issue tracking</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={() => setSettings(true)}>
            Settings
          </Button>
          <Button size="sm" variant="outline" asChild>
            <Link to="/projects/$projectId/vision" params={{ projectId: project.id }}>
              Vision
            </Link>
          </Button>
          {running && (
            <>
              <Button
                size="sm"
                variant="outline"
                disabled={stopped || tick.isPending || !local.previewAvailable}
                onClick={() => tick.mutate()}
              >
                Check now
              </Button>
              {status.mode === "dark_factory" && local.previewAvailable && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={
                    stopped ||
                    Boolean(status.drain) ||
                    scout.isPending ||
                    status.loopState === "paused" ||
                    local.scout?.state === "running" ||
                    local.issues.some((issue) => issue.state === "open") ||
                    status.activeSessions > 0
                  }
                  onClick={() => scout.mutate()}
                >
                  Run scout now
                </Button>
              )}
              {local.previewAvailable && !stopped && status.loopState === "paused" && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={resume.isPending}
                  onClick={() => resume.mutate()}
                >
                  Resume factory
                </Button>
              )}
              {local.previewAvailable && !stopped && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={drain.isPending || stop.isPending}
                  onClick={() => drain.mutate()}
                >
                  {status.drain ? "Cancel drain" : "Finish current work, then stop"}
                </Button>
              )}
              <Button
                size="sm"
                variant={status.killSwitch ? "outline" : "destructive"}
                disabled={stop.isPending}
                onClick={() => stop.mutate()}
              >
                {status.killSwitch ? "Release kill switch" : "Stop now"}
              </Button>
            </>
          )}
        </div>
      </header>
      {!local.previewAvailable && (
        <p role="status" className="text-sm text-muted-foreground">
          {local.activationAvailable
            ? "The factory is off. Activate it once the vision and checks are committed."
            : "Factory activation is not available yet. Local issues can be prepared without dispatching agents."}
        </p>
      )}
      <div className="rounded-lg border border-border p-3 text-sm">
        <p className="font-medium capitalize">{local.pipeline?.state ?? "Not started"}</p>
        <p className="text-muted-foreground">
          {local.pipeline?.detail ?? "No local pipeline step recorded."}
        </p>
        {retryAssignment?.reviewerSessionId && retryChange && (
          <LocalReviewRetry
            key={retryAssignment.reviewerSessionId}
            revision={retryChange.change.revision}
            reviewerSessionId={retryAssignment.reviewerSessionId}
            enabled={
              local.previewAvailable &&
              running &&
              !stopped &&
              !project.archivedAt &&
              !status.drain &&
              status.loopState !== "paused" &&
              status.activeSessions === 0 &&
              !local.unfinishedChecks &&
              !local.merges.some((m) => m.state === "prepared" || m.state === "uncertain")
            }
          />
        )}
        <p className="mt-1 text-xs">
          {status.activeSessions} active agents · {status.spendToday.tokens.toLocaleString()} tokens
          today · {status.mergesToday} merges today
        </p>
        {local.scout && (
          <p className="mt-1 text-xs">
            Scout: {local.scout.state} · {local.scout.filed} issues filed
            {local.scout.detail ? ` · ${local.scout.detail}` : ""}
          </p>
        )}
        {status.drain && (
          <p className="text-status-waiting">
            Draining {status.drain.inFlight} assigned issues. No new builds will start.
          </p>
        )}
        {status.globalKillSwitch && (
          <p className="text-status-waiting">Global kill switch is on.</p>
        )}
        {local.unfinishedChecks && (
          <p className="text-status-waiting">Local checks or checkout cleanup are unfinished.</p>
        )}
      </div>
      <form
        className="space-y-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (title.trim() && !create.isPending) create.mutate();
        }}
      >
        <h3 className="text-sm font-medium">New local issue</h3>
        <Input
          aria-label="Issue title"
          placeholder="Issue title"
          maxLength={200}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
        <Textarea
          aria-label="Issue description"
          placeholder="Requirements and acceptance criteria"
          maxLength={65536}
          value={body}
          onChange={(e) => setBody(e.target.value)}
        />
        <Button
          type="submit"
          size="sm"
          disabled={!title.trim() || create.isPending || Boolean(project.archivedAt)}
        >
          Create issue
        </Button>
      </form>
      <div className="space-y-2">
        <h3 className="text-sm font-medium">
          Issues ({local.issues.filter((issue) => issue.state === "open").length} open)
        </h3>
        {local.issues.length === 0 && (
          <p className="text-xs text-muted-foreground">No local issues yet.</p>
        )}
        {issues.map((issue) => (
          <LocalIssueDetails
            initiallyOpen={focusIssueNumber === issue.ref.number}
            key={`${issue.ref.number}:${issue.updatedAt}`}
            issue={issue}
            readOnly={Boolean(project.archivedAt)}
            canEdit={status.activeSessions === 0}
            canReplace={
              local.previewAvailable &&
              status.killSwitch &&
              !project.archivedAt &&
              status.activeSessions === 0 &&
              !local.unfinishedChecks &&
              !local.merges.some((m) => m.state === "prepared" || m.state === "uncertain")
            }
            canReopen={
              !issue.supersededBy &&
              !local.changes.some(
                ({ change }) =>
                  change.issueNumber === issue.ref.number &&
                  local.merges.some(
                    (merge) =>
                      merge.state === "merged" &&
                      merge.revision.ref.number === change.revision.ref.number,
                  ),
              )
            }
          />
        ))}
      </div>
      <div className="space-y-2">
        <h3 className="text-sm font-medium">Changes and evidence</h3>
        {local.changes.length === 0 && (
          <p className="text-xs text-muted-foreground">No published changes.</p>
        )}
        {changes.map(({ change, reviews, check }) => (
          <details
            key={change.revision.ref.number}
            className="rounded-lg border border-border p-3 text-sm"
          >
            <summary className="cursor-pointer">
              Change #{change.revision.ref.number} · {change.title}
            </summary>
            <p className="mt-2 break-all font-mono text-xs">
              {change.revision.baseSha} → {change.revision.headSha}
            </p>
            <p>
              Generation {change.revision.generation} · issue #{change.issueNumber}
            </p>
            {reviews.length === 0 && <p>No review yet.</p>}
            {reviews.map((review) => (
              <div
                key={review.reviewer.kind === "owner" ? "owner" : review.reviewer.sessionId}
                className="mt-2 whitespace-pre-wrap break-words"
              >
                <strong>{review.verdict}</strong>
                <p>{review.body}</p>
              </div>
            ))}
            <p className="mt-2 font-medium">Checks: {check?.state ?? "not run"}</p>
            {check?.detail && <p>{check.detail}</p>}
            {local.previewAvailable && running && (
              <LocalMergeControl
                key={`${change.revision.generation}:${change.revision.baseSha}:${change.revision.headSha}`}
                revision={change.revision}
                enabled={
                  !stopped &&
                  !project.archivedAt &&
                  status.activeSessions === 0 &&
                  status.loopState !== "paused" &&
                  !status.drain &&
                  local.issues.some(
                    (issue) =>
                      issue.ref.number === change.issueNumber &&
                      issue.state === "open" &&
                      issue.title === change.title &&
                      issue.body === change.body,
                  ) &&
                  check?.state === "passed" &&
                  reviews.some((review) => review.verdict === "approve") &&
                  !reviews.some((review) => review.verdict === "request_changes") &&
                  !local.unfinishedChecks &&
                  !local.merges.some(
                    (merge) =>
                      merge.state === "prepared" ||
                      merge.state === "uncertain" ||
                      (merge.state === "merged" &&
                        merge.revision.ref.number === change.revision.ref.number),
                  )
                }
              />
            )}
            {check && check.results.length > 0 && (
              <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-words text-xs">
                {check.results
                  .map((result) =>
                    [
                      `${result.command} — ${result.status}`,
                      `Exit code: ${result.exitCode ?? "none"}`,
                      result.truncated ? "(Output truncated)" : "",
                      result.output ?? "",
                    ]
                      .filter(Boolean)
                      .join("\n"),
                  )
                  .join("\n\n")}
              </pre>
            )}
          </details>
        ))}
      </div>
      <div className="space-y-2">
        <h3 className="text-sm font-medium">Merge history</h3>
        {local.merges.length === 0 && (
          <p className="text-xs text-muted-foreground">No local merges.</p>
        )}
        {local.merges.map((merge) => (
          <p key={merge.id} className="break-words text-sm">
            Change #{merge.revision.ref.number} · generation {merge.revision.generation} ·{" "}
            {merge.state}
            {merge.detail ? ` — ${merge.detail}` : ""}
          </p>
        ))}
      </div>
      {local.previewAvailable && (
        <div className="space-y-2">
          <h3 className="text-sm font-medium">Interrupted operations</h3>
          <p className="text-xs text-muted-foreground">
            Stop the factory before recovery. Confirm old processes have exited. Recovery never
            deletes a checkout, replays a merge or marks a check as passed.
          </p>
          {local.recoverableChecks.map((run) => (
            <LocalCheckRecovery
              key={`${run.id}:${run.state}:${run.worktreePath ?? ""}`}
              run={run}
              enabled={status.killSwitch && status.activeSessions === 0 && !project.archivedAt}
            />
          ))}
          {local.merges
            .filter(
              (merge) =>
                merge.state === "prepared" ||
                merge.state === "uncertain" ||
                (merge.state === "merged" &&
                  local.changes.some(
                    ({ change }) =>
                      change.revision.ref.number === merge.revision.ref.number &&
                      change.revision.generation === merge.revision.generation &&
                      local.issues.some(
                        (issue) =>
                          issue.ref.number === change.issueNumber && issue.state === "open",
                      ),
                  )),
            )
            .map((attempt) => (
              <LocalMergeRecovery
                key={`${attempt.id}:${attempt.state}`}
                attempt={attempt}
                enabled={status.killSwitch && status.activeSessions === 0 && !project.archivedAt}
              />
            ))}
        </div>
      )}
      <AutonomyDialog
        project={project}
        open={settings}
        onOpenChange={setSettings}
        initialMode={
          isFactoryMode(project.autonomyMode) ? project.autonomyMode : "software_factory"
        }
      />
    </section>
  );
}
