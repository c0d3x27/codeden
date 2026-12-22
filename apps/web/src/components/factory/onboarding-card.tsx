import {
  isFactoryMode,
  type Project,
  type ProjectOnboarding,
  parseVision,
} from "@codeden/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Check, CircleDashed, Loader2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useClient } from "@/lib/api";
import { factoryKeys, modeErrorText, useOnboarding } from "@/lib/factory";
import { useDescribeApplication } from "@/lib/onboarding";
import { AutonomyDialog } from "./autonomy-dialog";
import { MODE_LABEL } from "./meta";

/**
 * A new local project's way to the factory: describe the application, let the project manager
 * prepare it, review the result here and activate once. Hidden for projects that never began it
 * and once a factory mode is on.
 */
export function OnboardingCard({ project }: { project: Project }) {
  const { data } = useOnboarding(project);
  if (isFactoryMode(project.autonomyMode) || !data?.started || !isFactoryMode(data.targetMode)) {
    return null;
  }
  const described = data.vision.state === "committed" || data.vision.state === "uncommitted";
  return (
    <section
      className="rounded-xl border border-primary/30 bg-card p-4"
      aria-label="Factory setup"
      data-testid="onboarding-card"
    >
      <h2 className="text-sm font-medium">
        {data.ready
          ? `Ready for ${MODE_LABEL[data.targetMode]}`
          : `Prepare for ${MODE_LABEL[data.targetMode]}`}
      </h2>
      {described ? <Review project={project} data={data} /> : <Describe projectId={project.id} />}
    </section>
  );
}

/** Text without Markdown code marks, for places that show it as plain text. */
const plain = (text: string) => text.replaceAll("`", "");

function Describe({ projectId }: { projectId: string }) {
  const sendDescription = useDescribeApplication();
  const navigate = useNavigate();
  const [text, setText] = useState("");
  const send = useMutation({
    mutationFn: () => sendDescription(projectId, text.trim()),
    onSuccess: (sent) => {
      if (!sent) return;
      setText("");
      void navigate({ to: "/projects/$projectId/pm", params: { projectId } });
    },
  });
  return (
    <div className="mt-2 space-y-2">
      <p className="text-xs text-muted-foreground">
        Describe the application. The project manager writes the vision and checks with your factory
        defaults, then asks you to activate.
      </p>
      <Textarea
        aria-label="Describe the application"
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="What should it do, and for whom?"
        className="min-h-20 text-[13px]"
      />
      <div className="flex justify-end">
        <Button size="sm" disabled={!text.trim() || send.isPending} onClick={() => send.mutate()}>
          {send.isPending ? "Sending…" : "Prepare project"}
        </Button>
      </div>
    </div>
  );
}

function Review({ project, data }: { project: Project; data: ProjectOnboarding }) {
  const client = useClient();
  const queryClient = useQueryClient();
  const [adjust, setAdjust] = useState(false);
  const activate = useMutation({
    mutationFn: () =>
      client.factory.activateOnboarding(project.id, {
        fingerprint: data.fingerprint,
        confirmed: true,
      }),
    onSuccess: (res) => toast.success(`${project.name} switched to ${MODE_LABEL[res.mode]}`),
    onError: (e) => toast.error("Couldn't activate", { description: modeErrorText(e) }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: factoryKeys.all }),
  });
  const { limits, agents } = data.settings;
  const dark = data.targetMode === "dark_factory";
  const roles = [
    ["Builder", agents.builder],
    ["Reviewer", agents.reviewer],
    ...(dark ? ([["Scout", agents.scout]] as const) : []),
  ] as const;
  const models = new Set(roles.map(([, a]) => `${a.provider} · ${a.model ?? "default model"}`));
  const missing = data.requirements.filter((r) => !r.ok);
  const goals = parseVision(data.vision.contents ?? "").goals;
  return (
    <div className="mt-3 space-y-3 text-xs">
      {data.proposal && <p className="leading-relaxed">{plain(data.proposal.summary)}</p>}
      <dl className="grid gap-x-4 gap-y-2 sm:grid-cols-[7rem_1fr]">
        <dt className="text-muted-foreground">Vision</dt>
        <dd>
          <ul className="list-disc space-y-0.5 pl-4">
            {goals.map((goal) => (
              <li key={goal}>{plain(goal)}</li>
            ))}
          </ul>
          <Link
            to="/projects/$projectId/vision"
            params={{ projectId: project.id }}
            className="mt-1 inline-block text-primary hover:underline"
          >
            Read the whole vision
          </Link>
        </dd>
        <dt className="text-muted-foreground">Checks</dt>
        <dd>
          <Commands commands={data.config.checks.map((c) => c.command)} none="None yet" />
          <p className="mt-1 text-2xs text-muted-foreground">
            Every change must pass these before it merges. They haven't run yet.
          </p>
        </dd>
        {data.config.setup.length > 0 && (
          <>
            <dt className="text-muted-foreground">Setup</dt>
            <dd>
              <Commands commands={data.config.setup} none="" />
            </dd>
          </>
        )}
        <dt className="text-muted-foreground">Agents</dt>
        <dd>
          {models.size === 1
            ? `${roles.map(([name]) => name).join(", ")}: ${[...models][0]}`
            : roles.map(([name, a]) => (
                <div key={name}>
                  {name}: {a.provider} · {a.model ?? "default model"}
                </div>
              ))}
        </dd>
        <dt className="text-muted-foreground">Limits</dt>
        <dd>
          {[
            limits.dailyBudget.usd !== undefined && `$${limits.dailyBudget.usd} a day`,
            limits.dailyBudget.tokens !== undefined &&
              `${limits.dailyBudget.tokens.toLocaleString()} tokens a day`,
            `${limits.maxConcurrentSessions} agent${limits.maxConcurrentSessions === 1 ? "" : "s"} at once`,
            limits.autoMerge
              ? `merges automatically, ${limits.maxMergesPerDay === null ? "no daily merge limit" : `up to ${limits.maxMergesPerDay} a day`}`
              : "you merge",
          ]
            .filter(Boolean)
            .join(", ")}
        </dd>
      </dl>
      {missing.length > 0 && (
        <ul className="space-y-1.5 border-t border-border pt-3" data-testid="onboarding-missing">
          {missing.map((r) => (
            <li key={r.id} className="flex items-start gap-2">
              <CircleDashed className="mt-px size-3.5 shrink-0 text-status-waiting" />
              <span>
                <span className="font-medium">{r.label}</span>
                {r.detail && <span className="text-muted-foreground">: {r.detail}</span>}
              </span>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button size="sm" variant="ghost" onClick={() => setAdjust(true)}>
          Change settings
        </Button>
        <Button
          size="sm"
          disabled={!data.ready || activate.isPending}
          onClick={() => activate.mutate()}
          data-testid="onboarding-activate"
        >
          {activate.isPending ? <Loader2 className="animate-spin" /> : <Check />}
          Activate {MODE_LABEL[data.targetMode]}
        </Button>
      </div>
      {adjust && (
        <AutonomyDialog
          project={project}
          open
          initialMode={data.targetMode}
          onOpenChange={setAdjust}
        />
      )}
    </div>
  );
}

function Commands({ commands, none }: { commands: string[]; none: string }) {
  if (!commands.length) return <span className="text-muted-foreground">{none}</span>;
  return (
    <ul className="space-y-0.5">
      {commands.map((command) => (
        <li key={command}>
          <code className="rounded bg-muted px-1 font-mono break-all">{command}</code>
        </li>
      ))}
    </ul>
  );
}
