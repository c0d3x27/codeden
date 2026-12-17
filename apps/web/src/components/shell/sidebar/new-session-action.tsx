import { Link } from "@tanstack/react-router";
import { Plus, SquarePen } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useSnapshot } from "@/lib/queries";
import { useUiStore } from "@/stores/ui";
import { ProjectTile } from "./project-group";

/** Choosing a project before starting a new task avoids silently using the first repo. */
export function NewSessionAction({ rail = false }: { rail?: boolean }) {
  const { data } = useSnapshot();
  const add = () => {
    useUiStore.getState().setNavOpen(false);
    useUiStore.getState().setAddProjectOpen(true);
  };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label="New session"
          title="New session"
          className={
            rail
              ? "flex size-9 items-center justify-center rounded-lg hover:bg-accent"
              : "flex min-h-9 w-full items-center gap-2.5 rounded-lg border bg-card px-2.5 text-sm font-medium shadow-xs transition-colors hover:border-primary/40 hover:bg-accent pointer-coarse:min-h-11"
          }
        >
          <SquarePen className="size-4" />
          {!rail && (
            <>
              New session
              <Plus className="ml-auto size-3.5 text-muted-foreground" />
            </>
          )}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-64">
        <DropdownMenuLabel>Choose a project</DropdownMenuLabel>
        {data?.projects.map((p) => (
          <DropdownMenuItem key={p.id} asChild>
            <Link
              to="/projects/$projectId/new"
              params={{ projectId: p.id }}
              onClick={() => useUiStore.getState().setNavOpen(false)}
            >
              <ProjectTile project={p} />
              <span className="truncate">{p.name}</span>
            </Link>
          </DropdownMenuItem>
        ))}
        <DropdownMenuItem onSelect={add}>
          <Plus /> Add project
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
