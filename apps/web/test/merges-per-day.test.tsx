import type { Project } from "@codeden/contracts";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { toast } from "sonner";
import { describe, expect, it, vi } from "vitest";
import { AutonomyDialog } from "@/components/factory/autonomy-dialog";
import { MergesPerDayRow } from "@/components/factory/merges-per-day";
import { createMockClient } from "@/lib/api/mock";
import { projects } from "@/lib/api/mock/fixtures/world";
import { renderWithClient } from "./utils";

const LABEL = "Automatic merges per day";
const storefront = projects.find((p) => p.id === "p-storefront") as Project;

function Row({ onChange }: { onChange: (value: number | null) => void }) {
  const [value, setValue] = useState<number | null>(5);
  return (
    <MergesPerDayRow
      value={value}
      onChange={(next) => {
        onChange(next);
        setValue(next);
      }}
    />
  );
}

describe("automatic merges per day", () => {
  it("takes a higher number or unlimited, and goes back to the last number", () => {
    const onChange = vi.fn();
    renderWithClient(<Row onChange={onChange} />, createMockClient());
    fireEvent.change(screen.getByLabelText("Merges a day"), { target: { value: "25" } });
    expect(onChange).toHaveBeenLastCalledWith(25);
    fireEvent.change(screen.getByLabelText(LABEL), { target: { value: "unlimited" } });
    expect(onChange).toHaveBeenLastCalledWith(null);
    expect(screen.queryByLabelText("Merges a day")).toBeNull();
    fireEvent.change(screen.getByLabelText(LABEL), { target: { value: "limited" } });
    expect(onChange).toHaveBeenLastCalledWith(25);
  });

  it("can be overridden for one project", async () => {
    const success = vi.spyOn(toast, "success").mockImplementation(() => "t");
    const client = createMockClient();
    const setMode = vi.spyOn(client.factory, "setMode");
    const project = {
      ...storefront,
      factoryLimits: { ...storefront.factoryLimits, autoMerge: true },
    };
    renderWithClient(<AutonomyDialog project={project} open onOpenChange={() => {}} />, client, {
      withRouter: true,
    });
    fireEvent.change(await screen.findByLabelText(LABEL), { target: { value: "unlimited" } });
    fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
    await waitFor(() => expect(setMode).toHaveBeenCalled());
    expect(setMode.mock.calls[0]?.[1]).toMatchObject({
      limits: { ...project.factoryLimits, maxMergesPerDay: null },
    });
    success.mockRestore();
  });
});
