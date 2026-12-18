import type { BoxAccount } from "@codeden/contracts";
import { useState } from "react";
import { toast } from "sonner";
import { BoxLoginControls } from "@/components/box-login-controls";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useClient } from "@/lib/api";
import { useSnapshotData } from "@/lib/queries";
import { SettingsSection, useSettings } from "./settings-ui";

export function PrivateBoxes({
  accounts,
  refresh,
}: {
  accounts: BoxAccount[];
  refresh: () => void;
}) {
  const {
    settings: { worktrees: p },
    update,
  } = useSettings();
  const projects = useSnapshotData((s) => s.projects, []).filter((a) => a.kind === "github");
  const sessions = useSnapshotData((s) => s.sessions, []);
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const client = useClient();
  const discard = async (recordId: string) => {
    setBusy(true);
    try {
      await client.boxAccount({ action: "disconnect", recordId, sessionId: null });
      setConfirm("");
      refresh();
      toast.success("Box removed.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not remove Box.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <SettingsSection
      title="Private Boxes"
      description="New tasks get a dedicated Box by default. Enable reuse only for trusted repositories. Each task gets a fresh checkout, but other files, tools and sign-ins on that disk can survive."
    >
      <div className="space-y-3 p-4 text-xs">
        <p className="text-muted-foreground">
          Archive a clean personal task or return it from the workspace list. With cleanup on,
          archived trusted builds return automatically to a separate factory pool that requires
          server credentials. Paused disks may cost money. Turning reuse off keeps existing Boxes.
        </p>
        {!projects.length && <p>Add a GitHub project to choose where to reuse Boxes.</p>}
        {projects.map((project) => (
          <div className="flex flex-wrap items-center gap-3" key={project.id}>
            <strong className="mr-auto">{project.name}</strong>
            {(["personalBoxProjects", "factoryBoxProjects"] as const).map((key) => {
              const label = key === "personalBoxProjects" ? "Personal" : "Trusted builds";
              return (
                <div className="flex items-center gap-2" key={key}>
                  {label}
                  <Switch
                    aria-label={`${project.name} · ${label}`}
                    checked={p[key].includes(project.id)}
                    onCheckedChange={(enabled) =>
                      update({
                        worktrees: {
                          [key]: enabled
                            ? [...p[key], project.id]
                            : p[key].filter((id) => id !== project.id),
                        },
                      })
                    }
                  />
                </div>
              );
            })}
          </div>
        ))}
        {accounts.map((a) => {
          const s = sessions.find((row) => row.id === a.sessionId);
          return (
            <div key={a.recordId} className="space-y-2 border-t pt-3">
              <div className="flex flex-wrap items-center gap-2">
                <strong>
                  {projects.find((pr) => pr.id === a.projectId)?.name ?? "Box"} · {a.provider}
                </strong>
                <span className="rounded border px-2 py-0.5 capitalize">{a.state}</span>
                <span>
                  {a.purpose} · {a.identity}
                </span>
                {a.identity === "subscription" && (
                  <span>
                    {a.status}
                    {a.checkedAt && ` · checked ${new Date(a.checkedAt).toLocaleString()}`}
                  </span>
                )}
              </div>
              <p className="break-all text-muted-foreground">
                codeden-{a.recordId}
                {s && ` · ${s.title}`}
              </p>
              {a.state === "held" && (
                <p>
                  Inspect this Box in Upstash before deleting it. CodeDen could not verify a safe
                  handoff.
                </p>
              )}
              {a.state === "outdated" && (
                <p>
                  This Box runs an earlier version. Delete it to free capacity for a new runner.
                </p>
              )}
              {a.state === "leased" && a.identity === "subscription" && a.sessionId && (
                <BoxLoginControls
                  key={a.sessionId}
                  recordId={a.recordId}
                  sessionId={a.sessionId}
                  status={a.status}
                  refresh={refresh}
                  stopped={!!s && ["failed", "completed", "stopped"].includes(s.status)}
                />
              )}
              {!a.sessionId &&
                a.purpose !== "dedicated" &&
                (confirm === a.recordId ? (
                  <div className="space-y-2">
                    <p>
                      Permanently delete the whole Box, including remaining files and its sign-in?
                      Server backups stay available.
                    </p>
                    <Button
                      size="sm"
                      disabled={busy}
                      variant="destructive"
                      onClick={() => void discard(a.recordId)}
                    >
                      Delete permanently
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => setConfirm("")}
                    >
                      Cancel
                    </Button>
                  </div>
                ) : (
                  <Button size="sm" variant="outline" onClick={() => setConfirm(a.recordId)}>
                    Delete Box…
                  </Button>
                ))}
            </div>
          );
        })}
      </div>
    </SettingsSection>
  );
}
