import {
  HttpAddress,
  NtfyServer,
  NtfyTopic,
  type PhoneNotificationEvent,
  type SettingsPatch,
} from "@codeden/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Send } from "lucide-react";
import { Fragment, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { useClient } from "@/lib/api";
import { SecretField, secretsKey, useSecrets } from "./secret-field";
import { Segmented, SettingRow, SettingsSection, useSettings } from "./settings-ui";

const EVENTS: { id: PhoneNotificationEvent; label: string }[] = [
  { id: "approval", label: "Approval needed" },
  { id: "question", label: "Question from an agent or project manager" },
  { id: "pr_review", label: "Pull request ready for review" },
  { id: "run_failed", label: "Session failed" },
];

const statusKey = ["phone-notifications"] as const;

/** `codeden-` and 16 random characters (80 bits): on an open server the topic is the password. */
function randomTopic(): string {
  const alphabet = "abcdefghijkmnpqrstuvwxyz23456789";
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return `codeden-${Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("")}`;
}

/** A text setting saved when you leave the field or press Enter, once `schema` accepts it. */
function TextSetting({
  label,
  value,
  placeholder,
  schema,
  optional = false,
  onSave,
}: {
  label: string;
  value: string | null;
  placeholder?: string;
  schema: typeof HttpAddress | typeof NtfyServer | typeof NtfyTopic;
  optional?: boolean;
  /** Resolves with whether it was saved; what was typed stays when it wasn't. */
  onSave: (value: string | null) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const commit = async () => {
    if (draft === null) return;
    const empty = optional && !draft.trim();
    const parsed = schema.safeParse(draft);
    if (!empty && !parsed.success) {
      setProblem(parsed.error.issues[0]?.message ?? "Not valid");
      return;
    }
    const next = empty ? null : (parsed.data ?? null);
    setProblem(null);
    if (next === value || (await onSave(next))) setDraft((d) => (d === draft ? null : d));
  };
  return (
    <div className="w-full max-w-80">
      <Input
        aria-label={label}
        aria-invalid={problem ? true : undefined}
        autoComplete="off"
        spellCheck={false}
        placeholder={placeholder}
        value={draft ?? value ?? ""}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => void commit()}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
        }}
        className="h-8 font-mono text-xs"
      />
      {problem && (
        <p role="alert" className="mt-1 text-2xs text-destructive">
          {problem}
        </p>
      )}
    </div>
  );
}

/** Settings → Notifications → Phone notifications (§11.1), through ntfy or Gotify. */
export function PhoneNotificationSection() {
  const client = useClient();
  const queryClient = useQueryClient();
  const { settings } = useSettings();
  const phone = settings.notifications.phone;
  const save = useMutation({
    mutationFn: (patch: SettingsPatch) => client.updateSettings(patch),
    // Changing the server removes the access token.
    onSuccess: () => queryClient.invalidateQueries({ queryKey: secretsKey }),
    onError: (e) => toast.error("Setting not saved", { description: e.message }),
  });
  const patch = (value: NonNullable<NonNullable<SettingsPatch["notifications"]>["phone"]>) =>
    save.mutateAsync({ notifications: { phone: value } }).then(
      () => true,
      () => false,
    );
  const status = useQuery({
    queryKey: statusKey,
    queryFn: () => client.phoneNotifications.status(),
    enabled: phone.enabled,
    refetchInterval: 10_000,
  });
  const test = useMutation({
    mutationFn: () => client.phoneNotifications.test(),
    onSuccess: (result) => {
      queryClient.setQueryData(statusKey, result);
      if (!result.lastFailure) toast.success("Test sent", { description: "Check your phone." });
    },
    onError: (e) => toast.error("Test not sent", { description: e.message }),
  });
  const gotify = phone.service === "gotify";
  const tokenSet = useSecrets().data?.keys.some((k) => k.key === "gotify.token" && k.set);
  const ready = gotify ? phone.gotifyServer && tokenSet : phone.server && phone.topic;
  const failure = status.data?.lastFailure;
  return (
    <SettingsSection
      title="Phone notifications"
      description="A notification on your phone when CodeDen needs you, through your own ntfy or Gotify server."
      hint="Install the app of the service you pick on your phone. A message holds only the project's name and what it is about, never commands, code or issue text."
    >
      <SettingRow label="Send to my phone">
        <Switch
          aria-label="Send to my phone"
          checked={phone.enabled}
          onCheckedChange={(enabled) =>
            patch({ enabled, ...(enabled && !phone.topic ? { topic: randomTopic() } : {}) })
          }
        />
      </SettingRow>
      {phone.enabled && (
        <>
          <SettingRow
            label="Service"
            help={
              gotify
                ? "Your own Gotify server, with the Gotify app for Android."
                : "Your own ntfy server, with the ntfy app for Android and iOS."
            }
          >
            <Segmented
              value={phone.service}
              options={[
                { value: "ntfy", label: "ntfy" },
                { value: "gotify", label: "Gotify" },
              ]}
              onChange={(service) => patch({ service })}
            />
          </SettingRow>
          {gotify ? (
            // Keyed per service, so what was typed for one never shows under the other.
            <Fragment key="gotify">
              <SettingRow label="Server" help="The address of your Gotify server." stacked>
                <TextSetting
                  label="Server"
                  value={phone.gotifyServer}
                  placeholder="https://push.example.com"
                  schema={HttpAddress}
                  onSave={(gotifyServer) => patch({ gotifyServer })}
                />
              </SettingRow>
              <SettingRow
                label="Application token"
                help="Create an application in Gotify and paste its token. It is sent only to the server above, and removed when you change the server."
                stacked
              >
                <SecretField secret="gotify.token" label="Gotify application token" />
              </SettingRow>
            </Fragment>
          ) : (
            <Fragment key="ntfy">
              <SettingRow
                label="Topic"
                help="Subscribe to it in the ntfy app. Anyone who knows it can read and send messages, so keep it hard to guess."
                stacked
              >
                <TextSetting
                  label="Topic"
                  value={phone.topic}
                  schema={NtfyTopic}
                  onSave={(topic) => patch({ topic })}
                />
              </SettingRow>
              <SettingRow label="Server" help="The address of your ntfy server." stacked>
                <TextSetting
                  label="Server"
                  value={phone.server}
                  placeholder="https://ntfy.example.com"
                  schema={NtfyServer}
                  onSave={(server) => patch({ server })}
                />
              </SettingRow>
              <SettingRow
                label="Access token"
                help="Optional, for a protected topic. It is sent only to the server above, and removed when you change the server."
                stacked
              >
                <SecretField secret="ntfy.token" label="ntfy access token" />
              </SettingRow>
            </Fragment>
          )}
          <SettingRow
            label="Open link"
            help="Optional: the address your phone opens CodeDen at. Tapping a notification then opens the item. Each message then also holds this address and the item's id."
            stacked
          >
            <TextSetting
              label="Open link"
              value={phone.openUrl}
              placeholder="http://192.168.1.20:4317"
              schema={HttpAddress}
              optional
              onSave={(openUrl) => patch({ openUrl })}
            />
          </SettingRow>
          <SettingRow label="Notify my phone about" stacked>
            <div className="grid gap-2 sm:grid-cols-2">
              {EVENTS.map((e) => (
                <div
                  key={e.id}
                  className="flex items-center justify-between gap-3 rounded-lg border border-border px-3 py-2.5"
                >
                  <div className="min-w-0 text-[13px] font-medium">{e.label}</div>
                  <Switch
                    aria-label={e.label}
                    checked={phone.events[e.id]}
                    onCheckedChange={(on) => patch({ events: { [e.id]: on } })}
                  />
                </div>
              ))}
            </div>
          </SettingRow>
          <SettingRow
            label="Send a test"
            help={
              failure && (
                <span role="alert" className="text-destructive">
                  Last delivery failed: {failure.reason}
                </span>
              )
            }
          >
            <Button
              size="sm"
              variant="outline"
              disabled={!ready || save.isPending || test.isPending}
              onClick={() => test.mutate()}
            >
              <Send /> Send test
            </Button>
          </SettingRow>
        </>
      )}
    </SettingsSection>
  );
}
