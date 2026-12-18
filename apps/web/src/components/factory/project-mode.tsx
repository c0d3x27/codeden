import type { AutonomyMode, Project } from "@codeden/contracts";
import { Check, Factory, Hand, Moon, Users } from "lucide-react";
import { useState } from "react";
import { cn } from "@/lib/utils";
import { AutonomyDialog, ExperimentalBadge } from "./autonomy-dialog";
import { MODES } from "./meta";

const icons = { manual: Hand, assisted: Users, software_factory: Factory, dark_factory: Moon };

/** Selecting a mode opens its requirements and confirmation. Only a saved change is active. */
export function ProjectMode({ project }: { project: Project }) {
  const [preview, setPreview] = useState<AutonomyMode | null>(null);
  const current = MODES.find((m) => m.id === project.autonomyMode);
  return (
    <section className="@container space-y-2.5" aria-label="Project mode">
      <h2 className="flex items-center gap-2 text-sm font-medium">
        Project mode
        {current?.experimental && <ExperimentalBadge />}
      </h2>
      <div className="grid grid-cols-2 gap-1 rounded-xl border border-border bg-muted/40 p-1 @[38rem]:grid-cols-4">
        {MODES.map((mode) => {
          const active = mode.id === project.autonomyMode;
          const Icon = icons[mode.id];
          return (
            <button
              key={mode.id}
              type="button"
              aria-pressed={active}
              aria-haspopup="dialog"
              title={mode.summary}
              data-testid={active ? "autonomy-mode-button" : undefined}
              onClick={() => setPreview(mode.id)}
              className={cn(
                "flex min-h-10 cursor-pointer items-center justify-center gap-2 rounded-lg px-2 py-1.5 text-[13px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-ring",
                active
                  ? "bg-primary text-primary-foreground shadow-sm"
                  : "text-muted-foreground hover:bg-accent hover:text-foreground",
              )}
            >
              <Icon aria-hidden className="hidden size-4 shrink-0 @[22rem]:block" />
              {mode.label}
              {active && <Check aria-hidden className="size-3.5 shrink-0" />}
            </button>
          );
        })}
      </div>
      <p className="text-xs leading-relaxed text-muted-foreground">{current?.summary}</p>
      {preview && (
        <AutonomyDialog
          project={project}
          open
          initialMode={preview}
          onOpenChange={(open) => {
            if (!open) setPreview(null);
          }}
        />
      )}
    </section>
  );
}
