import type { AutonomyMode, FactoryAgentDefault } from "@codeden/contracts";
import { useId } from "react";
import { NumberField } from "@/components/common/number-field";
import { AgentPicker } from "@/components/factory/agents-tuning";
import { MergesPerDayRow } from "@/components/factory/merges-per-day";
import { MODES } from "@/components/factory/meta";
import { FactoryRow, SELECT, SwitchRow } from "@/components/factory/settings-rows";
import { SettingsSection, useSettings } from "./settings-ui";

const ROLES = [
  { id: "builder", label: "Builder", help: "Fixes bugs and builds features." },
  { id: "reviewer", label: "Reviewer", help: "Checks each change on its own." },
  { id: "scout", label: "Scout", help: "Finds the next work from the vision (dark factory)." },
] as const;

/** What new projects start with; existing projects keep their own settings. */
export function FactoryDefaultsSettings() {
  const { settings, update } = useSettings();
  const defaults = settings.factory.defaults;
  const save = (patch: Partial<typeof defaults>) => update({ factory: { defaults: patch } });
  const id = useId();
  return (
    <SettingsSection
      title="Factory defaults"
      description="Every new project starts with these. Projects you already have keep their settings, and each project can change its own."
      hint="The preferred mode is what a new project is prepared for. A software or dark factory starts only when you activate it in that project."
    >
      <FactoryRow
        label="Preferred mode"
        htmlFor={`${id}-mode`}
        help={MODES.find((m) => m.id === defaults.mode)?.summary}
      >
        <select
          id={`${id}-mode`}
          className={SELECT}
          value={defaults.mode}
          onChange={(e) => save({ mode: e.target.value as AutonomyMode })}
        >
          {MODES.map((mode) => (
            <option key={mode.id} value={mode.id}>
              {mode.label}
            </option>
          ))}
        </select>
      </FactoryRow>
      {ROLES.map((role) => (
        <AgentPicker
          key={role.id}
          label={role.label}
          help={role.help}
          provider={defaults[role.id].provider}
          model={defaults[role.id].model}
          autoDescription="Automatic: the factory chooses"
          meanwhile="new factory work can't start on it"
          onChange={(provider, model) =>
            save({
              [role.id]: { provider: provider as FactoryAgentDefault["provider"], model },
            })
          }
        />
      ))}
      <FactoryRow
        label="Daily budget (USD)"
        htmlFor={`${id}-budget`}
        help="The factory pauses for the day once it is spent."
        hint="Local models cost nothing, so a budget in dollars never stops them. A project's own limits can also set a budget in tokens."
      >
        <NumberField
          id={`${id}-budget`}
          min={1}
          value={defaults.dailyBudgetUsd}
          onChange={(dailyBudgetUsd) => save({ dailyBudgetUsd })}
          className="h-8 text-[13px]"
        />
      </FactoryRow>
      <FactoryRow
        label="Agents at once"
        htmlFor={`${id}-agents`}
        help="How many factory agents work at the same time."
      >
        <NumberField
          id={`${id}-agents`}
          min={1}
          value={defaults.maxConcurrentAgents}
          onChange={(maxConcurrentAgents) => save({ maxConcurrentAgents })}
          className="h-8 text-[13px]"
        />
      </FactoryRow>
      <SwitchRow
        label="Merge automatically"
        help="Changes merge once every check and the review pass. Protected areas still wait for you."
        checked={defaults.autoMerge}
        onChange={(autoMerge) => save({ autoMerge })}
      />
      {defaults.autoMerge && (
        <MergesPerDayRow
          value={defaults.maxMergesPerDay}
          onChange={(maxMergesPerDay) => save({ maxMergesPerDay })}
        />
      )}
      <SwitchRow
        label="Native local factory"
        help="Prepare local Git repositories without a remote for the factory. Off: they start in Assisted."
        checked={defaults.nativeLocal}
        onChange={(nativeLocal) => save({ nativeLocal })}
      />
    </SettingsSection>
  );
}
