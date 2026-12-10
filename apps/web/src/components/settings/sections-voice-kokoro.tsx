import type {
  KokoroModelId,
  LocalTtsModel,
  LocalTtsStatus,
  LocalTtsVoice,
  Settings,
} from "@codeden/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Cpu, Download, Loader2, RotateCw, Trash2, WifiOff } from "lucide-react";
import { useCallback } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useClient } from "@/lib/api";
import { formatBytes } from "@/lib/format";
import { cn } from "@/lib/utils";
import { SettingRow, useSettings } from "./settings-ui";

export const LOCAL_TTS_KEY = ["voice", "tts-local"] as const;

/** Local Kokoro status (§11.3); polls while a download runs. */
export function useLocalTts(enabled = true) {
  const client = useClient();
  return useQuery({
    queryKey: LOCAL_TTS_KEY,
    queryFn: () => client.voice.localTtsStatus(),
    enabled,
    retry: false,
    refetchInterval: (query) => {
      const s = query.state.data;
      const busy =
        s?.runtime.state === "downloading" || s?.models.some((m) => m.state === "downloading");
      return busy ? 700 : false;
    },
  });
}

function useLocalTtsActions() {
  const client = useClient();
  const queryClient = useQueryClient();
  const run = useCallback(
    async (label: string, fn: () => Promise<LocalTtsStatus>) => {
      try {
        queryClient.setQueryData(LOCAL_TTS_KEY, await fn());
      } catch (error) {
        toast.error(label, { description: (error as Error).message });
      }
    },
    [queryClient],
  );
  return {
    download: (id: KokoroModelId) =>
      run("Couldn't start the download", () => client.voice.downloadLocalTtsModel(id)),
    remove: (id: KokoroModelId) =>
      run("Couldn't delete the model", () => client.voice.deleteLocalTtsModel(id)),
  };
}

const percent = (received: number, total: number) =>
  total > 0 ? Math.min(100, Math.floor((received / total) * 100)) : 0;

/** `Heart · English (US), female`. */
export const kokoroVoiceLabel = (v: LocalTtsVoice) => `${v.name} · ${v.languageLabel}, ${v.gender}`;

/** One line describing where a Kokoro model stands. */
export function kokoroStatusText(status: LocalTtsStatus, model: LocalTtsModel): string {
  if (!status.supported) return status.unsupportedReason ?? "Not available on this machine";
  if (model.state === "downloading") {
    if (status.runtime.state === "downloading") {
      return `Downloading the speech runtime… ${percent(status.runtime.receivedBytes, status.runtime.totalBytes)}%`;
    }
    return `Downloading ${percent(model.receivedBytes, model.totalBytes)}% of ${formatBytes(model.totalBytes)}`;
  }
  if (model.state === "installed") {
    return `Installed · ${formatBytes(status.diskBytes)} on disk with the runtime`;
  }
  if (model.state === "failed") return model.error ?? "The download failed";
  const runtime = status.runtime.state === "installed" ? 0 : status.runtime.totalBytes;
  const resume =
    model.receivedBytes > 0 ? ` (${percent(model.receivedBytes, model.totalBytes)}% done)` : "";
  return `Not downloaded · ${formatBytes(model.totalBytes + runtime)} download${resume}`;
}

/** What the on-demand voice row says when Kokoro reads. */
export function kokoroVoiceStatus(
  status: LocalTtsStatus | undefined,
  settings: Settings,
): { ok: boolean; text: string } {
  if (!status) return { ok: true, text: "Checking local Kokoro…" };
  const local = settings.voice.readAloud.local;
  const model = status.models.find((m) => m.id === local.model);
  const voice = status.voices.find((v) => v.id === local.voice);
  if (!status.supported) return { ok: false, text: status.unsupportedReason ?? "Not available" };
  if (model?.state !== "installed") {
    return { ok: false, text: "Download the Kokoro model above to read aloud with it." };
  }
  if (!voice) return { ok: false, text: "Choose a Kokoro voice above." };
  return { ok: true, text: `Kokoro ${voice.name}, on this computer's CPU.` };
}

function KokoroModelStatus({ status, model }: { status: LocalTtsStatus; model: LocalTtsModel }) {
  const actions = useLocalTtsActions();
  const downloading = model.state === "downloading";
  const progress =
    status.runtime.state === "downloading"
      ? percent(status.runtime.receivedBytes, status.runtime.totalBytes)
      : percent(model.receivedBytes, model.totalBytes);
  return (
    <div className="flex min-w-0 items-center gap-3" data-testid="kokoro-model-status">
      <div className="min-w-0 flex-1">
        <div
          className={cn(
            "truncate text-2xs",
            model.state === "failed" || !status.supported
              ? "text-status-failed/90"
              : model.state === "installed"
                ? "text-status-done"
                : "text-muted-foreground",
          )}
          title={kokoroStatusText(status, model)}
        >
          {kokoroStatusText(status, model)}
        </div>
        {downloading && (
          <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-muted">
            <div
              className="h-full rounded-full bg-primary transition-[width] duration-500"
              style={{ width: `${progress}%` }}
            />
          </div>
        )}
      </div>
      {status.supported && model.state === "missing" && (
        <Button size="sm" variant="outline" onClick={() => void actions.download(model.id)}>
          <Download /> {model.receivedBytes > 0 ? "Resume" : "Download"}
        </Button>
      )}
      {status.supported && model.state === "failed" && (
        <Button size="sm" variant="outline" onClick={() => void actions.download(model.id)}>
          <RotateCw /> Retry
        </Button>
      )}
      {downloading && (
        <Button size="sm" variant="ghost" onClick={() => void actions.remove(model.id)}>
          <Loader2 className="animate-spin" /> Cancel
        </Button>
      )}
      {model.state === "installed" && (
        <Button
          size="sm"
          variant="ghost"
          className="text-muted-foreground"
          aria-label={`Delete the ${model.label} model`}
          onClick={() => void actions.remove(model.id)}
        >
          <Trash2 /> Delete
        </Button>
      )}
    </div>
  );
}

/**
 * Settings › Voice › Read aloud rows for local Kokoro (§11.3): model, download status, voice
 * and a test. Kokoro runs on the CodeDen server's CPU and needs no network once downloaded.
 */
export function KokoroRows({ test }: { test: { run: () => void; pending: boolean } }) {
  const { settings, update } = useSettings();
  const local = settings.voice.readAloud.local;
  const query = useLocalTts();
  const status = query.data;
  const model = status?.models.find((m) => m.id === local.model);
  const voices = status?.voices ?? [];
  const groups = [...new Set(voices.map((v) => `${v.languageLabel}|${v.gender}`))];
  return (
    <>
      <SettingRow
        label="Kokoro model"
        help={
          query.error
            ? `Couldn't read local Kokoro: ${query.error.message}`
            : `Downloaded once into ${status?.location ?? "the CodeDen folder"}. Speech is made on this computer's CPU.`
        }
        stacked
      >
        <div className="flex flex-col gap-3">
          <Select
            value={local.model}
            onValueChange={(id) =>
              update({ voice: { readAloud: { local: { model: id as KokoroModelId } } } })
            }
          >
            <SelectTrigger size="sm" className="w-72" aria-label="Kokoro model">
              <SelectValue>
                {model ? `${model.label} · ${formatBytes(model.totalBytes)}` : local.model}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {(status?.models ?? []).map((m) => (
                <SelectItem key={m.id} value={m.id}>
                  <span className="flex w-full items-center gap-2">
                    <span>{m.label}</span>
                    <span className="text-2xs text-muted-foreground">
                      {formatBytes(m.totalBytes)} · {m.hint}
                      {m.recommended ? " · recommended" : ""}
                    </span>
                    {m.state === "installed" && (
                      <Check className="ml-auto size-3 text-status-done" />
                    )}
                  </span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {status && model ? (
            <KokoroModelStatus status={status} model={model} />
          ) : (
            <div className="text-2xs text-muted-foreground">Checking local Kokoro…</div>
          )}
          <div
            className="flex flex-wrap gap-3 text-2xs text-muted-foreground"
            data-testid="kokoro-indicators"
          >
            <span className="flex items-center gap-1">
              <WifiOff className="size-3" /> Works offline
            </span>
            <span className="flex items-center gap-1">
              <Cpu className="size-3" /> CPU only, no GPU
            </span>
            <span>English voices (US and UK)</span>
          </div>
        </div>
      </SettingRow>
      <SettingRow label="Kokoro voice" help="Heart is Kokoro's most natural voice.">
        <div className="flex items-center gap-2">
          <Select
            value={local.voice}
            onValueChange={(voice) => update({ voice: { readAloud: { local: { voice } } } })}
          >
            <SelectTrigger size="sm" className="w-64" aria-label="Kokoro voice">
              <SelectValue>
                {(() => {
                  const v = voices.find((x) => x.id === local.voice);
                  return v ? kokoroVoiceLabel(v) : local.voice;
                })()}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {groups.map((g) => {
                const [language, gender] = g.split("|");
                return (
                  <SelectGroup key={g}>
                    <SelectLabel>{`${language}, ${gender}`}</SelectLabel>
                    {voices
                      .filter((v) => `${v.languageLabel}|${v.gender}` === g)
                      .map((v) => (
                        <SelectItem key={v.id} value={v.id}>
                          {v.name}
                          {v.recommended ? " · recommended" : ""}
                        </SelectItem>
                      ))}
                  </SelectGroup>
                );
              })}
            </SelectContent>
          </Select>
          <Button
            size="sm"
            variant="outline"
            disabled={model?.state !== "installed" || test.pending}
            onClick={test.run}
          >
            Test voice
          </Button>
        </div>
      </SettingRow>
    </>
  );
}
