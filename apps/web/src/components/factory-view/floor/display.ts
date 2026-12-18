import {
  BoxGeometry,
  Group,
  LinearFilter,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  type Ray,
  Vector3,
} from "three";
import type { WorkshopLayout } from "../scene/layout";
import { canvasOf, type Kit } from "./kit";
import { ScreenLight } from "./screen-light";

const WIDTH = 8.4;
const HEIGHT = 5.25;
const BOTTOM = 2.95;
export const PREVIEW_KEY = "app-preview";

/** The big screen above the workshop. Keep one small texture for the lifetime of the stage. */
export class WorkshopDisplay {
  readonly group = new Group();
  readonly light = new ScreenLight(this.group);
  private readonly panel = new Group();
  private readonly canvas = canvasOf(896, 560);
  private readonly texture;
  constructor(kit: Kit) {
    this.texture = kit.canvasTexture(this.canvas);
    this.texture.minFilter = LinearFilter;
    this.texture.generateMipmaps = false;
    const body = kit.matte([0.14, 0.19, 0.26], { metalness: 0.24 });
    const trim = kit.matte([0.49, 0.6, 0.7], { metalness: 0.3 });
    const cube = kit.own(new BoxGeometry());
    const box = (
      root: Group,
      x: number,
      y: number,
      z: number,
      w: number,
      h: number,
      d: number,
      material = body,
    ) => {
      const mesh = new Mesh(cube, material);
      mesh.position.set(x, y, z);
      mesh.scale.set(w, h, d);
      root.add(mesh);
    };
    // The screen sits in the back wall's plane. Both uprights meet the same lintel
    // and stay behind the glass, so the frame shares the hall's projection.
    const bottom = BOTTOM;
    for (const x of [-WIDTH * 0.34, WIDTH * 0.34]) {
      box(this.group, x, 2.4, -0.28, 0.2, 1.88, 0.21, trim);
      box(this.group, x, 1.8, -0.28, 0.36, 0.42, 0.39);
      box(this.group, x, bottom - 0.21, -0.28, 0.31, 0.26, 0.31);
    }
    box(this.group, 0, bottom - 0.18, -0.28, WIDTH - 0.44, 0.14, 0.21, trim);
    this.panel.position.set(0, bottom + HEIGHT / 2, 0);
    box(this.panel, 0, 0, -0.17, WIDTH + 0.32, HEIGHT + 0.32, 0.24, trim);
    box(this.panel, 0, 0, -0.065, WIDTH + 0.22, HEIGHT + 0.22, 0.12);
    box(this.panel, 0, -HEIGHT / 2 - 0.1, -0.02, WIDTH + 0.3, 0.15, 0.22, trim);
    box(this.panel, 0, -HEIGHT / 2 - 0.1, 0.095, 0.98, 0.05, 0.02);
    this.panel.add(
      new Mesh(
        kit.own(new PlaneGeometry(WIDTH, HEIGHT)),
        kit.own(new MeshBasicMaterial({ map: this.texture })),
      ),
    );
    this.group.add(this.panel);
    this.paint(null);
  }

  place(layout: WorkshopLayout, lookoutEnd: number) {
    const { x1, z0 } = layout.bounds;
    const scale = Math.min(1, (x1 - lookoutEnd - 0.8) / (WIDTH + 0.32));
    this.group.scale.setScalar(scale);
    this.group.position.set(
      x1 - Math.min(5.55, (x1 - lookoutEnd) / 2),
      1.5 * (1 - scale),
      z0 + 0.17,
    );
  }

  bounds() {
    const { x, y, z } = this.group.position,
      k = this.group.scale.x;
    return {
      x0: x - k * (WIDTH / 2 + 0.16),
      x1: x + k * (WIDTH / 2 + 0.16),
      z0: z - 0.45,
      z1: z,
      y0: 1.5,
      y1: y + k * (BOTTOM + HEIGHT + 0.16),
    };
  }

  hit(ray: Ray) {
    if (!this.group.visible) return false;
    const local = ray.clone().applyMatrix4(new Matrix4().copy(this.panel.matrixWorld).invert());
    if (local.direction.z >= 0 || local.origin.z < 0) return false;
    const hit = local.at(-local.origin.z / local.direction.z, new Vector3());
    return Math.abs(hit.x) <= WIDTH / 2 && Math.abs(hit.y) <= HEIGHT / 2;
  }

  paint(image: HTMLImageElement | null, mode?: string, title?: string) {
    const ctx = this.canvas.getContext("2d");
    if (!ctx) return;
    const { width: w, height: h } = this.canvas;
    ctx.fillStyle = "#0c1421";
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = "#202e43";
    ctx.fillRect(0, 0, w, 62);
    ctx.fillStyle = mode === "LIVE" ? "#56e2b6" : "#ffb04f";
    ctx.fillRect(0, 0, 9, 62);
    ctx.font = "bold 30px system-ui";
    ctx.fillText(mode ?? "PREVIEW", 26, 42, 154);
    if (image) {
      ctx.fillStyle = "#e6f0ff";
      ctx.font = "500 28px system-ui";
      ctx.fillText(title ?? "App preview", 190, 41);
      const scale = Math.min(w / image.naturalWidth, (h - 62) / image.naturalHeight);
      const width = image.naturalWidth * scale,
        height = image.naturalHeight * scale;
      ctx.drawImage(image, (w - width) / 2, (h + 62 - height) / 2, width, height);
    } else {
      ctx.strokeStyle = "#24364c";
      for (let i = 0; i < w; i += 42) {
        ctx.strokeRect(i, 62, 42, h);
        ctx.strokeRect(0, i + 62, w, 42);
      }
      ctx.textAlign = "center";
      ctx.strokeStyle = "#88a7c6";
      ctx.lineWidth = 8;
      ctx.beginPath();
      ctx.roundRect(w / 2 - 65, 157, 130, 90, 10);
      ctx.stroke();
      ctx.fillStyle = "#88a7c6";
      ctx.fillRect(w / 2 - 34, 263, 68, 8);
      ctx.fillStyle = "#e1ecfa";
      ctx.font = "600 48px system-ui";
      ctx.fillText("App preview", w / 2, 353);
      ctx.fillStyle = "#a4bad4";
      ctx.font = "32px system-ui";
      ctx.fillText("Waiting for browser activity", w / 2, 412);
      ctx.textAlign = "start";
      ctx.lineWidth = 1;
    }
    this.light.read(image, mode === "LIVE");
    this.texture.needsUpdate = true;
  }
}
