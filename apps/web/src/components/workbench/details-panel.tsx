import type { ForkOrigin, Session, SessionChecks } from "@codeden/contracts";
import { Link } from "@tanstack/react-router";
import { Brain } from "lucide-react";
import type { ReactNode } from "react";
import { ProviderMark } from "@/components/common/bits";
import { AutonomyBadge } from "@/components/thread/autonomy";
import { Switch } from "@/components/ui/switch";
import { CompactNowButton } from "@/components/usage/context-chip";
import { SessionCostText } from "@/components/usage/session-cost";
import { useCompactSession } from "@/lib/compact-session";
import { CONTEXT_BAR, CONTEXT_TEXT, contextReading } from "@/lib/context-usage";
import { forkOriginLabel, forkOriginText } from "@/lib/fork-origin";
import { ago, compact, duration, statusLabel } from "@/lib/format";
import { useSession } from "@/lib/queries";
import { cn } from "@/lib/utils";
import { useTranscriptsStore } from "@/stores/transcripts";
import { useVoiceStore } from "@/stores/voice";
import { LoadedConfig } from "./loaded-config";

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[110px_1fr] items-baseline gap-3 py-1.5 text-[13px]">
      <span className="text-2xs text-muted-foreground">{label}</span>
      <span className="min-w-0 break-words">{children}</span>
    </div>
  );
}

const startedByLabel = {
  user: "You",
  orchestrator: "Orchestrator",
  pm: "Project manager",
  automation: "Automation",
};

/**
 * The session's project checks, frozen when it was created (§9 Project checks): exactly what
 * CodeDen runs for it, whatever its agent writes in `.codeden/project.json` since.
 */
function ChecksRow({ checks }: { checks: SessionChecks }) {
  return (
    <Row label="Checks">
      <ul className="space-y-0.5" data-testid="session-checks">
        {checks.commands.map((c, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the frozen list never changes
          <li key={i} className="flex items-baseline gap-1.5">
            <code className="min-w-0 truncate font-mono text-[12px]" title={c.command}>
              {c.command}
            </code>
            {c.timeoutSec !== undefined && (
              <span className="shrink-0 text-2xs text-muted-foreground">
                · {duration(c.timeoutSec * 1000)} limit
              </span>
            )}
          </li>
        ))}
      </ul>
      <span className="block text-2xs text-muted-foreground">
        {checks.untilPass
          ? `Keeps going until they pass, up to ${checks.maxRounds} ${checks.maxRounds === 1 ? "round" : "rounds"}`
          : "Keep going until checks pass is off"}
        {" · fixed when the session started"}
      </span>
    </Row>
  );
}

/**
 * The session a fork, a handoff or a review came from, the checkpoint its worktree started at
 * and, for a fork from a turn ("Fork from here"), where its conversation ends (§9).
 */
function ForkedFromRow({ origin }: { origin: ForkOrigin }) {
  const source = useSession(origin.sessionId);
  const text = forkOriginText(origin);
  return (
    <Row label={forkOriginLabel(origin).from}>
      <Link
        to="/sessions/$sessionId"
        params={{ sessionId: origin.sessionId }}
        className="underline-offset-2 hover:underline"
      >
        {source ? (source.title ?? source.purpose) : origin.sessionId}
      </Link>
      <span className="block text-2xs text-muted-foreground">{text.code}</span>
      {text.conversation && (
        <span className="block text-2xs text-muted-foreground">{text.conversation}</span>
      )}
    </Row>
  );
}

/**
 * How full the context window is, as the provider last reported it (stored with the session),
 * and the session's cost from the usage ledger. A figure that wasn't reported shows as "—" (§12.6).
 * The percentage and level come from the same helper as the header's context chip.
 */
function ContextWindow({ session }: { session: Session }) {
  const usage = useTranscriptsStore((s) => s.byId[session.id]?.usage ?? null);
  const action = useCompactSession(session);
  const ctx = contextReading(usage);
  const used = usage?.contextTokens;
  const size = usage?.contextWindow;
  const text = ctx
    ? `${ctx.percent}% · ${ctx.label}`
    : used === undefined && size === undefined
      ? "—"
      : `${used !== undefined ? compact(used) : "—"} / ${size ? compact(size) : "—"} tokens`;
  return (
    <section className="space-y-2">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-2xs font-medium tracking-wider text-muted-foreground uppercase">
          Context window
        </h3>
        <CompactNowButton action={action} className="-my-1" />
      </div>
      {ctx && (
        <div className="h-1.5 overflow-hidden rounded-full bg-muted">
          <div
            className={cn("h-full rounded-full", CONTEXT_BAR[ctx.level])}
            style={{ width: `${ctx.percent}%` }}
          />
        </div>
      )}
      <div className="flex justify-between gap-3 text-2xs text-muted-foreground tabular-nums">
        <span
          className={ctx ? CONTEXT_TEXT[ctx.level] : undefined}
          title={ctx ? undefined : "Not reported by the provider yet"}
        >
          {text}
        </span>
        <SessionCostText sessionId={session.id} />
      </div>
    </section>
  );
}

/** Session metadata, usage and what's loaded into its context (§8.4, §12.4). */
export function DetailsPanel({ session }: { session: Session }) {
  const muted = useVoiceStore((s) => Boolean(s.muted[session.id]));
  const setMuted = useVoiceStore((s) => s.setMuted);

  return (
    <div className="h-full space-y-5 overflow-y-auto p-4 scroll-thin">
      <section className="divide-y divide-border/60">
        <Row label="Status">
          {statusLabel[session.status]}
          {session.progress && (
            <span className="block text-2xs text-muted-foreground">{session.progress.text}</span>
          )}
        </Row>
        <Row label="Purpose">{session.purpose}</Row>
        <Row label="Work key">
          <code className="font-mono text-[12px]">{session.workKey}</code>
        </Row>
        <Row label="Started by">
          {startedByLabel[session.startedBy.kind]} · {ago(session.createdAt)}
        </Row>
        {session.forkedFrom && <ForkedFromRow origin={session.forkedFrom} />}
        <Row label="Provider">
          <span className="inline-flex items-center gap-1.5">
            <ProviderMark provider={session.provider} /> {session.provider} ·{" "}
            {session.model ?? "default"}
            {session.effort ? ` · ${session.effort}` : ""}
          </span>
        </Row>
        <Row label="Autonomy">
          <AutonomyBadge level={session.autonomy} />
        </Row>
        {session.checks && session.checks.commands.length > 0 && (
          <ChecksRow checks={session.checks} />
        )}
        {session.branch && (
          <Row label="Branch">
            <code className="font-mono text-[12px]">{session.branch}</code>{" "}
            <span className="text-2xs text-muted-foreground">from {session.baseBranch}</span>
          </Row>
        )}
        {session.worktreePath ? (
          <Row label="Worktree">
            <code className="font-mono text-[11.5px] text-muted-foreground">
              {session.worktreePath}
            </code>
          </Row>
        ) : (
          // Runs in place: in the project folder, or the folder it was started in.
          <Row label="Folder">
            <code className="font-mono text-[11.5px] text-muted-foreground">{session.cwd}</code>
          </Row>
        )}
        {session.scope.paths && (
          <Row label="Scope">
            <code className="font-mono text-[12px]">{session.scope.paths.join(", ")}</code>
          </Row>
        )}
      </section>

      <ContextWindow session={session} />

      <LoadedConfig session={session} />
      <div className="flex items-center justify-between gap-3 text-[13px]">
        <span>
          Read this session aloud
          <span className="block text-2xs text-muted-foreground">
            When read-aloud is on in Settings › Voice
          </span>
        </span>
        <Switch
          checked={!muted}
          onCheckedChange={(on) => setMuted(session.id, !on)}
          aria-label="Read this session aloud"
        />
      </div>
      <p className="flex items-center gap-1.5 text-3xs text-muted-foreground/70">
        <Brain className="size-3" /> Session {session.id} · resumable
        {session.resumeToken ? "" : " after first turn"}
      </p>
    </div>
  );
}
