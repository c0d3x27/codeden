import { Settings } from "@codeden/contracts";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  MANUAL_RATES,
  ManualReadAloudSection,
  manualVoiceStatus,
} from "@/components/settings/sections-voice-manual";
import { createMockClient } from "@/lib/api/mock";
import type { TtsVoice } from "@/lib/voice/engines";
import { renderWithClient } from "./utils";

const LOCAL: TtsVoice = { id: "d", label: "David", lang: "en-US", local: true, isDefault: true };

describe("Settings > Voice > Read a message aloud", () => {
  it("offers 0.75x to 2x", () => {
    expect(MANUAL_RATES).toEqual([0.75, 1, 1.25, 1.5, 1.75, 2]);
  });

  it("names the on-device voice, or says why reading can't start", () => {
    const s = Settings.parse({});
    expect(manualVoiceStatus(true, [LOCAL], s)).toEqual({
      ok: true,
      text: "David, on this device.",
    });
    expect(manualVoiceStatus(true, [{ ...LOCAL, local: false }], s).ok).toBe(false);
    expect(manualVoiceStatus(false, [LOCAL], s).text).toContain("can't speak");
  });

  it("saves its switches through the settings contract", async () => {
    const client = createMockClient();
    const update = vi.spyOn(client, "updateSettings");
    renderWithClient(<ManualReadAloudSection browserVoices={[LOCAL]} supported />, client);
    expect(screen.getByTestId("manual-voice-status").textContent).toBe("David, on this device.");
    fireEvent.click(screen.getByRole("switch", { name: "Read aloud button" }));
    fireEvent.click(screen.getByRole("switch", { name: "Skip code blocks" }));
    await waitFor(() => expect(update).toHaveBeenCalledTimes(2));
    expect(update).toHaveBeenNthCalledWith(1, { voice: { manualReadAloud: { enabled: false } } });
    expect(update).toHaveBeenNthCalledWith(2, { voice: { manualReadAloud: { skipCode: false } } });
  });
});
