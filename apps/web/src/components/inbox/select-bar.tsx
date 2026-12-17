import { type InboxItem, inboxNeedsAnswer } from "@codeden/contracts";
import { CheckCheck, ListChecks, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { useBulkDismiss } from "./bulk-dismiss";

const items = (n: number) => `${n} item${n === 1 ? "" : "s"}`;

/** An open item you can pick: everything but those that need an answer (an agent waits on it). */
export function pickable(item: InboxItem): boolean {
  return item.status === "open" && !inboxNeedsAnswer(item);
}

/**
 * The inbox's selection (#733): pick items one by one, or every one in the view, and dismiss
 * them at once, with Undo for a few seconds. Picked items go even when they wait on you (stuck
 * work, an escalated PR, a passed limit); items that need an answer can't be picked.
 */
export function useInboxSelection(view: InboxItem[]) {
  const [selecting, setSelecting] = useState(false);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const ids = useMemo(() => view.filter(pickable).map((i) => i.id), [view]);
  // What left the view (dismissed, resolved, another tab) leaves the selection too.
  useEffect(() => {
    setPicked((p) => {
      const kept = new Set([...p].filter((id) => ids.includes(id)));
      return kept.size === p.size ? p : kept;
    });
  }, [ids]);
  const toggle = (id: string, on: boolean) =>
    setPicked((p) => {
      const next = new Set(p);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  const stop = () => {
    setSelecting(false);
    setPicked(new Set());
  };
  return { selecting, start: () => setSelecting(true), stop, picked, setPicked, ids, toggle };
}

export type InboxSelection = ReturnType<typeof useInboxSelection>;

/** **Select** in the inbox header, or, while selecting, select all, the count and **Dismiss N**. */
export function SelectBar({ selection, view }: { selection: InboxSelection; view: InboxItem[] }) {
  const bulk = useBulkDismiss(items, true);
  const { selecting, picked, ids } = selection;
  if (!selecting) {
    if (ids.length === 0) return null;
    return (
      <Button
        size="sm"
        variant="ghost"
        className="text-muted-foreground"
        title="Select items to dismiss"
        onClick={selection.start}
      >
        <ListChecks /> Select
      </Button>
    );
  }
  const all = ids.length > 0 && picked.size === ids.length;
  const n = picked.size;
  return (
    <div className="flex items-center gap-1.5" data-testid="inbox-select-bar">
      <label className="flex h-8 cursor-pointer items-center gap-2 rounded-md px-2 text-xs text-muted-foreground hover:text-foreground">
        <input
          type="checkbox"
          className="size-3.5 accent-primary"
          checked={all}
          ref={(el) => {
            if (el) el.indeterminate = n > 0 && !all;
          }}
          onChange={(e) => selection.setPicked(new Set(e.target.checked ? ids : []))}
        />
        {n > 0 ? `${n} selected` : "Select all"}
      </label>
      <Button
        size="sm"
        disabled={n === 0 || bulk.isPending}
        onClick={() =>
          bulk.mutate(
            view.filter((i) => picked.has(i.id)),
            { onSuccess: selection.stop },
          )
        }
      >
        <CheckCheck /> Dismiss {n > 0 ? n : ""}
      </Button>
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label="Stop selecting"
        title="Stop selecting"
        onClick={selection.stop}
      >
        <X />
      </Button>
    </div>
  );
}
