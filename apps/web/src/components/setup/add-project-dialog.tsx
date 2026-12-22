import type { CreateProjectRequest, Snapshot } from "@codeden/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { FolderGit2, FolderOpen, GitBranch } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useClient } from "@/lib/api";
import { useDescribeApplication } from "@/lib/onboarding";
import { platform } from "@/lib/platform";
import { snapshotKey } from "@/lib/queries";
import { withCreatedProject } from "@/lib/snapshot-reducer";
import { cn } from "@/lib/utils";
import { useUiStore } from "@/stores/ui";
import { FolderBrowser } from "./folder-browser";
import { NativeFolderField } from "./native-folder-field";

/** Pick a local folder (server-side picker) or clone a GitHub repo. Shared by setup and the sidebar. */
export function ProjectSourcePicker({
  onCreated,
  submitLabel = "Add project",
}: {
  /** `described`: the project manager got the user's description and is preparing the project. */
  onCreated: (projectId: string, described: boolean) => void;
  submitLabel?: string;
}) {
  const client = useClient();
  const queryClient = useQueryClient();
  const [source, setSource] = useState<"folder" | "clone" | "init">("folder");
  const [folder, setFolder] = useState<string | null>(null);
  const [url, setUrl] = useState("");
  const [description, setDescription] = useState("");
  const descriptionId = useId();
  const sendDescription = useDescribeApplication();
  const create = useMutation({
    mutationFn: (input: CreateProjectRequest) => client.createProject(input),
    onSuccess: async ({ project, detected }) => {
      // Known before its live event arrives, so the page `onCreated` opens never says "not found".
      queryClient.setQueryData<Snapshot>(snapshotKey, (s) =>
        s ? withCreatedProject(s, project) : s,
      );
      const facts = [
        detected.github ? `GitHub ${detected.github.owner}/${detected.github.repo}` : null,
        detected.packageManager ? `Detected ${detected.packageManager}` : null,
        detected.suggestedSetupCommands.length
          ? `suggested setup: ${detected.suggestedSetupCommands.join(" && ")}`
          : null,
      ].filter(Boolean);
      toast.success(`Added ${project.name}`, {
        description: facts.length ? facts.join(" · ") : undefined,
      });
      const text = source === "clone" ? "" : description.trim();
      const local = project.kind === "local" && project.isGitRepo;
      if (text && !local) {
        toast.info("The description wasn't sent", {
          description:
            "The project manager prepares local Git repositories without a GitHub remote.",
        });
      }
      onCreated(project.id, Boolean(text) && local && (await sendDescription(project.id, text)));
    },
    onError: (e) => toast.error("Couldn't add the project", { description: e.message }),
  });
  const valid =
    source === "clone"
      ? /^((https:\/\/|git@)github\.com[:/].+\/.+|[\w.-]+\/[\w.-]+)$/.test(url.trim())
      : Boolean(folder);

  return (
    // In a height-capped dialog the sources scroll and the submit row stays in view.
    <div className="flex min-h-0 flex-col gap-4">
      <div className="-mx-1 min-h-0 space-y-4 overflow-y-auto px-1 py-px scroll-thin">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          {(
            [
              [
                "folder",
                FolderOpen,
                "Local folder",
                "Choose or create a folder; GitHub features turn on when it has a GitHub remote.",
              ],
              [
                "clone",
                GitBranch,
                "Clone from GitHub",
                "Paste a repository URL and CodeDen clones it.",
              ],
              [
                "init",
                FolderGit2,
                "Local Git repository",
                "Initialize an empty folder with Git and no remote.",
              ],
            ] as const
          ).map(([id, Icon, title, desc]) => (
            <button
              key={id}
              type="button"
              onClick={() => setSource(id)}
              className={cn(
                // Phones: a compact one-line choice; the dialog's blurb already explains both.
                "flex items-center gap-2 rounded-xl border p-3 text-left transition-colors sm:block",
                source === id
                  ? "border-primary/50 bg-primary/[0.06]"
                  : "border-border hover:bg-accent/40",
              )}
            >
              <Icon
                className={cn(
                  "size-4 shrink-0 sm:mb-2",
                  source === id ? "text-primary" : "text-muted-foreground",
                )}
              />
              <div className="text-[13px] font-medium">{title}</div>
              <div className="mt-0.5 hidden text-2xs leading-snug text-muted-foreground sm:block">
                {desc}
              </div>
            </button>
          ))}
        </div>
        {source !== "clone" ? (
          <div className="space-y-2">
            {source === "init" && (
              <p className="text-xs text-muted-foreground">
                Choose or create an empty folder. CodeDen initializes main with an empty first
                commit and no remote.
              </p>
            )}
            {platform.capabilities.folderPicker ? (
              <NativeFolderField value={folder} onChange={setFolder} />
            ) : (
              <FolderBrowser value={folder} onChange={setFolder} />
            )}
            <div className="space-y-1.5 pt-2">
              <Label htmlFor={descriptionId}>
                Describe the application{" "}
                <span className="font-normal text-muted-foreground">(optional)</span>
              </Label>
              <Textarea
                id={descriptionId}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="What should it do, and for whom?"
                className="min-h-20 text-[13px]"
              />
              <p className="text-2xs text-muted-foreground">
                In a local Git repository, the project manager writes the vision and checks from
                this with your factory defaults. Nothing runs on its own until you activate it.
              </p>
            </div>
          </div>
        ) : (
          <Input
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://github.com/owner/repo"
            className="font-mono text-[13px]"
            autoFocus
          />
        )}
      </div>
      <div className="flex shrink-0 justify-end">
        <Button
          disabled={!valid || create.isPending}
          onClick={() =>
            create.mutate(
              source === "clone"
                ? { source: { type: "clone", url: url.trim() } }
                : source === "init"
                  ? { source: { type: "init", path: folder ?? "" } }
                  : { source: { type: "local", path: folder ?? "" } },
            )
          }
        >
          {create.isPending
            ? source === "clone"
              ? "Cloning…"
              : source === "init"
                ? "Initializing…"
                : "Adding…"
            : submitLabel}
        </Button>
      </div>
    </div>
  );
}

export function AddProjectDialog() {
  const open = useUiStore((s) => s.addProjectOpen);
  const setOpen = useUiStore((s) => s.setAddProjectOpen);
  const navigate = useNavigate();
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {/* dvh, not vh: on phones the browser's toolbar must not hide the Add button. */}
      <DialogContent className="flex max-h-[calc(100dvh-2rem)] flex-col sm:max-w-xl">
        <DialogHeader className="shrink-0 pr-8">
          <DialogTitle>Add a project</DialogTitle>
          <DialogDescription>
            GitHub repos get issues, PRs and evidence. Local folders work too.
          </DialogDescription>
        </DialogHeader>
        <ProjectSourcePicker
          onCreated={(projectId, described) => {
            setOpen(false);
            // The next step is the project manager's setup when it has a description, else a session.
            void navigate({
              to: described ? "/projects/$projectId/pm" : "/projects/$projectId/new",
              params: { projectId },
            });
          }}
        />
        <DialogFooter className="hidden" />
      </DialogContent>
    </Dialog>
  );
}
