import type { BrowserAgentAction } from "@codeden/contracts";

export const ACTION_LABEL: Record<BrowserAgentAction, string> = {
  navigate: "Navigating",
  snapshot: "Reading page",
  screenshot: "Taking screenshot",
  click: "Clicking",
  hover: "Hovering",
  drag: "Dragging",
  scroll: "Scrolling",
  type: "Typing",
  press: "Pressing a key",
  select: "Selecting",
  upload: "Uploading",
  dialog: "Handling dialog",
  wait: "Waiting",
  evaluate: "Running script",
  logs: "Reading logs",
};
