import type { BrowserAgentAction, FactoryScreenshots } from "@codeden/contracts";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useClient } from "@/lib/api";
import { onAgentBrowser, onLiveEvent } from "@/lib/realtime";
import type { SceneAgent } from "../scene/agents";
import { cardNumber } from "../stages";

export type Capture = FactoryScreenshots[number];
type Choice = { sessionId: string } | { shot: Capture } | null;
const openKey = (id: string) => ["factory-browser-open", id] as const;
const captureKey = (id: string) => ["factory-screenshots", id] as const;

/** Only probe factory agents and never retain URLs or browser frames in query data. */
export function usePreview(
  projectId: string,
  agents: readonly SceneAgent[],
  live: ReadonlySet<string>,
) {
  const client = useClient();
  const queries = useQueryClient();
  const [choice, choose] = useState<Choice>(null);
  const [latest, follow] = useState<string>();
  const [visible, setVisible] = useState(!document.hidden);
  const captures = useQuery({
    queryKey: captureKey(projectId),
    queryFn: () => client.factory.screenshots(projectId),
    enabled: visible,
  });
  const sources = new Map<string, string>();
  for (const a of agents) {
    if (!a.sessionId || !live.has(a.sessionId) || a.role === "pm") continue;
    if (!a.card && sources.has(a.sessionId)) continue;
    sources.set(
      a.sessionId,
      a.card ? `${cardNumber(a.card.item)} · ${a.card.item.title}` : (a.activity ?? a.role),
    );
  }
  // Start with an open work item browser until we receive a live action.
  const work = new Set(agents.filter((a) => a.card).map((a) => a.sessionId));
  const ids = [...sources.keys()].sort((a, b) => Number(work.has(b)) - Number(work.has(a)));
  const status = useQueries({
    queries: ids.map((id) => ({
      queryKey: openKey(id),
      queryFn: async () => (await client.browser.tabs(id)).open,
      staleTime: 10000,
      enabled: visible,
      retry: false,
    })),
  });
  const opened = ids.filter((_, index) => status[index]?.data);
  const key = JSON.stringify(ids);
  useEffect(() => {
    const change = () => setVisible(!document.hidden);
    document.addEventListener("visibilitychange", change);
    const watched = new Set<string>(JSON.parse(key));
    const off = onAgentBrowser((id, acting) => {
      if (!watched.has(id)) return;
      if (acting) follow(id);
      if (queries.getQueryData(openKey(id))) return;
      // Navigation may still be opening the browser when the first signal arrives.
      void queries.invalidateQueries({ queryKey: openKey(id) });
    });
    const unlisten = onLiveEvent((env) => {
      if (env.type !== "artifact.created") return;
      const file = env.payload.artifact;
      if (file.projectId === projectId && file.kind === "screenshot")
        void queries.invalidateQueries({ queryKey: captureKey(projectId) });
    });
    return () => {
      off();
      unlisten();
      document.removeEventListener("visibilitychange", change);
    };
  }, [key, projectId, queries]);

  const pinned =
    choice && "sessionId" in choice && opened.includes(choice.sessionId) ? choice.sessionId : null;
  const saved = choice && "shot" in choice ? choice.shot : null;
  const automatic = latest && opened.includes(latest) ? latest : opened[0];
  const sessionId = saved ? null : (pinned ?? automatic ?? null);
  const shots = captures.data ?? [];
  const shot = saved ?? (!sessionId ? shots[0] : undefined);
  return {
    sessionId,
    shot,
    shots,
    visible,
    choose,
    sources,
    opened,
    pinned,
    saved,
    failed: captures.isError,
    busy: captures.isPending || status.some((s) => s.isLoading),
  };
}

/** One read-only viewer of the active tab. No input, viewport claims or browser launches. */
export function usePreviewFeed(
  sessionId: string | null,
  shot: Capture | undefined,
  visible: boolean,
) {
  const client = useClient();
  const queries = useQueryClient();
  const [image, setImage] = useState<{ key: string; data: string }>();
  const key = sessionId ?? shot?.artifactId ?? "";
  const frame = visible && image?.key === key ? image.data : undefined;
  const [action, setAction] = useState<BrowserAgentAction>();
  const [failed, setFailed] = useState(false);
  const source = shot?.artifactId;
  useEffect(() => {
    setImage(undefined);
    setAction(undefined);
    setFailed(false);
    if (!visible) return;
    if (source) {
      setImage({ key, data: client.artifactUrl(source) });
      return;
    }
    if (!sessionId) return;
    const channel = client.browser.openChannel(sessionId, { open: false, maxFps: 12 });
    let tab: string | undefined;
    const off = channel.onMessage((msg) => {
      if (msg.type === "frame") {
        if (tab && msg.tabId && tab !== msg.tabId) return;
        setImage({ key, data: `data:${msg.mediaType};base64,${msg.data}` });
        setFailed(false);
      } else if (msg.type === "agent") {
        setAction(msg.acting ? msg.action : undefined);
      } else if (msg.type === "state" || msg.type === "tabs") {
        const next = msg.tabs.find((t) => t.active)?.tabId;
        if (next !== tab) setImage(undefined);
        tab = next;
        if (!msg.tabs.length) queries.setQueryData(openKey(sessionId), false);
      } else if (msg.type === "error") {
        setFailed(true);
        setImage(undefined);
      }
    });
    const disconnect = channel.onConnection((state) => {
      if (state !== "open") {
        setImage(undefined);
        setAction(undefined);
      }
    });
    return () => {
      off();
      disconnect();
      channel.close();
    };
  }, [client, queries, sessionId, source, visible, key]);
  return { frame, action, failed };
}
