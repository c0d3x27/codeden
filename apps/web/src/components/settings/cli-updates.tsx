import type { CliUpdate, CliUpdateStatus, ProviderInfo, Snapshot } from "@codeden/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useCanGoBack, useLocation, useRouter } from "@tanstack/react-router";
import { ArrowRight, Check, Copy, Loader2, RefreshCw } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { ProviderMark } from "@/components/common/bits";
import { providerAvailability } from "@/components/composer/model-picker/logic";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { useClient } from "@/lib/api";
import { useCliUpdates } from "@/lib/cli-updates";
import { copyWithFeedback } from "@/lib/copy";
import { setupKey, snapshotKey, useSetupStatus, useSnapshotData } from "@/lib/queries";
import { cn } from "@/lib/utils";
import { SettingsSection, useSettings } from "./settings-ui";

function ProviderRow({
  provider,
  tool,
  busy,
  review,
}: {
  provider?: ProviderInfo;
  tool?: CliUpdate;
  busy: boolean;
  review: (tool: CliUpdate) => void;
}) {
  const { settings, update } = useSettings();
  const { disabled } = settings.providers;
  const checks = useSetupStatus({ staleTime: 60_000 });
  const id = provider?.id ?? tool?.id;
  if (!id) return null;
  const label = provider?.displayName ?? tool?.label;
  const off = disabled.includes(id);
  const availability = providerAvailability(id, checks.data?.checks);
  const ready = provider && availability.ready;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-4">
      <ProviderMark provider={id} className="size-5 shrink-0" />
      <div className="min-w-36 flex-1">
        <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
          {label}
          <span
            className={cn(
              "text-xs font-normal",
              off ? "text-muted-foreground" : ready ? "text-status-done" : "text-status-waiting",
            )}
          >
            {off
              ? "Off"
              : !availability.ready
                ? availability.reason
                : !provider
                  ? "Unavailable"
                  : checks.isPending
                    ? "Checking…"
                    : checks.isError
                      ? "Status unknown"
                      : "Ready"}
          </span>
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
          {tool && (
            <span
              className="flex items-center gap-1.5 break-all font-mono"
              title={tool.executablePath}
            >
              {tool.current}
              {tool.updateAvailable && (
                <>
                  <ArrowRight className="size-3" aria-label="update available" />
                  <span className="text-foreground">{tool.latest}</span>
                </>
              )}
            </span>
          )}
          {ready && (
            <span>
              {tool && " · "}
              {provider.models.length} models ·{" "}
              {Object.values(provider.capabilities).filter(Boolean).length} capabilities
            </span>
          )}
        </div>
      </div>
      <div className="ml-auto flex flex-wrap items-center justify-end gap-3">
        {!ready && !off && (
          <Link to="/setup" className="text-xs font-medium underline underline-offset-4">
            Open setup
          </Link>
        )}
        {tool?.command ? (
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => review(tool)}
            aria-label={(tool.updateAvailable ? "Update " : "Check and update ") + label}
          >
            {tool.updateAvailable ? "Review update" : "Check and update"}
          </Button>
        ) : tool?.latest && !tool.updateAvailable && !tool.error ? (
          <span className="flex items-center gap-1 text-xs text-muted-foreground">
            <Check className="size-3.5 text-status-done" /> Up to date
          </span>
        ) : null}
        {provider && (
          <Switch
            checked={!off}
            aria-label={`Use ${label}`}
            onCheckedChange={(on) =>
              update({
                providers: { disabled: on ? disabled.filter((k) => k !== id) : [...disabled, id] },
              })
            }
          />
        )}
      </div>
      {(!availability.ready || tool?.error) && (
        <div className="basis-full pl-8 text-xs text-muted-foreground wrap-anywhere">
          {availability.detail}
          {tool?.error && (
            <div className="text-status-waiting">
              {tool.error}
              {tool.updateAvailable && <div className="font-mono">{tool.executablePath}</div>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** The preview is inert. Only the confirmed tool and version preconditions go to the server. */
export function CliUpdates() {
  const { query, queryKey, enabled, count } = useCliUpdates();
  const client = useClient();
  const cache = useQueryClient();
  const providers = useSnapshotData((s) => s.runner.providers, []);
  const router = useRouter();
  const canReturn = useCanGoBack();
  const fromPicker = useLocation({ select: (l) => l.hash === "cli-updates" });
  const [result, setResult] = useState<string | null>(null);
  const [selected, select] = useState<CliUpdate | null>(null);
  const publish = async (status: CliUpdateStatus) => {
    await cache.cancelQueries({ queryKey });
    cache.setQueryData(queryKey, status);
    void cache.invalidateQueries({ queryKey: setupKey });
  };
  const check = useMutation({
    mutationFn: () => client.getCliUpdates(true),
    onSuccess: publish,
  });
  const install = useMutation({
    mutationFn: async ({ id, current, latest, executablePath }: CliUpdate) => {
      const previous = providers.find((p) => p.id === id)?.models;
      const status = await client.installCliUpdate({ id, current, latest, executablePath });
      return { status, previous };
    },
    onSuccess: async ({ status, previous }, tool) => {
      await publish(status);
      select(null);
      const version = status.tools.find((t) => t.id === tool.id)?.current;
      const message =
        version === tool.current
          ? `${tool.label} checked · still on ${version}`
          : version
            ? `${tool.label} updated to ${version}`
            : `${tool.label} checked`;
      toast.success(message);
      // Re-detection runs on the server. Compare the two lists only after it finishes.
      await cache.invalidateQueries({ queryKey: snapshotKey });
      const fresh = cache
        .getQueryData<Snapshot>(snapshotKey)
        ?.runner.providers.find((p) => p.id === tool.id);
      const added = fresh?.models
        .filter((m) => !previous?.some((old) => old.id === m.id))
        .map((m) => m.label);
      const summary =
        !fresh || !previous || cache.getQueryState(snapshotKey)?.status === "error"
          ? "Model changes could not be verified."
          : added?.length
            ? `New models · ${added.join(", ")}`
            : "No new models listed.";
      setResult(`${message}. ${summary}`);
    },
    onError: () => {
      void cache.invalidateQueries({ queryKey: setupKey });
      void cache.invalidateQueries({ queryKey });
    },
  });
  const checking = query.isFetching || check.isPending;
  const busy = checking || install.isPending;
  const status = query.data;
  const checked = status?.checkedAt && new Date(status.checkedAt);
  return (
    <SettingsSection
      title="Installed providers"
      description="Turning a provider off only affects new work. CLI updates need your approval and may unlock new models."
      hint="CodeDen checks npm for releases every six hours while open. Tools with their own update channels may offer different versions. Turn checks off in General → Updates."
    >
      {!enabled ? (
        <p className="px-4 py-3 text-xs text-muted-foreground">
          CLI checks are off. Enable updates in General or check your server configuration.
        </p>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
          <div className="text-xs text-muted-foreground" role="status">
            {checking ? (
              "Checking versions…"
            ) : query.isError || check.isError ? (
              <span className="text-status-waiting">Couldn't check versions. Try again.</span>
            ) : !status?.tools.length ? (
              "No supported CLIs detected."
            ) : (
              <>
                {count > 0 && (
                  <span className="font-medium text-foreground">
                    {count} update{count === 1 ? "" : "s"} available ·{" "}
                  </span>
                )}
                {checked
                  ? "Checked " +
                    checked.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })
                  : "Local installation"}
              </>
            )}
          </div>
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => check.mutate()}>
            <RefreshCw className={cn(checking && "animate-spin")} /> Check now
          </Button>
        </div>
      )}
      {result && (
        <div
          role="status"
          className="flex flex-wrap items-center gap-3 bg-status-done/5 px-4 py-3 text-sm"
        >
          <p className="min-w-40 flex-1 wrap-anywhere">{result}</p>
          {canReturn && fromPicker && (
            <Button size="sm" variant="outline" onClick={() => router.history.back()}>
              Back to previous screen
            </Button>
          )}
        </div>
      )}
      {Array.from(
        new Set([
          ...providers.map((p) => p.id),
          ...(enabled ? (status?.tools.map((t) => t.id) ?? []) : []),
        ]),
      ).map((id) => (
        <ProviderRow
          key={id}
          provider={providers.find((p) => p.id === id)}
          tool={enabled ? status?.tools.find((t) => t.id === id) : undefined}
          busy={busy}
          review={(tool) => {
            install.reset();
            select(tool);
          }}
        />
      ))}
      <Dialog
        open={selected !== null}
        onOpenChange={(open) => {
          if (!open && !install.isPending) select(null);
        }}
      >
        {selected && (
          <DialogContent className="sm:max-w-md" showCloseButton={!install.isPending}>
            <DialogHeader>
              <DialogTitle>
                {selected.latest ? "Update" : "Check and update"} {selected.label}?
              </DialogTitle>
              <DialogDescription>
                {selected.latest
                  ? `Installed ${selected.current} · Available ${selected.latest}. `
                  : `Installed ${selected.current}. The tool checks and installs its own updates. `}
                This changes the CLI for other apps that use it. Finish active sessions first.
              </DialogDescription>
            </DialogHeader>
            <div className="min-w-0 space-y-2 text-xs">
              <p className="break-all text-muted-foreground">{selected.executablePath}</p>
              <div className="flex items-center gap-2 rounded-md border bg-muted/40 p-2">
                <code className="min-w-0 flex-1 break-all">{selected.command}</code>
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label="Copy command"
                  onClick={() => void copyWithFeedback(selected.command ?? "", "Command copied")}
                >
                  <Copy />
                </Button>
              </div>
              {install.error && (
                <p role="alert" className="text-status-failed">
                  {install.error.message}
                </p>
              )}
            </div>
            <DialogFooter>
              <Button variant="outline" disabled={install.isPending} onClick={() => select(null)}>
                Cancel
              </Button>
              <Button disabled={busy || !enabled} onClick={() => install.mutate(selected)}>
                {install.isPending ? (
                  <>
                    <Loader2 className="animate-spin" /> Updating…
                  </>
                ) : (
                  "Update now"
                )}
              </Button>
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>
    </SettingsSection>
  );
}
