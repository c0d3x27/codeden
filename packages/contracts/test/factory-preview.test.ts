import { expect, it } from "vitest";
import { FactoryPreview, PreviewAction } from "../src";

it("round trips a local preview and requires a launch plan and a loopback URL", () => {
  const state = {
    phase: "running",
    branch: "main",
    sha: "abc",
    syncedAt: null,
    localNote: null,
    plan: { id: "p", setup: [], command: "pnpm dev", cwd: ".", port: 3000 },
    url: "http://localhost:3000/",
    error: null,
    output: "",
  };
  expect(FactoryPreview.parse(JSON.parse(JSON.stringify(state)))).toEqual(state);
  expect(
    FactoryPreview.safeParse({ ...state, url: "https://localhost:3000@example.com" }).success,
  ).toBe(false);
  expect(PreviewAction.parse({ action: "start", planId: "p", command: "other" })).toEqual({
    action: "start",
    planId: "p",
  });
  expect(PreviewAction.safeParse({ action: "start" }).success).toBe(false);
});
