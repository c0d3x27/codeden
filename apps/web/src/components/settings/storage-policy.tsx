import type { Settings } from "@codeden/contracts";
import { useQuery } from "@tanstack/react-query";
import { NumberField } from "@/components/common/number-field";
import { Switch } from "@/components/ui/switch";
import { useClient } from "@/lib/api";
import { cn } from "@/lib/utils";
import { SettingRow, SettingsSection, useSettings } from "./settings-ui";

const control = "rounded-lg border bg-background text-xs px-2 h-8";
const fields = [
  ["afterDays", "Release clean workspaces after inactivity (days)", 1, 365],
  ["mergedMinutes", "Grace period after merge (minutes)", 0, 1440],
  ["budgetGiB", "Local workspace budget (GiB)", 1, 100000],
  ["reserveGiB", "Free disk reserve (GiB)", 0, 100000],
  ["idleMinutes", "Pause idle runners after (minutes)", 1, 1440],
  ["maxRunners", "Concurrent runners per backend", 1, 100],
  ["poolSize", "Boxes per project, provider and pool", 1, 20],
  ["maxRetained", "Retained runners per backend", 1, 1000],
  ["hourlyUsd", "Estimated Box cost per hour (USD)", 0, 10000],
  ["monthlyUsd", "Monthly Box limit for new starts (USD, zero disables)", 0, 1000000],
] as const;
export function Policy() {
  const {
    settings: { worktrees: p },
    update,
  } = useSettings();
  const client = useClient();
  const status = useQuery({
    queryKey: ["execution", "backends"],
    queryFn: () => client.executionBackends(),
    retry: false,
  });
  const patch = (worktrees: Partial<Settings["worktrees"]>) => update({ worktrees });
  return (
    <SettingsSection
      title="Retention and execution"
      description="CodeDen checks every five minutes. Open pull requests keep their branches. Pinned or uncertain work stays on disk."
    >
      <SettingRow
        label="Release inactive workspaces"
        help="Archiving still attempts an immediate safe release."
      >
        <Switch checked={p.cleanup} onCheckedChange={(cleanup) => patch({ cleanup })} />
      </SettingRow>
      {fields.map(([key, label, min, max]) => (
        <SettingRow key={key} label={label}>
          {key === "hourlyUsd" || key === "monthlyUsd" ? (
            <input
              type="number"
              key={p[key]}
              min={0}
              step="0.01"
              aria-label={label}
              defaultValue={p[key]}
              className={cn(control, "w-24")}
              onBlur={(e) => {
                if (e.currentTarget.validity.valid && e.currentTarget.value)
                  patch({ [key]: Number(e.currentTarget.value) });
              }}
            />
          ) : (
            <NumberField
              aria-label={label}
              min={min}
              max={max}
              value={p[key]}
              onChange={(n) => patch({ [key]: n })}
              wrapperClassName="w-24"
              className="h-8 text-xs"
            />
          )}
        </SettingRow>
      ))}
      <SettingRow
        label="Retire merged local branches"
        help={
          "After " +
          p.branchDays +
          " days, only CodeDen-created branches with a verified recovery reference qualify."
        }
      >
        <Switch
          checked={p.retireBranches}
          onCheckedChange={(retireBranches) => patch({ retireBranches })}
        />
      </SettingRow>
      <SettingRow
        label="Allow device sign-in on a private Box"
        help="For manually started Codex tasks without a delegated key. Use Sign in in the task or under Private Boxes. The login remains on that Box until logout or deletion. Anyone with Box access can use it. Each new Box needs its own sign-in."
      >
        <Switch
          checked={p.boxDeviceLogin}
          onCheckedChange={(boxDeviceLogin) => patch({ boxDeviceLogin })}
        />
      </SettingRow>
      <SettingRow
        label="Back up and delete clean factory Boxes"
        help="With cleanup enabled, archive finished factory tasks to the server and delete their Box after a verified restore rehearsal. Files outside Git and provider sessions are lost. Other idle Boxes pause and keep their disks."
      >
        <Switch
          checked={p.factoryBoxBackups}
          onCheckedChange={(factoryBoxBackups) => patch({ factoryBoxBackups })}
        />
      </SettingRow>
      <SettingRow
        label="Require a runner for all roles"
        help="Applies to the orchestrator, project managers and agents. Existing tasks on other backends cannot run. Configure provider credentials on the server. Cloud usage may incur charges."
      >
        <select
          className={control}
          aria-label="Required backend"
          value={p.remoteOnly}
          onChange={(e) => patch({ remoteOnly: e.target.value as typeof p.remoteOnly })}
        >
          <option value="off">Project defaults</option>
          {status.data?.backends
            .filter((b) => b.backend !== "local")
            .map((b) => (
              <option key={b.backend} value={b.backend} disabled={!b.available}>
                {b.backend === "docker" ? "Docker" : "Upstash Box"}
              </option>
            ))}
        </select>
      </SettingRow>
      {status.data?.backends
        .filter((b) => !b.available)
        .map((b) => (
          <p key={b.backend} className="px-4 py-3 text-xs text-muted-foreground">
            {b.backend} · {b.reason} {b.fix}
          </p>
        ))}
    </SettingsSection>
  );
}
