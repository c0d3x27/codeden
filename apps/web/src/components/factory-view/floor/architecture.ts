import { type BoxGeometry, Group, type Matrix4, MeshBasicMaterial } from "three";
import type { Rgb } from "@/lib/oklch";
import type { Box, LayoutZone } from "../scene/layout";
import { at, type Kit } from "./kit";
import type { FloorPalette } from "./palette";

/** The same window bays, exposed frame and inset strip lights on both storeys.
 * Batch the solid parts and the illuminated panes separately, regardless of hall length. */
export function architecture(
  bounds: Box,
  height: number,
  zones: readonly LayoutZone[] | null,
  p: FloorPalette,
  kit: Kit,
  unit: BoxGeometry,
) {
  const { x0, x1, z0, z1 } = bounds;
  const width = x1 - x0,
    depth = z1 - z0,
    cx = (x0 + x1) / 2,
    cz = (z0 + z1) / 2;
  const frame: Matrix4[] = [],
    lamps: Matrix4[] = [];
  const metals: Rgb[] = [],
    colours: Rgb[] = [];
  const part = (
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    d: number,
    tint: Rgb,
    lit = false,
  ) => {
    (lit ? lamps : frame).push(at(x, y, z, 0, [w, h, d]));
    (lit ? colours : metals).push(tint);
  };
  const white: Rgb = [0.94, 0.98, 1];
  const blue: Rgb = p.dark ? [0.53, 0.8, 0.97] : [0.49, 0.72, 0.89];
  const upper = !zones;
  const trim = upper ? blue : p.lane;
  const base = upper ? -0.19 : -0.03;
  part(cx, base - 0.11, cz, width + 0.35, 0.26, depth + 0.35, p.sign);
  part(cx, base - 0.28, cz, width + 0.12, 0.09, depth + 0.12, p.steel);
  part(cx, base - 0.09, z1 + 0.18, width + 0.32, 0.04, 0.02, trim, true);
  part(x1 + 0.18, base - 0.09, cz, 0.02, 0.04, depth + 0.32, trim, true);

  // Precast sections with light fittings tucked under the top beam.
  part(cx, height, z0, width + 0.28, 0.11, 0.22, p.steel);
  part(x0, height, cz, 0.22, 0.11, depth + 0.24, p.steel);
  const sections = Math.max(2, Math.round(width / 3));
  const posts = zones
    ? [x0, ...zones.map((z) => z.x1 + 0.15), x1]
    : Array.from({ length: sections + 1 }, (_, i) => x0 + (i * width) / sections);
  for (const [i, x] of posts.entries()) {
    part(x, height / 2, z0 + 0.015, 0.09, height, 0.12, p.sign);
    part(x, 0.18, z0 + 0.05, 0.16, 0.36, 0.16, p.steel);
    const next = posts[i + 1];
    if (next === undefined) break;
    const pitch = next - x;
    const mid = x + pitch / 2;
    part(mid, height + 0.04, z0 + 0.1, pitch * 0.59, 0.1, 0.2, p.sign);
    part(mid, height + 0.035, z0 + 0.21, pitch * 0.52, 0.056, 0.04, upper ? blue : white, true);
    part(mid, base - 0.15, z1 + 0.19, 0.25, 0.08, 0.03, p.steel);
    if (!upper) {
      part(mid, 0.46, z0 + 0.03, pitch - 0.12, 0.055, 0.06, p.steel);
      part(mid, 0.32, z0 + 0.03, pitch - 0.12, 0.032, 0.05, p.lane);
    }
  }

  // Recessed, two-tone clerestory windows above the repair bay and lookout.
  const count = Math.ceil(depth / 0.62);
  const pane = (depth - 0.3) / count;
  part(x0 + 0.03, height * 0.59, cz, 0.06, height * 0.69, depth - 0.18, p.sign);
  for (let i = 0; i < count; i++) {
    const z = z0 + 0.15 + (i + 0.5) * pane;
    part(x0 + 0.065, height * 0.73, z, 0.025, height * 0.29, pane - 0.06, blue, true);
    part(x0 + 0.065, height * 0.43, z, 0.025, height * 0.23, pane - 0.06, [0.27, 0.52, 0.73], true);
  }
  part(x0 + 0.09, height * 0.255, cz, 0.19, 0.08, depth - 0.14, p.steel);
  const group = new Group();
  const structure = kit.instanced(
    unit,
    kit.matte(null, { roughness: 0.52, metalness: 0.15 }),
    frame,
    metals,
    { receive: true },
  );
  const light = kit.instanced(unit, kit.own(new MeshBasicMaterial()), lamps, colours, {});
  if (structure) group.add(structure);
  if (light) group.add(light);
  return group;
}
