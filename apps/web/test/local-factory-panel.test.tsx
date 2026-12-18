import { FactoryLimits, FactoryStatus, type LocalIssue, type Project } from "@codeden/contracts";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { LocalFactoryPanel } from "@/components/factory/local-factory-panel";
import { createMockClient } from "@/lib/api/mock";
import { renderWithClient } from "./utils";

describe("native local factory panel", () => {
  it("shows a real local issue and files another without a GitHub PR", async () => {
    const at = "2026-11-12T10:00:00.000Z";
    const issue: LocalIssue = {
      ref: { backend: "local", projectId: "p-app", number: 1 },
      author: { kind: "owner" },
      title: "Test local issue",
      body: "Acceptance criteria",
      labels: [],
      state: "open",
      createdAt: at,
      updatedAt: at,
    };
    const limits = FactoryLimits.parse({ dailyBudget: { tokens: 10000 } });
    const project = {
      id: "p-app",
      name: "Local app",
      kind: "local",
      autonomyMode: "assisted",
      factoryLimits: limits,
    } as Project;
    const status = FactoryStatus.parse({
      projectId: project.id,
      mode: "assisted",
      experimental: false,
      loopState: "idle",
      pausedReason: null,
      killSwitch: false,
      globalKillSwitch: false,
      limits,
      tuning: {},
      spendToday: { usd: 0, tokens: 0 },
      mergesToday: 0,
      consecutiveFailures: 0,
      activeSessions: 0,
      backlog: [],
      inProgress: [],
      mergeChecks: [],
      recent: [],
      visionExists: true,
      lastDigest: null,
      lastTickAt: null,
      local: {
        previewAvailable: false,
        pipeline: null,
        issues: [issue],
        changes: [],
        merges: [],
        unfinishedChecks: false,
      },
    });
    const client = createMockClient();
    const create = vi.fn(async () => issue);
    client.factory.createLocalIssue = create;
    renderWithClient(<LocalFactoryPanel project={project} status={status} />, client, {
      withRouter: true,
    });
    expect(await screen.findByText(/#1 Test local issue/)).toBeTruthy();
    expect(screen.getByText(/Factory activation is not available yet/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Check now" })).toBeNull();
    fireEvent.change(screen.getByRole("textbox", { name: "Issue title" }), {
      target: { value: "New feature" },
    });
    fireEvent.change(screen.getByRole("textbox", { name: "Issue description" }), {
      target: { value: "Implement locally" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create issue" }));
    await waitFor(() =>
      expect(create).toHaveBeenCalledWith(project.id, {
        title: "New feature",
        body: "Implement locally",
        labels: [],
      }),
    );
  });
});
