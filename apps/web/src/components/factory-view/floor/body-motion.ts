import { DONE_HOP, type FigurePose, phaseOf, SELECT_HOP } from "./figure-look";
import type { FigureFrame } from "./frames";

/** Nearby walkers get a glance from someone waiting, thinking, or between tasks.
 * Limit searches to one storey and to moving figures, even on a crowded floor. */
function attention(f: FigureFrame, walkers: FigureFrame[], t: number) {
  if (f.stride !== null || f.ghost || f.carry || f.stamping || f.celebrateAt !== null) return 0;
  if (f.status !== "idle" && f.status !== "thinking" && f.status !== "blocked") return 0;
  let target = 0,
    best = 2;
  for (const other of walkers) {
    if (Math.abs(other.y - f.y) > 0.35 || other.z < f.z - 0.3) continue;
    const dx = other.x - f.x,
      dz = other.z - f.z;
    const d = Math.hypot(dx, dz);
    if (d >= best) continue;
    best = d;
    target = Math.atan2(dx, Math.max(0.4, dz)) * (1 - d / 2);
  }
  if (best < 2) return Math.max(-0.63, Math.min(0.63, target));
  const phase = phaseOf(f.agent.seed);
  const beat = t / (6 + phase * 3) + phase;
  return Math.sin(Math.PI * beat) * Math.max(0, Math.cos(2 * Math.PI * beat)) ** 4 * 0.36;
}

/** Slight lengthening in flight, compression on impact and a damped rebound. */
function landing(age: number, duration: number) {
  if (age < 0 || age > duration + 0.48) return 0;
  if (duration > 0 && age < duration) return 0.12 * Math.sin((Math.PI * age) / duration);
  const elapsed = age - duration;
  return -0.24 * Math.sin(24 * elapsed) * Math.exp(-9 * elapsed);
}

/** Turn through the short arc at corners. Shorten the bounce when carrying a box. */
export class BodyMotion {
  private yaw: number;
  private previous: number;
  private walking = false;
  private stoppedAt = -Infinity;
  constructor(f: FigureFrame, t: number) {
    this.yaw = f.facing;
    this.previous = t;
  }

  step(
    f: FigureFrame,
    pose: FigurePose,
    t: number,
    still: boolean,
    walkers: FigureFrame[],
    since: number,
    selectedAt: number,
  ) {
    const dt = Math.max(0, t - this.previous);
    this.previous = t;
    if (this.walking && f.stride === null) this.stoppedAt = t;
    this.walking = f.stride !== null;
    if (still) {
      this.yaw = f.facing;
      this.stoppedAt = -Infinity;
      return { turn: f.facing, stretch: 1, reach: 0 };
    }
    const delta = f.facing + attention(f, walkers, t) - this.yaw;
    const angle = Math.atan2(Math.sin(delta), Math.cos(delta));
    this.yaw += angle * (1 - Math.exp(-dt * (this.walking ? 18 : 9)));
    let spring = landing(t - selectedAt, SELECT_HOP.s) * 0.72;
    if (f.celebrateAt !== null || f.status === "done") spring += landing(t - since, DONE_HOP.s);
    if (t - this.stoppedAt < 0.48) spring += landing(t - this.stoppedAt, 0) * 0.62;
    let reach = 0;
    if (f.stride !== null) {
      const stride = f.stride * 2 * Math.PI;
      reach = 0.095 * Math.cos(stride);
      spring -= Math.cos(stride * 2) * (f.carry ? 0.043 : 0.075);
      pose.roll += 0.093 * Math.sin(stride) + 0.06 * Math.sin(angle);
      pose.lean += f.carry ? 0.04 : 0.085;
    } else if (f.stamping) {
      const stamp = Math.sin(t * Math.PI * 3);
      spring -= 0.105 * (1 - Math.abs(stamp));
    } else if (f.status === "working" && f.desk) {
      spring += 0.02 * Math.sin(2 * Math.PI * (t / 0.43 + phaseOf(f.agent.seed)));
    }
    return { turn: this.yaw, stretch: Math.min(1.2, Math.max(0.8, 1 + spring)), reach };
  }
}
