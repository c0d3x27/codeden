import type { Project } from "@codeden/contracts";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useId, useState } from "react";
import { SettingRow } from "@/components/settings/settings-ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useClient } from "@/lib/api";
import { useProjectActions } from "@/lib/project-actions";

/**
 * Project page > Settings: the branch new sessions start from (`Project.defaultBranch`), in
 * every autonomy mode. The stored value is shown and changed with an explicit Save; the server
 * checks the name against the checkout's branches (local, or `origin/<name>` as last fetched)
 * and refuses anything else, so a typo never starts sessions from other code. The list of
 * branches comes from refs the checkout already has: viewing it fetches nothing. A folder that
 * isn't a git repository has no branch to pick, so the row isn't shown.
 */
export function DefaultBranchRow({ project }: { project: Project }) {
  const client = useClient();
  const { setDefaultBranch } = useProjectActions();
  const stored = project.defaultBranch;
  const [draft, setDraft] = useState(stored ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const listId = useId();
  const errorId = useId();
  const branches = useQuery({
    queryKey: ["project-branches", project.id] as const,
    queryFn: () => client.listProjectBranches(project.id),
    staleTime: 30_000,
    enabled: project.isGitRepo,
  });

  // The stored value changed elsewhere (another tab, the orchestrator): show it.
  useEffect(() => {
    setDraft(stored ?? "");
    setError(null);
  }, [stored]);

  if (!project.isGitRepo) return null;

  const name = draft.trim();
  const known = branches.data?.branches.find((b) => b.name === name);
  const unknown = name !== "" && branches.data !== undefined && !known;
  const changed = name !== "" && name !== stored;

  async function save() {
    setSaving(true);
    setError(null);
    const result = await setDefaultBranch(project, name);
    setSaving(false);
    if (!result.ok) setError(result.error);
  }

  return (
    <SettingRow
      label="Default branch"
      help={
        <>
          {stored ? (
            <>
              New sessions start from <code className="font-mono">{stored}</code>.
            </>
          ) : (
            <>Not set: new sessions start from the repository's own default branch.</>
          )}{" "}
          Existing sessions keep the base they started from.
        </>
      }
      stacked
    >
      <form
        className="flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (changed && !saving) void save();
        }}
      >
        <Input
          aria-label="Default branch"
          aria-invalid={error !== null || unknown}
          aria-describedby={error || unknown ? errorId : undefined}
          className="max-w-xs font-mono"
          list={listId}
          value={draft}
          placeholder={branches.data ? "Pick or type a branch" : "Branch name"}
          spellCheck={false}
          autoComplete="off"
          onChange={(e) => {
            setDraft(e.target.value);
            setError(null);
          }}
        />
        <datalist id={listId}>
          {branches.data?.branches.map((b) => (
            <option key={b.name} value={b.name}>
              {b.local ? (b.remote ? "local and origin" : "local") : "origin only"}
            </option>
          ))}
        </datalist>
        <Button type="submit" size="sm" variant="outline" disabled={!changed || saving}>
          {saving ? "Saving…" : "Save"}
        </Button>
      </form>
      {(error || unknown) && (
        <p id={errorId} role="alert" className="text-2xs text-destructive">
          {error ??
            `No branch "${name}" in this checkout (as last fetched). Saving will be refused.`}
        </p>
      )}
      {branches.isError && (
        <p className="text-2xs text-muted-foreground">
          Couldn't list this checkout's branches; you can still type one.
        </p>
      )}
    </SettingRow>
  );
}
