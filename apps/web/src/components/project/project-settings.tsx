import type { AutonomyLevel, Project } from "@codeden/contracts";
import { Link } from "@tanstack/react-router";
import { PickerFooterChoice } from "@/components/composer/model-picker/footer";
import { ModelPicker } from "@/components/composer/model-picker/model-picker";
import { Segmented, SettingRow, SettingsSection } from "@/components/settings/settings-ui";
import { ProjectTokenSaverRow } from "@/components/settings/token-saver";
import { AUTONOMY, AUTONOMY_LEVELS } from "@/components/thread/autonomy";
import { useUnrestrictedConfirm } from "@/components/thread/unrestricted-confirm";
import { useProjectActions } from "@/lib/project-actions";
import { useSnapshotData } from "@/lib/queries";
import { DefaultBranchRow } from "./default-branch-row";
import { SessionsKeepingLevel } from "./sessions-keeping-level";

const SETTINGS_DEFAULT = "default";

/**
 * Project page > Settings: what new sessions in this project start with (#261). The default
 * agent (provider, model and effort) and permissions override Settings for this project; the
 * New session draft starts from them, and a pick there still wins. Sessions that exist keep the
 * permissions they have (§11.2), so the ones on another level are named, with a button that
 * applies the project's level to them (`SessionsKeepingLevel`).
 */
export function ProjectSettings({ project }: { project: Project }) {
  const providers = useSnapshotData((s) => s.runner.providers, []);
  const globalAutonomy = useSnapshotData<AutonomyLevel>((s) => s.settings.autonomy.default, "auto");
  const { setSessionDefaults } = useProjectActions();
  const level = project.autonomy ?? globalAutonomy;
  const { choose, dialog } = useUnrestrictedConfirm(
    level,
    (autonomy) => void setSessionDefaults(project, { autonomy }),
  );
  const inherits = project.defaultProvider === null;
  const toSettings = (
    <Link
      to="/settings/$section"
      params={{ section: "providers" }}
      className="underline underline-offset-2 hover:text-foreground"
    >
      Settings → Providers → Agent sessions
    </Link>
  );

  return (
    <SettingsSection
      title="New sessions"
      description="What sessions you start in this project begin with. You can still pick something else in each new session."
    >
      <SettingRow
        label="Default agent"
        help={
          inherits ? (
            <>Not set: new sessions use {toSettings}.</>
          ) : (
            <>Used instead of {toSettings} for this project.</>
          )
        }
      >
        <div className="rounded-lg border border-border px-1 py-0.5" data-testid="project-agent">
          <ModelPicker
            providers={providers}
            projectId={project.id}
            align="end"
            placeholder="Settings default"
            value={
              inherits
                ? null
                : {
                    provider: project.defaultProvider as string,
                    model: project.defaultModel,
                    effort: project.defaultEffort,
                    speed: project.defaultSpeed ?? null,
                  }
            }
            onChange={(next) =>
              void setSessionDefaults(project, {
                defaultProvider: next.provider,
                defaultModel: next.model,
                defaultEffort: next.effort,
                defaultSpeed: next.speed ?? null,
              })
            }
            footer={(close) => (
              <PickerFooterChoice
                active={inherits}
                onClick={() => {
                  void setSessionDefaults(project, {
                    defaultProvider: null,
                    defaultModel: null,
                    defaultEffort: null,
                    defaultSpeed: null,
                  });
                  close();
                }}
              >
                Settings default: Agent sessions in Settings
              </PickerFooterChoice>
            )}
          />
        </div>
      </SettingRow>
      <SettingRow
        label="Permissions"
        help={`What new sessions start with. Default: ${AUTONOMY[globalAutonomy].short}, from Settings → Autonomy.`}
        stacked
      >
        <Segmented<AutonomyLevel | typeof SETTINGS_DEFAULT>
          value={project.autonomy ?? SETTINGS_DEFAULT}
          onChange={(v) =>
            v === SETTINGS_DEFAULT
              ? void setSessionDefaults(project, { autonomy: null })
              : choose(v)
          }
          options={[
            { value: SETTINGS_DEFAULT, label: "Default" },
            ...AUTONOMY_LEVELS.map((level) => ({
              value: level,
              label: AUTONOMY[level].short,
              ...(level === "unrestricted"
                ? { className: "text-destructive", title: AUTONOMY[level].description }
                : {}),
            })),
          ]}
        />
        {dialog}
        <SessionsKeepingLevel projectId={project.id} level={level} />
      </SettingRow>
      <DefaultBranchRow project={project} />
      <ProjectTokenSaverRow project={project} />
    </SettingsSection>
  );
}
