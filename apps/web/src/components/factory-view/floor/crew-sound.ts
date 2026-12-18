import { phaseOf, seeded, typingAt } from "./figure-look";
import type { FigureFrame } from "./frames";
import { type Sound, SoundBank } from "./sound-bank";
import type { ScreenFigure } from "./stage";

interface Memory {
  frame: FigureFrame;
  press: number | null;
  pan: number;
}

/** Follow the same pose clock as the renderer. No independent timers or
 * background tracks. A busy room shares one budget for each kind of sound. */
export class CrewSound {
  private readonly bank: SoundBank;
  private readonly previous = new Map<string, Memory>();
  private last = -Infinity;
  private nextPress = 0;
  private nextStep = 0;
  private nextStamp = 0;
  private lastGreeting = -Infinity;
  private nextVoice = 0;

  constructor(readonly ctx: AudioContext) {
    this.bank = new SoundBank(ctx);
  }

  private voice(cue: Sound, seed: string, pan: number, direct = false) {
    const now = this.ctx.currentTime;
    if (now < this.nextVoice && !direct) return;
    this.nextVoice = now + 2.5;
    this.bank.play(cue, pan, 0.86 + 0.32 * seeded(seed, 40), 0.032);
  }

  /** Selecting a character gets an answer, even during a quiet spell. */
  greet(seed: string) {
    if (this.ctx.currentTime - this.lastGreeting < 0.24) return;
    this.lastGreeting = this.ctx.currentTime;
    const figure = [...this.previous.values()].find((m) => m.frame.agent.seed === seed);
    this.voice("hello", seed, figure?.pan ?? 0, true);
  }

  sync(figures: readonly ScreenFigure[], width: number, t: number) {
    // A first frame, a resumed tab or a slow render never replays missed sounds.
    if (t - this.last > 0.3) this.previous.clear();
    this.last = t;
    const visible = new Set<string>();
    for (const { frame, head, foot } of figures) {
      if (!frame || (!head.inView && !foot.inView)) continue;
      const { key, agent, status, stride, stamping, celebrateAt } = frame;
      const pan = (head.x / width - 0.5) * 1.4;
      visible.add(key);
      const old = this.previous.get(key);
      const prev = old?.frame;
      let press = null;
      if (
        status === "working" &&
        frame.desk &&
        stride === null &&
        !frame.carry &&
        !stamping &&
        celebrateAt === null
      ) {
        const { cycle, reading } = typingAt(t, phaseOf(agent.seed));
        // Hand contact at 1/4 and 3/4 of each cycle. Vary the case resonance
        // and force per keystroke, and leave gaps between short phrases.
        press = Math.floor(2 * cycle - 0.5);
        if (old?.press != null && press > old.press && reading < 0.35 && t >= this.nextPress) {
          const force = seeded(agent.seed, press);
          if (force > 0.16) {
            // Let a crowded room breathe between bursts, too.
            this.nextPress = t + (force > 0.94 ? 0.68 : 0.115);
            this.bank.play(
              force > 0.89 ? "space" : "key",
              pan,
              0.9 + 0.24 * seeded(agent.seed, press + 201),
              0.028 + 0.02 * force,
            );
          }
        }
      }
      this.previous.set(key, { frame, press, pan });
      if (!prev) continue;
      if (stamping && !prev.stamping && t >= this.nextStamp) {
        this.nextStamp = t + 0.25;
        this.bank.play("stamp", pan, 1, 0.047);
      } else if (
        prev.stride !== null &&
        t >= this.nextStep &&
        (stride === null || Math.floor(stride * 2) > Math.floor(prev.stride * 2))
      ) {
        this.nextStep = t + 0.13;
        this.bank.play(
          "step",
          pan,
          0.93 + 0.21 * seeded(agent.seed, Math.floor(prev.stride * 2)),
          0.026,
        );
      }
      if (
        (celebrateAt !== null && prev.celebrateAt === null) ||
        (status === "done" && prev.status !== status)
      ) {
        this.voice("cheer", agent.seed, pan);
      } else if (status === "failed" && prev.status !== status) {
        this.voice("oops", agent.seed, pan);
      } else if ((status === "thinking" || status === "approval") && prev.status !== status) {
        this.voice("thinking", agent.seed, pan);
      } else if (frame.desk && prev.stride !== null) {
        this.voice("hello", agent.seed, pan);
      }
    }
    for (const key of this.previous.keys()) if (!visible.has(key)) this.previous.delete(key);
  }
}
