import type { FactoryWorkItem } from "@codeden/contracts";
import { useLayoutEffect, useRef } from "react";
import { cardNumber } from "@/components/factory-view/stages";
import { usePrefersReducedMotion } from "@/lib/motion";
import "./pipeline.css";

export interface PipelineLocation {
  item: FactoryWorkItem;
  place: string;
}

/** Track identities, not positions. Reorders, size changes, initial loads and new items
 * don't count as handoffs. Both endpoints are measured after the new layout settles. */
export function usePipelineMotion(projectId: string, locations: PipelineLocation[]) {
  const ref = useRef<HTMLDivElement>(null);
  const reduced = usePrefersReducedMotion();
  const last = useRef<{ projectId: string; places: Map<string, string> } | null>(null);
  useLayoutEffect(() => {
    const root = ref.current;
    const previous = last.current;
    last.current = {
      projectId,
      places: new Map(locations.map(({ item, place }) => [item.id, place])),
    };
    if (!root || !previous || previous.projectId !== projectId || reduced || document.hidden)
      return;
    const routes = new Set<string>();
    for (const { item, place } of locations) {
      const from = previous.places.get(item.id);
      if (!from || from === place || routes.has(`${from}:${place}`)) continue;
      const start = root.querySelector<HTMLElement>(`[data-transfer="${from}"]`);
      const end = root.querySelector<HTMLElement>(`[data-transfer="${place}"]`);
      if (!start || !end) continue;
      routes.add(`${from}:${place}`);
      transfer(root, start, end, cardNumber(item));
      if (routes.size === 4) break;
    }
  }, [projectId, locations, reduced]);
  useLayoutEffect(() => {
    const root = ref.current;
    if (reduced) return;
    return () => {
      for (const flight of root?.querySelectorAll(".pipeline-flight") ?? []) flight.remove();
    };
  }, [reduced]);
  return ref;
}

/** An inert, short-lived issue tag follows the handoff. Keep it within the scrolling view. */
function transfer(root: HTMLElement, from: HTMLElement, to: HTMLElement, label: string) {
  const rect = root.getBoundingClientRect();
  const origin = from.getBoundingClientRect(),
    target = to.getBoundingClientRect();
  if (!origin.width || !target.width || !to.animate) return;
  const tint =
    getComputedStyle(to).getPropertyValue("--flow-tint").trim() || "var(--status-running)";
  const point = (r: DOMRect) =>
    [
      r.x + r.width / 2 - rect.x + root.scrollLeft,
      r.y + r.height / 2 - rect.y + root.scrollTop,
    ] as const;
  const [x, y] = point(origin),
    [u, v] = point(target);
  const tag = document.createElement("span");
  tag.className = "pipeline-flight";
  tag.setAttribute("aria-hidden", "true");
  tag.textContent = label;
  tag.style.setProperty("--flow-tint", tint);
  root.append(tag);
  const at = (a: number, b: number) => `translate3d(${a}px,${b}px,0) translate(-50%,-50%)`;
  const arc = Math.min(38, Math.abs(x - u) * 0.17, y * 0.6, v * 0.6);
  const flight = tag.animate(
    [
      { transform: at(x, y), opacity: 0 },
      { opacity: 1, offset: 0.13 },
      { transform: at((x + u) / 2, (y + v) / 2 - arc), opacity: 1, offset: 0.5 },
      { opacity: 1, offset: 0.86 },
      { transform: at(u, v), opacity: 0 },
    ],
    { duration: 840, easing: "ease-in-out", fill: "both" },
  );
  flight.onfinish = flight.oncancel = () => tag.remove();
  to.animate(
    [
      { boxShadow: `0 0 0 2px ${tint}, 0 0 16px color-mix(in oklab, ${tint} 30%, transparent)` },
      { boxShadow: "none" },
    ],
    { duration: 750, delay: 640 },
  );
}
