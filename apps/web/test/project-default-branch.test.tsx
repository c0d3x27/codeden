import type { Project } from "@codeden/contracts";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ProjectSettings } from "@/components/project/project-settings";
import { createMockClient } from "@/lib/api/mock";
import { useSnapshotData } from "@/lib/queries";
import { renderWithClient } from "./utils";

const toast = vi.hoisted(() =>
  Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), warning: vi.fn() }),
);
vi.mock("sonner", () => ({ toast }));

/** The settings as the app renders them: from the snapshot, which a saved change updates. */
function FromSnapshot({ id }: { id: string }) {
  const project = useSnapshotData((s) => s.projects.find((p) => p.id === id), undefined);
  return project ? <ProjectSettings project={project} /> : null;
}

/** An Assisted project of the mock (not a factory mode). */
async function assistedProject(client = createMockClient()) {
  const snapshot = await client.getSnapshot();
  const project = snapshot.projects.find((p) => p.autonomyMode === "assisted" && p.isGitRepo);
  if (!project) throw new Error("no assisted git project in the mock");
  return { client, project };
}

const input = () => screen.findByRole("combobox", { name: "Default branch" });
const save = () => screen.getByRole("button", { name: "Save" });

describe("Project > Settings > Default branch", () => {
  it("shows the stored default branch in an Assisted project", async () => {
    const { client, project } = await assistedProject();
    renderWithClient(<FromSnapshot id={project.id} />, client, { withRouter: true });
    expect(((await input()) as HTMLInputElement).value).toBe(project.defaultBranch);
    expect(screen.getByText(/New sessions start from/).textContent).toContain(
      project.defaultBranch ?? "",
    );
    expect(screen.getByText(/Existing sessions keep the base/)).toBeTruthy();
    // Nothing to save until it changes.
    expect((save() as HTMLButtonElement).disabled).toBe(true);
  });

  it("saves only defaultBranch and shows the new value", async () => {
    const { client, project } = await assistedProject();
    const update = vi.spyOn(client, "updateProject");
    renderWithClient(<FromSnapshot id={project.id} />, client, { withRouter: true });
    // The branch list loads from the checkout's refs (a remote-only branch included).
    await waitFor(() =>
      expect(document.querySelector('datalist option[value="feature/next"]')).not.toBeNull(),
    );
    fireEvent.change(await input(), { target: { value: "feature/next" } });
    fireEvent.click(save());
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith(project.id, { defaultBranch: "feature/next" }),
    );
    await waitFor(() =>
      expect(screen.getByText(/New sessions start from/).textContent).toContain("feature/next"),
    );
    expect(toast.success).toHaveBeenCalledWith("Default branch: feature/next", expect.anything());
  });

  it("keeps the stored branch and says why when the server refuses", async () => {
    const { client, project } = await assistedProject();
    renderWithClient(<FromSnapshot id={project.id} />, client, { withRouter: true });
    await waitFor(() => expect(document.querySelector("datalist option")).not.toBeNull());
    fireEvent.change(await input(), { target: { value: "wip/deleted" } });
    // Flagged before saving: not a branch of this checkout.
    expect((await screen.findByRole("alert")).textContent).toMatch(/No branch "wip\/deleted"/);
    fireEvent.click(save());
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect((await screen.findByRole("alert")).textContent).toMatch(/Pick an existing branch/);
    const stored = (await client.getSnapshot()).projects.find((p) => p.id === project.id);
    expect(stored?.defaultBranch).toBe(project.defaultBranch);
    expect(screen.getByText(/New sessions start from/).textContent).toContain(
      project.defaultBranch ?? "",
    );
  });

  it("offers no branch for a folder that isn't a git repository", async () => {
    const { client, project } = await assistedProject();
    const plain: Project = { ...project, isGitRepo: false };
    const list = vi.spyOn(client, "listProjectBranches");
    renderWithClient(<ProjectSettings project={plain} />, client, { withRouter: true });
    await screen.findByText("Permissions");
    expect(screen.queryByRole("combobox", { name: "Default branch" })).toBeNull();
    expect(list).not.toHaveBeenCalled();
  });
});
