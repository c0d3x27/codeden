import { Volume2, VolumeX } from "lucide-react";
import { type Ref, useEffect, useImperativeHandle, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { placesOf, type ViewPipeline, type ViewPlace } from "../stages";

import { CrewSound } from "./crew-sound";
import type { ScreenFigure } from "./stage";

const STORAGE = "codeden.factoryView.sound";
const notes = {
  handoff: [392, 523.25],
  merged: [523.25, 659.25, 783.99],
  attention: [493.88, 392],
};
type Cue = keyof typeof notes;

/** Short soft mallet sounds. A quick attack and an exponential tail keep each note click-free. */
function play(ctx: AudioContext, cue: Cue) {
  const short = cue === "handoff";
  for (const [i, hz] of notes[cue].entries()) {
    const time = ctx.currentTime + 0.01 + i * (short ? 0.055 : 0.095);
    const osc = ctx.createOscillator(),
      gain = ctx.createGain();
    osc.frequency.value = hz;
    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.exponentialRampToValueAtTime(short ? 0.014 : 0.024, time + 0.009);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + (short ? 0.135 : 0.29));
    osc.connect(gain).connect(ctx.destination);
    osc.start(time);
    osc.stop(time + 0.31);
  }
}

function cueFor(before: Map<string, ViewPlace>, after: Map<string, ViewPlace>): Cue | undefined {
  let cue: Cue | undefined;
  for (const [id, place] of after) {
    const prev = before.get(id);
    if (prev === place) continue;
    if (place === "needs_you") return "attention";
    if (!prev) continue;
    if (place === "merged") cue = "merged";
    else cue ??= "handoff";
  }
  return cue;
}

export interface FloorSoundHandle {
  sync: (figures: readonly ScreenFigure[], width: number, t: number) => void;
  greet: (seed: string) => void;
}

/** Sound is local to the visible floor. Never replay the initial snapshot or background events. */
export function FloorSound({
  ref,
  pipeline,
  stopped,
  reduced,
}: {
  ref: Ref<FloorSoundHandle>;
  pipeline: ViewPipeline;
  stopped: boolean;
  reduced: boolean;
}) {
  const [enabled, setEnabled] = useState(() => localStorage.getItem(STORAGE) === "on");
  const room = useRef<CrewSound | null>(null);
  const previous = useRef<Map<string, ViewPlace> | null>(null);
  const last = useRef(-Infinity);
  const active = enabled && !stopped;

  useImperativeHandle(ref, () => ({
    sync(figures, width, t) {
      if (active && !reduced && !document.hidden && room.current?.ctx.state === "running")
        room.current.sync(figures, width, t);
    },
    greet(seed) {
      if (active && !document.hidden && room.current?.ctx.state === "running")
        room.current.greet(seed);
    },
  }));

  // With a remembered preference, wait for a gesture before creating audio.
  // Closing the context cuts off tails and prevents a backlog on tab switches.
  useEffect(() => {
    if (!active) return;
    function close() {
      void room.current?.ctx.close().catch(() => {});
      room.current = null;
    }
    function unlock() {
      if (document.hidden) return;
      try {
        room.current ??= new CrewSound(new AudioContext());
        const { ctx } = room.current;
        if (ctx.state !== "running") void ctx.resume().catch(() => {});
      } catch {
        /* Audio can be unavailable in a locked-down browser. */
      }
    }
    function visibility() {
      if (document.hidden) close();
      else if (navigator.userActivation?.hasBeenActive) unlock();
    }
    visibility();
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pointerup", unlock);
    window.addEventListener("keydown", unlock);
    return () => {
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pointerup", unlock);
      window.removeEventListener("keydown", unlock);
      close();
    };
  }, [active]);

  useEffect(() => {
    const before = previous.current;
    const after = placesOf(pipeline);
    previous.current = after;
    const ctx = room.current?.ctx;
    if (!enabled || !before || document.hidden || stopped || ctx?.state !== "running") return;
    const cue = cueFor(before, after);
    const now = performance.now();
    if (cue && now - last.current > 1200) {
      last.current = now;
      play(ctx, cue);
    }
  }, [enabled, pipeline, stopped]);

  function toggle() {
    if (!enabled && !stopped && !document.hidden) {
      try {
        const ctx = new AudioContext();
        room.current = new CrewSound(ctx);
        void ctx.resume().catch(() => {});
        room.current.greet("welcome");
      } catch {
        return;
      }
    }
    localStorage.setItem(STORAGE, enabled ? "off" : "on");
    setEnabled(!enabled);
  }
  return (
    <Button
      variant="ghost"
      size="sm"
      aria-label="Factory sounds"
      aria-pressed={enabled}
      title={
        enabled
          ? "Mute factory sounds"
          : "Enable typing, footsteps, character voices and factory alerts"
      }
      onClick={toggle}
    >
      {enabled ? <Volume2 className="text-primary" /> : <VolumeX />}
    </Button>
  );
}
