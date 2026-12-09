import { AlertTriangle } from "lucide-react";

/**
 * What is wrong with the project's `.codeden/project.json` (`parseProjectConfig`), above the New
 * session composer beside its checks: a mistyped key or a wrong type would otherwise switch the
 * setup or the checks off without a word.
 */
export function ProjectConfigProblems({ problems }: { problems: string[] }) {
  if (problems.length === 0) return null;
  return (
    <p
      role="status"
      className="flex items-start gap-1.5 text-2xs text-status-waiting"
      data-testid="project-config-problems"
    >
      <AlertTriangle className="mt-px size-3 shrink-0" aria-hidden />
      <span className="min-w-0 break-words">
        <code className="font-mono">.codeden/project.json</code>: {problems.join("; ")}
      </span>
    </p>
  );
}
