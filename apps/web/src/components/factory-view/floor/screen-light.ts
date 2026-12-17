import { Color, type Group, PointLight, SRGBColorSpace } from "three";
import { canvasOf } from "./kit";

/** Two pools of indirect light from the display. Sample a tiny copy, never read pixels
 * back from the renderer. The small, unshadowed lights only reach nearby surfaces. */
export class ScreenLight {
  private readonly sample = canvasOf(16, 8).getContext("2d", { willReadFrequently: true });
  private readonly lamps = [-2.15, 2.15].map((x) => {
    const lamp = new PointLight(0x000000, 1, 7.5, 2);
    lamp.position.set(x, 3.2, 1.25);
    return { lamp, goal: new Color(0), current: new Color(0) };
  });
  private nextSample = 0;
  private last = 0;
  private live = false;
  settling = false;

  constructor(root: Group) {
    for (const { lamp } of this.lamps) root.add(lamp);
  }

  read(image: HTMLImageElement | null, live: boolean) {
    const now = performance.now();
    if (image && live && this.live && now < this.nextSample) return;
    this.live = live;
    this.nextSample = now + 300;
    const ctx = this.sample;
    if (!image || !ctx) {
      for (const { goal } of this.lamps) goal.set(0);
      return;
    }
    ctx.clearRect(0, 0, 16, 8);
    ctx.drawImage(image, 0, 0, 16, 8);
    // One average per half, in linear colour space, including the page's brightness.
    const pixel = new Color();
    const pixels = ctx.getImageData(0, 0, 16, 8).data;
    for (const [side, { goal }] of this.lamps.entries()) {
      goal.set(0);
      for (let y = 0; y < 8; y++)
        for (let x = side * 8; x < (side + 1) * 8; x++) {
          const i = (y * 16 + x) * 4;
          pixel.setRGB(
            (pixels[i] ?? 0) / 255,
            (pixels[i + 1] ?? 0) / 255,
            (pixels[i + 2] ?? 0) / 255,
            SRGBColorSpace,
          );
          goal.add(pixel.multiplyScalar((pixels[i + 3] ?? 0) / (255 * 64)));
        }
    }
  }

  update(t: number, dark: boolean, reduced: boolean, stopped: boolean) {
    const amount = reduced ? 1 : 1 - Math.exp(-Math.min(0.1, Math.max(0, t - this.last)) * 3.8);
    this.last = t;
    this.settling = false;
    for (const { lamp, current, goal } of this.lamps) {
      current.lerp(goal, amount);
      if (
        Math.abs(current.r - goal.r) + Math.abs(current.g - goal.g) + Math.abs(current.b - goal.b) >
        0.01
      )
        this.settling = true;
      else current.copy(goal);
      lamp.color.copy(current);
      lamp.intensity = (dark ? 12 : 5) * (stopped ? 0.4 : 1);
    }
  }
}
