import { BoxAccountResult } from "@codeden/contracts";
import type { Box } from "@upstash/box";
import { z } from "zod";
import { BackendError } from "./backend";

export type DevicePrompt = Extract<BoxAccountResult, { state: "pending" }>;
export interface DeviceFlow {
  prompt: DevicePrompt;
  done: Promise<boolean>;
  cancel: () => void;
}
const response = z.object({
  type: z.literal("chatgptDeviceCode"),
  loginId: z.string().min(1).max(160),
  userCode: z.string(),
  verificationUrl: z.string(),
});
const failure = () =>
  new BackendError(
    "Codex could not start device sign-in. Check device login permissions or use the Box terminal.",
  );

/** Dedicated stdio outside the repo. Never forward CLI output to a session or log. */
export async function startDeviceFlow(
  box: Pick<Box, "exec">,
  executable: string,
  home: string,
): Promise<DeviceFlow> {
  let ready!: (prompt: DevicePrompt) => void;
  let fail!: () => void;
  let finish!: (success: boolean) => void;
  const started = new Promise<DevicePrompt>((resolve, reject) => {
    ready = resolve;
    fail = () => reject(failure());
  });
  const done = new Promise<boolean>((resolve) => {
    finish = resolve;
  });
  let loginId: string | undefined;
  let text = "";
  let ended = false;
  let timer: NodeJS.Timeout | undefined;
  let channel: Awaited<ReturnType<Box["exec"]["session"]>> | undefined;
  const send = (method: string, params: unknown, id?: number) => {
    if (!channel) throw failure();
    channel.write(Buffer.from(`${JSON.stringify({ id, method, params })}\n`));
  };
  const close = (success = false) => {
    if (ended) return;
    ended = true;
    clearTimeout(timer);
    if (!success && loginId)
      try {
        send("account/login/cancel", { loginId }, 3);
      } catch {}
    try {
      channel?.close();
    } catch {}
    fail();
    finish(success);
  };
  try {
    channel = await box.exec.session({
      argv: [
        "sh",
        "-ec",
        'umask 077; mkdir -p "$CODEX_HOME"; cd "$CODEX_HOME"; exec "$1" app-server',
        "codeden",
        executable,
      ],
      env: [`CODEX_HOME=${home}`],
      onStdout(chunk) {
        if (ended) return;
        try {
          text += Buffer.from(chunk).toString("utf8");
          if (text.length > 262144) throw failure();
          let index = text.indexOf("\n");
          while (index >= 0) {
            const m = JSON.parse(text.slice(0, index));
            text = text.slice(index + 1);
            if (m.error) throw failure();
            if (m.id === 1 && m.result) {
              send("initialized", {});
              send("account/login/start", { type: "chatgptDeviceCode" }, 2);
            } else if (m.id === 2 && !loginId) {
              const r = response.parse(m.result);
              loginId = r.loginId;
              const prompt = BoxAccountResult.parse({
                state: "pending",
                userCode: r.userCode,
                verificationUrl: r.verificationUrl,
                expiresAt: new Date(Date.now() + 600000).toISOString(),
              });
              if (prompt.state !== "pending") throw failure();
              clearTimeout(timer);
              timer = setTimeout(() => close(), 600000);
              timer.unref();
              ready(prompt);
            } else if (
              loginId &&
              m.method === "account/login/completed" &&
              m.params?.loginId === loginId
            ) {
              close(m.params.success === true);
              return;
            }
            index = text.indexOf("\n");
          }
        } catch {
          close();
        }
      },
    });
    timer = setTimeout(() => close(), 20000);
    timer.unref();
    void channel.wait().then(
      () => close(),
      () => close(),
    );
    send(
      "initialize",
      { clientInfo: { name: "codeden", title: "CodeDen", version: "1" }, capabilities: {} },
      1,
    );
    return { prompt: await started, done, cancel: () => close() };
  } catch {
    close();
    await started.catch(() => {});
    throw failure();
  }
}
