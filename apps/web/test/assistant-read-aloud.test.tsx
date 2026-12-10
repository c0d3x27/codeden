import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AssistantMessage } from "@/components/thread/messages";
import { createMockClient } from "@/lib/api/mock";
import { copyWithFeedback } from "@/lib/copy";
import { manualReader } from "@/lib/voice/manual-read-aloud";
import { renderWithClient } from "./utils";

vi.mock("@/lib/copy", () => ({ copyWithFeedback: vi.fn(async () => true) }));

const message = (text: string, streaming = false, id = "a1") => (
  <AssistantMessage
    item={{ id, kind: "assistant_message", status: "completed", text }}
    streaming={streaming}
  />
);

beforeEach(() => {
  manualReader.store.setState({ messageId: null, status: "idle", chunk: 0, total: 0 });
});
afterEach(() => vi.restoreAllMocks());

describe("assistant message Read aloud action", () => {
  it("sits next to Copy on a finished message and reads that message", () => {
    const start = vi.spyOn(manualReader, "start").mockImplementation(() => undefined);
    renderWithClient(message("## Done\n\nAll tests pass."));
    const copy = screen.getByRole("button", { name: "Copy" });
    const read = screen.getByRole("button", { name: "Read aloud" });
    expect(copy.parentElement).toBe(read.parentElement);
    fireEvent.click(read);
    expect(start).toHaveBeenCalledWith("a1", "## Done\n\nAll tests pass.", expect.anything());
    // Finished-turn read-aloud is off by default; the manual action does not depend on it.
    expect(start.mock.calls[0]?.[2].voice.readAloud.enabled).toBe(false);
  });

  it("keeps Copy working as before", () => {
    renderWithClient(message("Copy me."));
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    expect(copyWithFeedback).toHaveBeenCalledWith("Copy me.", "Copied message");
  });

  it("is not offered while streaming, for empty messages or for code-only messages", () => {
    const { unmount } = renderWithClient(message("Still typing", true));
    expect(screen.queryByRole("button", { name: "Read aloud" })).toBeNull();
    unmount();
    const empty = renderWithClient(message(""));
    expect(screen.queryByRole("button", { name: "Read aloud" })).toBeNull();
    empty.unmount();
    renderWithClient(message("```ts\nconst a = 1;\n```"));
    expect(screen.getByRole("button", { name: "Copy" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Read aloud" })).toBeNull();
  });

  it("is hidden when switched off in Settings > Voice", async () => {
    const client = createMockClient();
    await client.updateSettings({ voice: { manualReadAloud: { enabled: false } } });
    renderWithClient(message("Hello there."), client);
    await waitFor(() => expect(screen.getByRole("button", { name: "Copy" })).toBeTruthy());
    await waitFor(() => expect(screen.queryByRole("button", { name: "Read aloud" })).toBeNull());
  });

  it("shows which message is playing, with pause, stop and replay", () => {
    const pause = vi.spyOn(manualReader, "pause").mockImplementation(() => undefined);
    const stop = vi.spyOn(manualReader, "stop").mockImplementation(() => undefined);
    const start = vi.spyOn(manualReader, "start").mockImplementation(() => undefined);
    renderWithClient(
      <>
        {message("First answer.", false, "a1")}
        {message("Second answer.", false, "a2")}
      </>,
    );
    act(() =>
      manualReader.store.setState({ messageId: "a2", status: "playing", chunk: 2, total: 5 }),
    );
    const controls = screen.getByTestId("read-aloud-controls");
    expect(controls.textContent).toContain("Reading aloud 3/5");
    // Only the playing message shows controls; the other keeps its Read aloud button.
    expect(screen.getAllByTestId("read-aloud-controls")).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "Read aloud" })).toHaveLength(1);
    // The playing message's actions stay visible without hovering.
    expect(controls.parentElement?.className).toContain("opacity-100");
    fireEvent.click(screen.getByRole("button", { name: "Pause" }));
    expect(pause).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Read from the start" }));
    expect(start).toHaveBeenCalledWith("a2", "Second answer.", expect.anything());
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(stop).toHaveBeenCalled();
  });

  it("offers Resume while paused", () => {
    const resume = vi.spyOn(manualReader, "resume").mockImplementation(() => undefined);
    renderWithClient(message("Paused answer."));
    act(() =>
      manualReader.store.setState({ messageId: "a1", status: "paused", chunk: 0, total: 1 }),
    );
    expect(screen.getByRole("status").textContent).toBe("Paused");
    fireEvent.click(screen.getByRole("button", { name: "Resume" }));
    expect(resume).toHaveBeenCalled();
  });
});
