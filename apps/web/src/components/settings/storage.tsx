import type { StorageRow, WorkspaceAction } from "@codeden/contracts";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Copy, HardDrive, RefreshCw } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useClient } from "@/lib/api";
import { copyWithFeedback } from "@/lib/copy";
import { useSnapshotData } from "@/lib/queries";
import { cn } from "@/lib/utils";
import { useLayoutStore } from "@/stores/layout";
import { SettingsSection, useSettings } from "./settings-ui";

const units = 1024 ** 3;
function bytes(n: number) {
  return n >= units ? `${(n / units).toFixed(2)} GiB` : `${Math.ceil(n / 1024 ** 2)} MiB`;
}
const control = "rounded-lg border bg-background text-xs px-2 h-8";
const titles = {
  pin: "Pin",
  unpin: "Unpin",
  save: "Save and release",
  "return-box": "Return to pool",
  "backup-box": "Back up and delete Box",
  release: "Release",
  finish: "Finish and release",
  retire: "Retire branch",
  wake: "Resume",
  pause: "Pause",
  restore: "Restore",
};
const reasons = {
  "return-box":
    "Stop this task, verify a Git backup on the server and clear its clean checkout. The paused Box keeps its sign-in, tools and other files for the next trusted task. Storage charges may apply.",
  release:
    "Clean folders will be checked again before removal. Conversations and recovery references stay available.",
  "backup-box":
    "Stop the session and save Git history, checkpoints, staged, unstaged and untracked files to the server. Review files for secrets first. This deletes the entire Box after verification. Files outside the checkout, provider history and runtime settings are lost. Restoring starts a new billable Box.",
  save: "This stores staged, unstaged and untracked files as Git objects on this machine. Inspect for secrets before saving. Ignored build output is discarded.",
  retire:
    "Remove the verified local branch and keep its protected recovery reference. Remote branches are untouched.",
  restore: "Recreate the saved checkout and run approved setup commands.",
  wake: "Start this runner. Cloud charges may apply.",
  pause: "Stop this runner and retain its disk.",
  finish: "Stop the session and release its clean checkout. The conversation stays available.",
  pin: "Keep this workspace until unpinned.",
  unpin: "Apply the retention policy to this workspace.",
};
type Action = WorkspaceAction["action"];
type Plan = { action: Action; rows: StorageRow[] };

import { PrivateBoxes } from "./private-boxes";
import { Policy } from "./storage-policy";
export function StorageSettings() {
  const client = useClient();
  const projects = useSnapshotData((s) => s.projects, []);
  const {
    settings: { worktrees: policy },
  } = useSettings();
  const query = useQuery({
    queryKey: ["storage"],
    queryFn: () => client.storage(),
    retry: false,
    refetchOnWindowFocus: false,
  });
  const [filter, setFilter] = useState("live");
  const [sort, setSort] = useState("size");
  const [scope, setScope] = useState("");
  const [plan, setPlan] = useState<Plan>();
  const [busy, setBusy] = useState(false);
  const [limit, setLimit] = useState(30);
  const [result, setResult] = useState("");
  const { data } = query;
  const all = data?.rows ?? [];
  const total = all.reduce((n, s) => n + s.bytes, 0);
  const pct = Math.round((total / (policy.budgetGiB * units)) * 100);
  const name = (s: StorageRow) => projects.find((p) => p.id === s.projectId)?.name ?? "Other";
  const group = (s: StorageRow) => `${name(s)} · ${s.backend}`;
  const visible = all
    .filter(
      (s) =>
        (!scope || group(s) === scope) &&
        (filter === "all" ||
          (filter === "live"
            ? s.state !== "saved"
            : filter === "protected"
              ? ["active", "blocked", "changes"].includes(s.state)
              : s.state === filter)),
    )
    .sort((a, b) =>
      sort === "size"
        ? b.bytes - a.bytes
        : sort === "reason"
          ? a.reason.localeCompare(b.reason)
          : a.lastUsed.localeCompare(b.lastUsed),
    );
  const freeable = visible.filter((s) => s.state === "ready");
  const refresh = () => {
    setPlan(undefined);
    void query.refetch();
  };
  async function apply({ action, rows }: Plan) {
    setBusy(true);
    const errors: string[] = [];
    let done = 0;
    for (const row of rows) {
      try {
        const r = await client.workspaceAction({ sessionId: row.sessionId, action });
        if (!r.ok) errors.push(`${row.title} · ${r.message}`);
        else done++;
      } catch (e) {
        errors.push(`${row.title} · ${String(e)}`);
      }
    }
    setBusy(false);
    refresh();
    const msg = `${titles[action]} · ${done} of ${rows.length} completed`;
    setResult([msg, ...errors].join("\n"));
    if (errors.length) toast.error(errors[0]);
    else toast.success(msg);
  }
  return (
    <>
      <SettingsSection
        title="Storage & runners"
        description="Releasing a workspace keeps the conversation. Resume it to restore the saved revision."
      >
        <div className="space-y-3 p-4">
          <div className="flex items-center gap-2 text-sm">
            <HardDrive size={16} />
            <strong>
              {data ? `${bytes(total)} of ${policy.budgetGiB} GiB` : "Measuring storage…"}
            </strong>
            <span className="ml-auto text-xs text-muted-foreground">
              {data && `${bytes(data.freeBytes)} free`}
            </span>
            <Button
              size="icon"
              variant="ghost"
              aria-label="Refresh inventory"
              onClick={refresh}
              disabled={query.isFetching || busy}
            >
              <RefreshCw className={cn("size-4", query.isFetching && "animate-spin")} />
            </Button>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-muted">
            <div
              className={cn("h-full rounded-full", pct >= 80 ? "bg-amber-500" : "bg-primary")}
              style={{ width: `${Math.min(100, pct)}%` }}
            />
          </div>
          {data && (
            <div className="space-y-1 text-xs text-muted-foreground">
              {(pct >= 80 || data.freeBytes < policy.reserveGiB * units) && (
                <p className="text-amber-600">
                  Storage is running low. Release verified folders before starting more tasks.
                </p>
              )}
              <p>
                Files shared between workspaces count once. Releasing one frees only the files it
                alone holds.
              </p>
              <p>
                History {bytes(data.databaseBytes)} · Artifacts {bytes(data.artifactBytes)} · Trash{" "}
                {bytes(data.trashBytes)} · Box backups {bytes(data.backupBytes ?? 0)}
              </p>
              <p>
                {data.branches} local task branches · {data.checkpoints} checkpoint references
              </p>
              {data.usage.map((u) => (
                <p key={u.backend}>
                  {u.backend} · {Math.round(u.activeMinutes)} min this month
                  {u.backend === "upstash-box" &&
                    (policy.hourlyUsd
                      ? ` · estimated $${u.estimatedUsd.toFixed(2)}`
                      : " · no cost rate set")}
                  {u.observedCpuSeconds !== undefined &&
                    ` · ${u.observedCpuSeconds.toFixed(1)} observed CPU seconds`}
                  {u.observedUsd !== undefined &&
                    ` · observed compute $${u.observedUsd.toFixed(4)}`}
                  {u.incomplete && " · incomplete billing data"}
                </p>
              ))}
              {data.boxes && (
                <p>
                  Upstash · {data.boxes.count} current Boxes · lifetime{" "}
                  {data.boxes.cpuSeconds === undefined
                    ? "CPU unavailable"
                    : `${data.boxes.cpuSeconds.toFixed(1)} CPU seconds`}{" "}
                  ·{" "}
                  {data.boxes.computeUsd === undefined
                    ? "compute cost unavailable"
                    : `reported compute $${data.boxes.computeUsd.toFixed(4)}`}
                </p>
              )}
              {!!data.unknown.length && (
                <details>
                  <summary>{data.unknown.length} unverified resources kept</summary>
                  {data.unknown.map((p) => (
                    <p className="break-all" key={p}>
                      {p}
                    </p>
                  ))}
                </details>
              )}
            </div>
          )}
          {query.error && <p role="alert">{query.error.message}</p>}
        </div>
        <div className="flex flex-wrap gap-2 p-3">
          <select
            className={cn(control, "max-w-full")}
            value={scope}
            aria-label="Project and backend"
            onChange={(e) => setScope(e.target.value)}
          >
            <option value="">All projects</option>
            {[...new Set(all.map(group))].sort().map((g) => (
              <option key={g}>{g}</option>
            ))}
          </select>
          <select
            className={control}
            value={filter}
            aria-label="Workspace state"
            onChange={(e) => setFilter(e.target.value)}
          >
            <option value="live">On disk</option>
            <option value="ready">Ready to release</option>
            <option value="protected">Protected</option>
            <option value="saved">Saved</option>
            <option value="all">All</option>
          </select>
          <select
            className={control}
            value={sort}
            aria-label="Sort workspaces"
            onChange={(e) => setSort(e.target.value)}
          >
            <option value="size">Largest</option>
            <option value="time">Oldest</option>
            <option value="reason">Reason</option>
          </select>
          <Button
            size="sm"
            disabled={!freeable.length || busy}
            onClick={() => setPlan({ rows: freeable, action: "release" })}
          >
            Free verified space ({freeable.length})
          </Button>
        </div>
        {result && (
          <p role="status" className="whitespace-pre-wrap p-4 text-xs">
            {result}
          </p>
        )}
        {data && !visible.length && (
          <p className="p-4 text-sm text-muted-foreground">No workspaces match this view.</p>
        )}
        {visible.slice(0, limit).map((row) => (
          <Workspace
            key={row.sessionId}
            row={row}
            pooled={
              !!data?.accounts?.some(
                (a) =>
                  a.sessionId === row.sessionId &&
                  a.purpose !== "dedicated" &&
                  a.state === "leased",
              )
            }
            group={group(row)}
            disabled={busy}
            choose={(action) => setPlan({ action, rows: [row] })}
          />
        ))}
        {visible.length > limit && (
          <Button className="m-3" variant="outline" onClick={() => setLimit(limit + 30)}>
            Show more
          </Button>
        )}
      </SettingsSection>
      <PrivateBoxes accounts={data?.accounts ?? []} refresh={refresh} />
      {!!data?.recentReleases?.length && (
        <SettingsSection
          title="Recent releases"
          description="The last ten released workspaces that have not been restored."
        >
          {data.recentReleases.map((row) => (
            <div key={row.sessionId} className="flex flex-wrap items-center gap-2 p-3 text-xs">
              <Link
                className="mr-auto truncate hover:underline"
                to="/sessions/$sessionId"
                params={{ sessionId: row.sessionId }}
              >
                {row.title}
              </Link>
              <span className="text-muted-foreground">
                {row.backedUp ? "Git backup · " : ""}
                {new Date(row.at).toLocaleString()}
              </span>
            </div>
          ))}
        </SettingsSection>
      )}
      <Policy />
      {plan && (
        <Preview
          plan={plan}
          busy={busy}
          close={() => setPlan(undefined)}
          apply={() => void apply(plan)}
        />
      )}
    </>
  );
}
function Workspace({
  row: r,
  pooled,
  group,
  choose,
  disabled,
}: {
  row: StorageRow;
  pooled: boolean;
  group: string;
  disabled: boolean;
  choose: (action: Action) => void;
}) {
  const actions: Action[] = [r.pinned ? "unpin" : "pin"];
  if (!r.pinned) {
    if (r.state === "ready") actions.unshift("release");
    if (r.state === "changes") actions.unshift("save");
    if (r.state === "saved") {
      actions.unshift("restore");
      if (r.retirable) actions.push("retire");
    }
    if (r.backend === "upstash-box" && r.state === "retained" && r.branch)
      actions.unshift("backup-box");
    if (pooled && r.state === "retained" && r.branch) actions.unshift("return-box");
    if (r.backend !== "local" && (r.state === "paused" || r.state === "retained"))
      actions.unshift(r.state === "paused" ? "wake" : "pause");
  }
  return (
    <div className="space-y-2 p-4 text-xs">
      <div className="flex items-baseline justify-between gap-3">
        <Link
          to="/sessions/$sessionId"
          params={{ sessionId: r.sessionId }}
          className="truncate text-sm font-medium hover:underline"
        >
          {r.title}
        </Link>
        <span className="shrink-0 font-mono">
          {r.state === "saved" ? "Saved" : r.backend === "local" ? bytes(r.bytes) : r.backend}
        </span>
      </div>
      <div className="break-all text-muted-foreground">
        {group} · {r.branch ?? "No branch"}{" "}
        {r.branch && (
          <button
            type="button"
            title="Copy branch"
            onClick={() => void copyWithFeedback(r.branch ?? "", "Branch copied")}
          >
            <Copy className="size-3" />
          </button>
        )}
      </div>
      <div className="text-muted-foreground">
        {r.login ? (
          <div className="my-2 space-y-2 rounded-lg border bg-muted/40 p-3">
            <strong className="text-foreground">Sign in to Codex on {r.login.name}</strong>
            <p>
              In the Upstash Console, open this Box and select Terminal. Run the command below and
              follow the OpenAI link. Keep the code private. This task starts automatically after
              sign-in.
            </p>
            <code className="block select-all break-all">{r.login.command}</code>
            <Button
              size="sm"
              variant="outline"
              onClick={() => void copyWithFeedback(r.login?.command ?? "", "Command copied")}
            >
              Copy sign-in command
            </Button>
          </div>
        ) : (
          r.reason
        )}{" "}
        · {new Date(r.lastUsed).toLocaleString()}
        {r.recovery && ` · ${r.recovery.head.slice(0, 10)}`}
        {r.state === "ready" && r.dueAt && ` · Eligible ${new Date(r.dueAt).toLocaleString()}`}
        {!!r.attempts?.length && (
          <details className="mt-2">
            <summary className="cursor-pointer">Cleanup history</summary>
            {r.attempts.map((a) => (
              <p key={a.at} className="mt-1 break-all">
                {new Date(a.at).toLocaleString()} · {a.result}
              </p>
            ))}
          </details>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {actions.map((a) => (
          <Button size="sm" variant="outline" key={a} disabled={disabled} onClick={() => choose(a)}>
            {titles[a]}
          </Button>
        ))}
        {r.state !== "saved" && r.backend === "local" && (
          <Link
            to="/sessions/$sessionId"
            params={{ sessionId: r.sessionId }}
            className="px-1 font-medium hover:underline"
            onClick={() => useLayoutStore.getState().openRightTab("diff")}
          >
            Inspect changes
          </Link>
        )}
        <button
          type="button"
          className="text-muted-foreground hover:underline"
          onClick={() => void copyWithFeedback(r.path, "Path copied")}
        >
          Copy path
        </button>
      </div>
    </div>
  );
}
function Preview({
  plan,
  apply,
  close,
  busy,
}: {
  plan: Plan;
  apply: () => void;
  close: () => void;
  busy: boolean;
}) {
  return (
    <dialog
      ref={(el) => {
        if (el && !el.open) el.showModal();
      }}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
      className="m-auto max-h-[80vh] w-[min(90vw,32rem)] space-y-4 rounded-2xl border bg-card p-5 text-card-foreground shadow-xl backdrop:bg-black/45"
    >
      <h2 className="text-base font-semibold">
        {titles[plan.action]} · {plan.rows.length}
      </h2>
      <p className="text-sm text-muted-foreground">
        {plan.action === "restore" && plan.rows[0]?.backend === "upstash-box"
          ? "Create a new Upstash Box and restore the saved Git checkout. Cloud charges may apply. CodeDen keeps this conversation. The provider starts a fresh session."
          : reasons[plan.action]}
      </p>
      <ul className="max-h-[34vh] space-y-2 overflow-y-auto text-xs">
        {plan.rows.map((r) => (
          <li key={r.sessionId}>
            <strong>{r.title}</strong>
            <p className="break-all text-muted-foreground">
              {r.path} · {r.reason}
            </p>
          </li>
        ))}
      </ul>
      <div className="flex justify-end gap-2">
        <Button variant="outline" disabled={busy} onClick={close}>
          Cancel
        </Button>
        <Button
          variant={plan.action === "backup-box" ? "destructive" : "default"}
          disabled={busy}
          onClick={apply}
        >
          {busy ? "Working…" : titles[plan.action]}
        </Button>
      </div>
    </dialog>
  );
}
