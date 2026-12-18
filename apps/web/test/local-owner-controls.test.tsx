import type {
  LocalChangeRevision,
  LocalIssue,
  LocalIssueComment,
  LocalMergeCompletion,
} from "@codeden/contracts";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { LocalIssueDetails } from "@/components/factory/local-issue-details";
import { LocalMergeControl } from "@/components/factory/local-merge-control";
import { LocalReviewRetry } from "@/components/factory/local-review-retry";
import { createMockClient } from "@/lib/api/mock";
import { renderWithClient } from "./utils";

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
const revision: LocalChangeRevision = {
  ref: issue.ref,
  generation: 1,
  baseSha: "a".repeat(40),
  headSha: "b".repeat(40),
};

describe("native owner controls", () => {
  it("edits issue requirements, closes the issue and adds a real comment", async () => {
    const client = createMockClient();
    const update = vi.fn(async () => issue);
    const entry: LocalIssueComment = {
      id: "comment-1",
      issue: issue.ref,
      author: { kind: "owner" },
      body: "Owner note",
      createdAt: at,
    };
    const list = vi.fn(async () => [entry]);
    const comment = vi.fn(async () => entry);
    client.factory.updateLocalIssue = update;
    client.factory.localIssueComments = list;
    client.factory.commentLocalIssue = comment;
    const { container } = renderWithClient(
      <LocalIssueDetails issue={issue} readOnly={false} canEdit />,
      client,
    );
    const details = container.querySelector("details");
    if (!details) throw new Error("Missing issue details");
    details.open = true;
    fireEvent.click(screen.getByRole("button", { name: "Edit issue" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Edit issue title" }), {
      target: { value: "Updated requirements" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save issue" }));
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith(issue.ref.projectId, 1, {
        title: "Updated requirements",
        body: issue.body,
      }),
    );
    await waitFor(() => {
      const close = screen.getByRole("button", { name: "Close issue" }) as HTMLButtonElement;
      expect(close.disabled).toBe(false);
    });
    fireEvent.click(screen.getByRole("button", { name: "Close issue" }));
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith(issue.ref.projectId, 1, { state: "closed" }),
    );
    expect(list).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Show comments" }));
    expect(await screen.findByText("Owner note")).toBeTruthy();
    fireEvent.change(screen.getByRole("textbox", { name: "Issue comment" }), {
      target: { value: "Another note" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add comment" }));
    await waitFor(() =>
      expect(comment).toHaveBeenCalledWith(issue.ref.projectId, 1, "Another note"),
    );
  });

  it("retries the same reviewer only after owner confirmation", async () => {
    const client = createMockClient();
    const retry = vi.fn(async () => ({ reviewerSessionId: "reviewer" }));
    client.factory.retryLocalReview = retry;
    renderWithClient(
      <LocalReviewRetry revision={revision} reviewerSessionId="reviewer" enabled />,
      client,
    );
    fireEvent.click(screen.getByRole("button", { name: "Retry reviewer" }));
    expect(retry).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(retry).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Retry reviewer" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm reviewer retry" }));
    await waitFor(() =>
      expect(retry).toHaveBeenCalledWith(issue.ref.projectId, {
        revision,
        reviewerSessionId: "reviewer",
        confirmed: true,
      }),
    );
  });

  it("requires a separate owner confirmation before submitting the exact revision", async () => {
    const client = createMockClient();
    const merge = vi.fn(
      async (): Promise<LocalMergeCompletion> => ({
        attempt: {
          id: "merge-1",
          revision,
          baseBranch: "main",
          mode: "manual",
          state: "merged",
          startedAt: at,
          finishedAt: at,
          detail: null,
        },
        issueClosed: true,
      }),
    );
    client.factory.mergeLocalChange = merge;
    renderWithClient(<LocalMergeControl revision={revision} enabled />, client);
    fireEvent.click(screen.getByRole("button", { name: "Merge local change" }));
    expect(merge).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(merge).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Merge local change" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm merge" }));
    await waitFor(() => expect(merge).toHaveBeenCalledWith(issue.ref.projectId, revision));
    expect(merge).toHaveBeenCalledTimes(1);
  });
});
