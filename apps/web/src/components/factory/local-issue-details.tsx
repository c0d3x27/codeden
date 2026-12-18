import type { LocalIssue, LocalIssuePatch } from "@codeden/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useClient } from "@/lib/api";
import { factoryKeys } from "@/lib/factory";

/** Issue mutations and comment history use the native authenticated owner API. */
export function LocalIssueDetails({
  issue,
  readOnly,
  canEdit,
  canReopen = true,
  canReplace = false,
  initiallyOpen = false,
}: {
  issue: LocalIssue;
  readOnly: boolean;
  canEdit: boolean;
  canReopen?: boolean;
  canReplace?: boolean;
  initiallyOpen?: boolean;
}) {
  const { projectId, number } = issue.ref;
  const client = useClient();
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(issue.title);
  const [body, setBody] = useState(issue.body);
  const [showComments, setShowComments] = useState(false);
  const [comment, setComment] = useState("");
  const [replacing, setReplacing] = useState(false);
  const [reason, setReason] = useState("");
  const fail = (error: Error) => toast.error(error.message);
  const update = useMutation({
    mutationFn: (patch: LocalIssuePatch) =>
      client.factory.updateLocalIssue(projectId, number, patch),
    onSuccess: () => {
      setEditing(false);
      void queryClient.invalidateQueries({ queryKey: factoryKeys.status(projectId) });
    },
    onError: fail,
  });
  const replacement = useMutation({
    mutationFn: () =>
      client.factory.replaceLocalIssue(projectId, number, {
        expectedUpdatedAt: issue.updatedAt,
        reason: reason.trim(),
        confirmed: true,
      }),
    onSuccess: () => {
      setReplacing(false);
      void queryClient.invalidateQueries({ queryKey: factoryKeys.status(projectId) });
    },
    onError: fail,
  });
  const commentsKey = factoryKeys.localComments(projectId, number);
  const comments = useQuery({
    queryKey: commentsKey,
    queryFn: () => client.factory.localIssueComments(projectId, number),
    enabled: showComments,
  });
  const addComment = useMutation({
    mutationFn: () => client.factory.commentLocalIssue(projectId, number, comment.trim()),
    onSuccess: () => {
      setComment("");
      void queryClient.invalidateQueries({ queryKey: commentsKey });
    },
    onError: fail,
  });
  const locked = readOnly || !canEdit || update.isPending || replacement.isPending;
  return (
    <details
      open={initiallyOpen || undefined}
      className="rounded-lg border border-border p-3 text-sm"
    >
      <summary className="cursor-pointer">
        #{number} {issue.title} · {issue.state}
      </summary>
      <p className="mt-2 whitespace-pre-wrap break-words">{issue.body || "No description"}</p>
      {!readOnly && (
        <div className="mt-2 flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={locked}
            onClick={() => {
              if (!editing) {
                setTitle(issue.title);
                setBody(issue.body);
              }
              setEditing(!editing);
            }}
          >
            {editing ? "Cancel edit" : "Edit issue"}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={locked || editing || (issue.state === "closed" && !canReopen)}
            onClick={() => update.mutate({ state: issue.state === "open" ? "closed" : "open" })}
          >
            {issue.state === "open" ? "Close issue" : "Reopen issue"}
          </Button>
        </div>
      )}
      {!readOnly && (
        <p className="mt-2 text-xs text-muted-foreground">
          Editing requirements may invalidate existing review evidence. Closing an issue does not
          cancel an agent that is already working.
        </p>
      )}
      {issue.replaces && (
        <p className="mt-2 text-xs text-muted-foreground">Replaces issue #{issue.replaces}</p>
      )}
      {issue.supersededBy && (
        <p className="mt-2 text-xs text-muted-foreground">
          Replaced by issue #{issue.supersededBy}. Original evidence retained.
        </p>
      )}
      {!canReopen && !issue.supersededBy && issue.state === "closed" && (
        <p className="mt-2 text-xs text-muted-foreground">
          This issue was merged. Create a new issue for additional work.
        </p>
      )}
      {!readOnly && canReplace && canReopen && issue.state === "open" && (
        <div className="mt-2 space-y-2">
          <Button
            size="sm"
            variant="outline"
            disabled={locked || editing}
            onClick={() => setReplacing(!replacing)}
          >
            {replacing ? "Cancel replacement" : "Replace stalled issue"}
          </Button>
          {replacing && (
            <form
              className="space-y-2"
              onSubmit={(event) => {
                event.preventDefault();
                if (!locked && reason.trim()) replacement.mutate();
              }}
            >
              <p className="text-xs text-muted-foreground">
                Confirm old agents and external processes are stopped. Close this issue and copy its
                requirements to a new issue. Old worktrees, reviews and checks remain intact.
              </p>
              <Input
                aria-label="Replacement reason"
                maxLength={1000}
                value={reason}
                onChange={(event) => setReason(event.target.value)}
              />
              <Button type="submit" size="sm" disabled={locked || !reason.trim()}>
                Confirm replacement
              </Button>
            </form>
          )}
        </div>
      )}
      {editing && (
        <form
          className="mt-2 space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (!locked && title.trim()) update.mutate({ title: title.trim(), body });
          }}
        >
          <Input
            aria-label="Edit issue title"
            value={title}
            maxLength={200}
            onChange={(event) => setTitle(event.target.value)}
          />
          <Textarea
            aria-label="Edit issue description"
            value={body}
            maxLength={65536}
            onChange={(event) => setBody(event.target.value)}
          />
          <Button type="submit" size="sm" disabled={locked || !title.trim()}>
            Save issue
          </Button>
        </form>
      )}
      <Button
        className="mt-2"
        size="sm"
        variant="outline"
        onClick={() => setShowComments(!showComments)}
      >
        {showComments ? "Hide comments" : "Show comments"}
      </Button>
      {showComments && (
        <div className="mt-2 space-y-2">
          {comments.isPending && <p>Loading comments…</p>}
          {comments.isError && <p role="alert">{comments.error.message}</p>}
          {comments.data?.length === 0 && <p>No comments yet.</p>}
          {comments.data?.map((entry) => (
            <div key={entry.id} className="whitespace-pre-wrap break-words">
              <strong>{entry.author.kind === "owner" ? "Owner" : entry.author.sessionId}</strong>
              <p>{entry.body}</p>
            </div>
          ))}
          {!readOnly && (
            <form
              className="space-y-2"
              onSubmit={(event) => {
                event.preventDefault();
                if (comment.trim() && !addComment.isPending) addComment.mutate();
              }}
            >
              <Textarea
                aria-label="Issue comment"
                value={comment}
                maxLength={65536}
                onChange={(event) => setComment(event.target.value)}
              />
              <Button type="submit" size="sm" disabled={!comment.trim() || addComment.isPending}>
                Add comment
              </Button>
            </form>
          )}
        </div>
      )}
    </details>
  );
}
