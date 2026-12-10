import { defaultSettings } from "@codeden/contracts";
import { Pause, Play, RotateCcw, Square, Volume2 } from "lucide-react";
import type { ReactNode } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useSnapshotData } from "@/lib/queries";
import { manualReader } from "@/lib/voice/manual-read-aloud";

const fallback = defaultSettings();

const ACTION =
  "flex items-center gap-1 rounded-sm text-3xs text-muted-foreground hover:text-foreground focus-visible:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";

function Action({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button type="button" aria-label={label} className={ACTION} onClick={onClick}>
          {children}
        </button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

/** Whether this message is the one being read aloud on demand right now. */
export function useReadingThis(messageId: string): boolean {
  return manualReader.store((s) => s.messageId === messageId);
}

/**
 * The Read aloud action of one assistant message (§11.3): a speaker button that reads the whole
 * message, and while it is being read, pause or resume, stop and replay with where it is.
 */
export function ReadAloudAction({ messageId, text }: { messageId: string; text: string }) {
  const settings = useSnapshotData((s) => s.settings, fallback);
  const status = manualReader.store((s) => (s.messageId === messageId ? s.status : "idle"));
  const chunk = manualReader.store((s) => (s.messageId === messageId ? s.chunk : 0));
  const total = manualReader.store((s) => (s.messageId === messageId ? s.total : 0));
  const start = () => manualReader.start(messageId, text, settings);

  if (status === "idle") {
    return (
      <Action label="Read aloud" onClick={start}>
        <Volume2 className="size-3" />
      </Action>
    );
  }
  const progress = total > 1 ? ` ${chunk + 1}/${total}` : "";
  return (
    <span className="flex items-center gap-2" data-testid="read-aloud-controls">
      {status === "paused" ? (
        <Action label="Resume" onClick={() => manualReader.resume()}>
          <Play className="size-3" />
        </Action>
      ) : (
        <Action label="Pause" onClick={() => manualReader.pause()}>
          <Pause className="size-3" />
        </Action>
      )}
      <Action label="Stop" onClick={() => manualReader.stop()}>
        <Square className="size-3" />
      </Action>
      <Action label="Read from the start" onClick={start}>
        <RotateCcw className="size-3" />
      </Action>
      <span role="status" className="text-3xs text-foreground">
        {status === "paused" ? "Paused" : status === "loading" ? "Starting" : "Reading aloud"}
        {progress}
      </span>
    </span>
  );
}
