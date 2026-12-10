import { Settings } from "@codeden/contracts";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  KokoroRows,
  kokoroStatusText,
  kokoroVoiceStatus,
} from "@/components/settings/sections-voice-kokoro";
import { createMockClient } from "@/lib/api/mock";
import { renderWithClient } from "./utils";

describe("Settings > Voice > Local (Kokoro)", () => {
  it("shows the model's download size, then downloads it with progress", async () => {
    const client = createMockClient();
    const download = vi.spyOn(client.voice, "downloadLocalTtsModel");
    renderWithClient(<KokoroRows test={{ run: () => {}, pending: false }} />, client);
    const status = await screen.findByTestId("kokoro-model-status");
    expect(status.textContent).toMatch(/Not downloaded · .* download/);
    expect(screen.getByTestId("kokoro-indicators").textContent).toContain("Works offline");
    expect(screen.getByTestId("kokoro-indicators").textContent).toContain("CPU only, no GPU");
    expect(screen.getByRole("button", { name: "Test voice" })).toHaveProperty("disabled", true);
    fireEvent.click(screen.getByRole("button", { name: /Download/ }));
    await waitFor(() => expect(download).toHaveBeenCalledWith("kokoro-v1.0"));
    await waitFor(() =>
      expect(screen.getByTestId("kokoro-model-status").textContent).toMatch(/Downloading/),
    );
  });

  it("describes each state of a model and the on-demand voice", async () => {
    const client = createMockClient();
    const status = await client.voice.localTtsStatus();
    const model = status.models[0];
    if (!model) throw new Error("no model");
    expect(kokoroStatusText(status, { ...model, state: "failed", error: "Checksum" })).toBe(
      "Checksum",
    );
    expect(kokoroStatusText(status, { ...model, state: "installed" })).toMatch(/^Installed · /);
    const s = Settings.parse({ voice: { readAloud: { engine: "local" } } });
    expect(kokoroVoiceStatus(status, s).ok).toBe(false);
    const installed = {
      ...status,
      models: status.models.map((m) => ({ ...m, state: "installed" as const })),
    };
    expect(kokoroVoiceStatus(installed, s)).toEqual({
      ok: true,
      text: "Kokoro Heart, on this computer's CPU.",
    });
  });
});
