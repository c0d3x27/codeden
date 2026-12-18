import { setTimeout as delay } from "node:timers/promises";
import type { BrowserMouseAction } from "@codeden/contracts";
import type { CDPSession, Locator, Page } from "playwright-core";
import type { BrowserSession } from "./session";

// A screenshot on a tab the user is simply viewing needs no extra CDP round trips.
const marked = new WeakSet<Page>();

type Point = { x: number; y: number };
type Cue = BrowserMouseAction | "type" | "press" | "select" | "upload";

/**
 * Both a screencast and a desktop view see the same composited page. Draw in a named
 * isolated world so the site's scripts, styles and globals don't implement the cue.
 * Send just viewport coordinates and a fixed action kind, never tool arguments.
 */
const DRAW = `({x, y, action}) => {
  const doc = document.documentElement;
  if (!doc || x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return 0;
  globalThis.pointer?.remove();
  const node = document.createElement("div");
  node.setAttribute("aria-hidden", "true");
  node.inert = true;
  node.style.cssText = "all:initial!important;position:fixed!important;inset:0!important;pointer-events:none!important;overflow:hidden!important;z-index:2147483647!important;contain:strict!important";
  const root = node.attachShadow({mode:"closed"});
  const cursor = document.createElement("div");
  cursor.style.cssText = "position:absolute;top:0;left:0;pointer-events:none";
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("width","25");
  svg.setAttribute("height","28");
  svg.style.cssText = "position:absolute;top:-3px;left:-3px;filter:drop-shadow(0 1px 2px #0009)";
  const arrow = document.createElementNS(svg.namespaceURI, "path");
  arrow.setAttribute("d","M3 3 L21 15 L13 16 L9 24 Z");
  arrow.setAttribute("fill","#ffa52f");
  arrow.setAttribute("stroke","#201609");
  arrow.setAttribute("stroke-width","1.8");
  arrow.setAttribute("stroke-linejoin","round");
  svg.append(arrow);
  const ring = document.createElement("div");
  ring.style.cssText = "position:absolute;left:-13px;top:-13px;width:22px;height:22px;border:2px solid #ffa52f;background:#ffa52f38;box-shadow:0 0 0 1px #0004;border-radius:50%";
  cursor.append(ring,svg);
  root.append(cursor);
  doc.append(node);
  globalThis.pointer = node;
  const previous = globalThis.lastPoint;
  const at = (x,y) => "translate3d("+x+"px,"+y+"px,0)";
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const move = !previous || reduced ? 0 : Math.min(185, Math.hypot(x-previous.x,y-previous.y)*0.55);
  cursor.style.transform = at(x,y);
  if (move) cursor.animate([{transform:at(previous.x,previous.y)},{transform:at(x,y)}],{duration:move,easing:"ease-out"});
  globalThis.lastPoint = {x,y};
  if (!reduced && action !== "hover") {
    ring.animate([{transform:"scale(.45)",opacity:1},{transform:"scale(1.8)",opacity:0}],{delay:move,duration:470,fill:"both"});
  }
  cursor.animate([{opacity:1},{opacity:0}],{delay:move+1250,duration:reduced ? 1 : 250,fill:"forwards"});
  setTimeout(() => node.remove(), move+1550);
  return move + (action === "click" ? 65 : 0);
}`;

async function draw(cdp: CDPSession, point: Point | null, action?: Cue) {
  const { frameTree } = await cdp.send("Page.getFrameTree");
  const { executionContextId } = await cdp.send("Page.createIsolatedWorld", {
    frameId: frameTree.frame.id,
    worldName: "CodeDen agent pointer",
  });
  const expression = point
    ? `(${DRAW})(${JSON.stringify({ x: point.x, y: point.y, action })})`
    : "globalThis.pointer?.remove()";
  const { result } = await cdp.send("Runtime.evaluate", {
    contextId: executionContextId,
    expression,
    returnByValue: true,
    silent: true,
  });
  if (typeof result.value === "number" && result.value > 0)
    await delay(Math.min(250, result.value));
}

/** Visual feedback must never prevent a tool call or hold up a busy page. */
export async function indicate(
  session: BrowserSession,
  tabId: string,
  target: Locator | Point,
  action: Cue,
) {
  if (session.engine !== "native" && !session.screencast.viewerCount) return;
  try {
    let point: Point;
    if ("boundingBox" in target) {
      const timeout = 300;
      if (action !== "press" && action !== "upload")
        await target.scrollIntoViewIfNeeded({ timeout });
      const box = await target.boundingBox({ timeout });
      if (!box) return;
      point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    } else point = target;
    marked.add(session.page(tabId));
    await session.withPointer(tabId, (cdp) => draw(cdp, point, action));
  } catch {
    // A moving or hidden element can still be actionable. Let Playwright decide.
  }
}

/** Clear before capturing evidence, even if the viewer has just left. */
export async function clearPointer(session: BrowserSession, tabId: string) {
  const page = session.page(tabId);
  if (!marked.has(page)) return;
  try {
    await session.withPointer(tabId, (cdp) => draw(cdp, null));
    marked.delete(page);
  } catch {
    // A navigation can destroy the old document before the capture.
  }
}
