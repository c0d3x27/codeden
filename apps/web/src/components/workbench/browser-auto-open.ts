import { useEffect } from "react";
import { onAgentBrowser } from "@/lib/realtime";
import { useLayoutStore } from "@/stores/layout";

/**
 * The first time an agent drives the browser of the session on screen (§12.2), the right panel
 * slides open on the Browser tab, so the user sees there is something to watch. Once per
 * session: closing the panel afterwards keeps it closed.
 */
export function useBrowserAutoOpen(sessionId: string | null, enabled: boolean): void {
  useEffect(() => {
    if (!sessionId || !enabled) return;
    return onAgentBrowser((id, acting) => {
      if (acting && id === sessionId) useLayoutStore.getState().showBrowserOnce(id);
    });
  }, [sessionId, enabled]);
}
