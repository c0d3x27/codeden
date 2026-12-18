import "./support/offline-box";
import {
  defaultSettings,
  type ProviderCapabilities,
  type RunnerRecord,
  type SandboxSummary,
} from "@codeden/contracts";
import { Box } from "@upstash/box";
import { afterEach, expect, it, vi } from "vitest";
import { RunnerLimits, remoteEnv } from "../src/execution/limits";
import { boxLink, UpstashBackend } from "../src/execution/upstash";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});
it("only delegates the selected provider's supported credentials", () => {
  vi.stubEnv(
    "CODEDEN_RUNNER_CREDENTIALS",
    JSON.stringify({
      example: {
        SERVICE_API_KEY: "demo",
        OTHER_API_KEY: "not-selected",
        CODEDEN_RUNNER_API_KEY: "internal",
        UPSTASH_BOX_API_KEY: "internal",
      },
      other: { SERVICE_API_KEY: "unrelated" },
    }),
  );
  const capabilities = {
    runnerCredentials: ["SERVICE_API_KEY", "CODEDEN_RUNNER_API_KEY", "UPSTASH_BOX_API_KEY"],
  } as ProviderCapabilities;
  expect(remoteEnv("example", capabilities)).toEqual({ SERVICE_API_KEY: "demo" });
  expect(remoteEnv("example")).toBeUndefined();
  expect(remoteEnv("missing", capabilities)).toBeUndefined();
});
it("counts cumulative charges once across pause, release and UTC rollover", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-30T23:59:00Z"));
  const limits = new RunnerLimits(() => ({
    ...defaultSettings().worktrees,
    monthlyUsd: 3,
    hourlyUsd: 1,
  }));
  limits.record("task", "upstash-box", true);
  const records = [{ backend: "upstash-box", id: "task", sandboxRef: "owned" } as RunnerRecord];
  const sample = (usd: number) =>
    limits.observe(records, [
      { container: "owned", computeUsd: usd, cpuSeconds: usd * 2 } as SandboxSummary,
      { container: "unrelated", computeUsd: 200 } as SandboxSummary,
    ]);
  sample(3);
  sample(3);
  sample(2);
  limits.record("task", "upstash-box", false);
  expect(limits.usage()[1]).toMatchObject({ observedUsd: 3, observedCpuSeconds: 6 });
  await expect(limits.admit("upstash-box", [], true, async () => {})).rejects.toThrow(/monthly/);
  vi.setSystemTime(new Date("2026-12-01T00:00:01Z"));
  sample(4);
  sample(5);
  expect(limits.usage()[1]).toMatchObject({
    observedUsd: 1,
    observedCpuSeconds: 2,
    incomplete: true,
  });
});
it("bridges live binary frames and closes the link without a public endpoint", async () => {
  const bytes = Buffer.from([0, 255, 1, 8]);
  const write = vi.fn();
  let end!: (code: number) => void;
  const wait = new Promise<number>((resolve) => {
    end = resolve;
  });
  const session = vi.fn(async ({ onStdout }: { onStdout: (data: Uint8Array) => void }) => {
    onStdout(bytes);
    return { write, wait: () => wait, close: () => end(1) };
  });
  const link = boxLink(async () => ({ exec: { session } }) as unknown as Pick<Box, "exec">);
  const data: Buffer[] = [];
  link.stdout.on("data", (chunk) => data.push(chunk));
  await new Promise<void>((resolve) => link.stdin.write(bytes, () => resolve()));
  expect(write).toHaveBeenCalledWith(bytes);
  const closed = new Promise((resolve) => link.onExit(resolve));
  end(0);
  expect(await closed).toBe(0);
  expect(Buffer.concat(data)).toEqual(bytes);
});
it("does not remove an unowned Box or expose backend errors", async () => {
  const backend = new UpstashBackend("unused", "test-key");
  vi.spyOn(backend, "list").mockResolvedValue([]);
  const get = vi.spyOn(Box, "get").mockRejectedValue(new Error("Unexpected Box access"));
  await expect(
    backend.remove({ container: "other", backend: "upstash-box", volume: "other" }),
  ).rejects.toThrow(/different installation/);
  expect(get).not.toHaveBeenCalled();
});
it("reserves capacity across concurrent requests", async () => {
  const limits = new RunnerLimits(() => ({ ...defaultSettings().worktrees, maxRunners: 1 }));
  let done!: () => void;
  const first = limits.admit(
    "upstash-box",
    [],
    true,
    () =>
      new Promise<void>((r) => {
        done = r;
      }),
  );
  const second = vi.fn();
  await expect(limits.admit("upstash-box", [], true, second)).rejects.toThrow(/Concurrent/);
  expect(second).not.toHaveBeenCalled();
  done();
  await first;
});
