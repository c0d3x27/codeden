import {
  MANUAL_READ_ALOUD_MAX_RATE,
  MANUAL_READ_ALOUD_MIN_RATE,
  type Settings,
} from "@codeden/contracts";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { type TtsVoice, tts } from "@/lib/voice/engines";
import { chooseLocalVoice } from "@/lib/voice/local-voice";
import { manualReader } from "@/lib/voice/manual-read-aloud";
import { kokoroVoiceStatus, useLocalTts } from "./sections-voice-kokoro";
import { SettingRow, SettingsSection, useSettings } from "./settings-ui";

/** Reading speeds offered, within the contract's range. */
export const MANUAL_RATES = [0.75, 1, 1.25, 1.5, 1.75, 2].filter(
  (r) => r >= MANUAL_READ_ALOUD_MIN_RATE && r <= MANUAL_READ_ALOUD_MAX_RATE,
);

/** What the voice row says: the on-device voice that will read, or why none will. */
export function manualVoiceStatus(
  supported: boolean,
  voices: TtsVoice[],
  settings: Settings,
): { ok: boolean; text: string } {
  if (!supported) return { ok: false, text: "This browser can't speak text." };
  const choice = chooseLocalVoice(voices, settings);
  return choice.ok
    ? { ok: true, text: `${choice.voice.label}, on this device.` }
    : { ok: false, text: choice.reason };
}

/**
 * Settings > Voice: reading one message aloud from its Read aloud action (§11.3). It reuses the
 * read-aloud voice above, only ever an on-device browser voice.
 */
export function ManualReadAloudSection({
  browserVoices,
  supported = tts.supported,
}: {
  browserVoices: TtsVoice[];
  /** Whether this browser can speak at all (a prop so tests can say). */
  supported?: boolean;
}) {
  const { settings, update } = useSettings();
  const m = settings.voice.manualReadAloud;
  const kokoro = settings.voice.readAloud.engine === "local";
  const localStatus = useLocalTts(kokoro);
  const status = kokoro
    ? kokoroVoiceStatus(localStatus.data, settings)
    : manualVoiceStatus(supported, browserVoices, settings);
  return (
    <SettingsSection
      title="Read a message aloud"
      description="A speaker button beside Copy on each agent message reads the whole message, whether or not finished messages are read aloud. Speech stays on this device, or on this computer with Local (Kokoro)."
    >
      <SettingRow
        label="Read aloud button"
        help="Play, pause, stop and replay any agent message, older ones included."
      >
        <Switch
          aria-label="Read aloud button"
          checked={m.enabled}
          onCheckedChange={(enabled) => {
            if (!enabled) manualReader.stop();
            update({ voice: { manualReadAloud: { enabled } } });
          }}
        />
      </SettingRow>
      <SettingRow label="Reading speed">
        <Select
          value={String(m.rate)}
          onValueChange={(rate) => update({ voice: { manualReadAloud: { rate: Number(rate) } } })}
        >
          <SelectTrigger size="sm" className="w-24" aria-label="Reading speed">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {MANUAL_RATES.map((r) => (
              <SelectItem key={r} value={String(r)}>
                {`${r}x`}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </SettingRow>
      <SettingRow
        label="Skip code blocks"
        help="Says “Code block skipped” instead of reading fenced code. Inline code is always read."
      >
        <Switch
          aria-label="Skip code blocks"
          checked={m.skipCode}
          onCheckedChange={(skipCode) => update({ voice: { manualReadAloud: { skipCode } } })}
        />
      </SettingRow>
      <SettingRow
        label="Voice"
        help={
          kokoro
            ? "The Kokoro voice chosen above, synthesised on this computer's CPU. Nothing is sent online."
            : "The read-aloud voice chosen above, which must run on this device. With System default, the browser's default voice once the browser confirms it runs on this device, or an on-device voice in the browser's language when the default speaks another language. Online voices are never used."
        }
      >
        <span
          data-testid="manual-voice-status"
          className={status.ok ? "text-xs text-muted-foreground" : "text-xs text-destructive"}
        >
          {status.text}
        </span>
      </SettingRow>
    </SettingsSection>
  );
}
