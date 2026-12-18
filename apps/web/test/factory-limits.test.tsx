import type { Project } from "@codeden/contracts";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { describe, expect, it, vi } from "vitest";
import { AutonomyDialog } from "@/components/factory/autonomy-dialog";
import { createMockClient } from "@/lib/api/mock";
import { projects } from "@/lib/api/mock/fixtures/world";
import { renderWithClient } from "./utils";

const storefront = projects.find((p) => p.id === "p-storefront") as Project;

async function showAdvancedSettings() {
  fireEvent.click(await screen.findByTestId("factory-advanced-toggle"));
}

describe("factory settings in the autonomy dialog", () => {
  it("shows the size limits, saves an empty box as no limit and keeps valid trusted authors", async () => {
    const success = vi.spyOn(toast, "success").mockImplementation(() => "t");
    const client = createMockClient();
    const setMode = vi.spyOn(client.factory, "setMode");
    renderWithClient(<AutonomyDialog project={storefront} open onOpenChange={() => {}} />, client, {
      withRouter: true,
    });

    await showAdvancedSettings();
    const lines = (await screen.findByLabelText("Largest change (lines)")) as HTMLInputElement;
    await waitFor(() => expect(lines.value).toBe("5000"));
    const files = screen.getByLabelText("Most files changed") as HTMLInputElement;
    expect(files.value).toBe("");
    expect(files.placeholder).toBe("No limit");
    fireEvent.change(lines, { target: { value: "" } });
    fireEvent.change(files, { target: { value: "120" } });
    const authors = screen.getByLabelText("Trusted authors") as HTMLTextAreaElement;
    fireEvent.change(authors, { target: { value: "@octocat\n-not-a-login!\nmy-teammate" } });
    fireEvent.click(screen.getByRole("button", { name: "Save settings" }));

    await waitFor(() => expect(setMode).toHaveBeenCalled());
    expect(setMode.mock.calls[0]?.[1]).toMatchObject({
      mode: "dark_factory",
      limits: { autoMerge: false, trustedAuthors: ["octocat", "my-teammate"] },
      tuning: { maxChangedLines: null, maxChangedFiles: 120, requireCi: true },
    });
    success.mockRestore();
  });

  it("edits the scout's backlog threshold and the other knobs without resetting the rest", async () => {
    const success = vi.spyOn(toast, "success").mockImplementation(() => "t");
    const client = createMockClient();
    const setMode = vi.spyOn(client.factory, "setMode");
    renderWithClient(<AutonomyDialog project={storefront} open onOpenChange={() => {}} />, client, {
      withRouter: true,
    });

    await showAdvancedSettings();
    const backlog = (await screen.findByLabelText(
      "Look for work when fewer than",
    )) as HTMLInputElement;
    await waitFor(() => expect(backlog.value).toBe("2"));
    expect(screen.getByText("issues wait for an agent.")).toBeTruthy();
    fireEvent.change(backlog, { target: { value: "0" } });
    expect(screen.getByText("0: only Run scout now starts a round.")).toBeTruthy();
    // A negative number isn't a threshold: on blur the box is clamped to 0, with a note.
    fireEvent.change(backlog, { target: { value: "-3" } });
    fireEvent.blur(backlog);
    expect(backlog.value).toBe("0");
    expect(screen.getByText("The least is 0.")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Fix rounds"), { target: { value: "4" } });
    fireEvent.change(screen.getByLabelText("If the reviewer can't run"), {
      target: { value: "wait" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save settings" }));

    await waitFor(() => expect(setMode).toHaveBeenCalled());
    const tuning = setMode.mock.calls[0]?.[1].tuning;
    expect(tuning).toMatchObject({
      minBacklog: 0,
      maxFixAttempts: 4,
      watchTimeoutMin: 120,
      // Unchanged knobs keep their saved values.
      discoveryIntervalMin: 360,
      maxIssuesPerRound: 3,
      maxChangedLines: 5000,
      requireCi: true,
      reviewerFallback: "wait",
      reviewerProvider: "auto",
      reviewerModel: null,
    });
    // Knobs the editor doesn't show aren't sent, so the server keeps what it has.
    expect(tuning).not.toHaveProperty("areas");
    expect(tuning).not.toHaveProperty("idleGraceMin");
    success.mockRestore();
  });

  it("turns reviews off with the switch or 0 review rounds, keeping the fix rounds", async () => {
    const success = vi.spyOn(toast, "success").mockImplementation(() => "t");
    const client = createMockClient();
    const setMode = vi.spyOn(client.factory, "setMode");
    renderWithClient(<AutonomyDialog project={storefront} open onOpenChange={() => {}} />, client, {
      withRouter: true,
    });

    await showAdvancedSettings();
    const rounds = (await screen.findByLabelText("Review rounds")) as HTMLInputElement;
    await waitFor(() => expect(rounds.value).toBe("3"));
    const toggle = screen.getByRole("switch", { name: "Review pull requests" });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    // 0 rounds switches reviews off, and the rounds can't be edited until they're back on.
    fireEvent.change(rounds, { target: { value: "0" } });
    fireEvent.blur(rounds);
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(rounds.disabled).toBe(true);
    expect(screen.getByText("Reviews are off.")).toBeTruthy();
    // Back on: the default rounds come back.
    fireEvent.click(toggle);
    expect(rounds.value).toBe("3");
    expect(rounds.disabled).toBe(false);
    // Off with the switch keeps the rounds, greyed out.
    fireEvent.change(rounds, { target: { value: "2" } });
    fireEvent.blur(rounds);
    fireEvent.click(toggle);
    expect(rounds.disabled).toBe(true);
    expect(rounds.value).toBe("2");
    fireEvent.change(screen.getByLabelText("Fix rounds"), { target: { value: "3" } });
    fireEvent.click(screen.getByRole("button", { name: "Save settings" }));

    await waitFor(() => expect(setMode).toHaveBeenCalled());
    expect(setMode.mock.calls[0]?.[1].tuning).toMatchObject({
      reviews: false,
      maxReviewRounds: 2,
      maxFixAttempts: 3,
    });
    success.mockRestore();
  });
});
