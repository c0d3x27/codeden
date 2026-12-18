import type { BoxAccountRequest, BoxAccountResult } from "@codeden/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { useClient } from "@/lib/api";
import { copyWithFeedback } from "@/lib/copy";
import { platform } from "@/lib/platform";

// Never send a device challenge through the event stream, URL, logs or query cache.
export function BoxLoginControls({
  recordId,
  sessionId,
  status,
  refresh,
  stopped = false,
}: {
  recordId: string;
  sessionId: string;
  status?: string;
  refresh?: () => void;
  stopped?: boolean;
}) {
  const client = useClient();
  const [response, setResponse] = useState<BoxAccountResult>();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const act = useCallback(
    async (action: BoxAccountRequest["action"]) => {
      if (lock.current) return;
      lock.current = true;
      setBusy(true);
      try {
        const result = await client.boxAccount({ recordId, sessionId, action });
        setResponse(result);
        setMessage(
          result.state === "connected"
            ? "Signed in on this Box."
            : result.state === "signed-out"
              ? "Signed out."
              : result.state === "cancelled"
                ? "Sign-in cancelled."
                : "",
        );
        if (result.state !== "pending") refresh?.();
      } catch (error) {
        setMessage(error instanceof Error ? error.message : "Check your connection and retry.");
      } finally {
        lock.current = false;
        setBusy(false);
      }
    },
    [client, recordId, sessionId, refresh],
  );
  const prompt = response?.state === "pending" ? response : undefined;
  useEffect(() => {
    if (!prompt) return;
    const id = setInterval(() => {
      if (Date.now() >= Date.parse(prompt.expiresAt)) {
        setResponse(undefined);
        setMessage("Code expired. Start sign-in again.");
        return;
      }
      void act("check");
    }, 4000);
    return () => clearInterval(id);
  }, [prompt, act]);
  const connected = (response?.state ?? status) === "connected";
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      {prompt ? (
        <>
          <p className="w-full">
            Approve this Box in your browser. Keep this one-time code private.
          </p>
          <code className="rounded bg-background px-2 py-1 font-mono text-sm tracking-widest">
            {prompt.userCode}
          </code>
          <Button
            size="sm"
            variant="outline"
            onClick={() => void copyWithFeedback(prompt.userCode)}
          >
            Copy code
          </Button>
          <Button size="sm" onClick={() => platform.openExternal(prompt.verificationUrl)}>
            Open OpenAI
          </Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void act("cancel")}>
            Cancel
          </Button>
        </>
      ) : (
        <>
          {!connected && (
            <Button size="sm" disabled={busy} onClick={() => void act("login")}>
              {status === "pending" ? "Continue sign-in" : "Sign in on this Box"}
            </Button>
          )}
          <Button size="sm" disabled={busy} variant="outline" onClick={() => void act("check")}>
            Check account
          </Button>
          {connected && stopped && (
            <Button size="sm" disabled={busy} variant="ghost" onClick={() => void act("logout")}>
              Sign out
            </Button>
          )}
        </>
      )}
      {message && <span role="status">{message}</span>}
    </div>
  );
}
