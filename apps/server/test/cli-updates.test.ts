import type { CliUpdateRequest, SetupCheck, SetupStatus } from "@codeden/contracts";
import { describe, expect, it, vi } from "vitest";
import type { Exec } from "../src/services/exec";
import { base } from "../src/services/setup/check-base";
import { npmInstallPrefix } from "../src/services/updates/cli-commands";
import { CliUpdateService } from "../src/services/updates/cli-updates";

const request: CliUpdateRequest = {
  id: "opencode",
  executablePath: "/tools/opencode",
  current: "2.4.9",
  latest: "2.4.10",
};

function fixture() {
  const check: SetupCheck = {
    ...base("opencode"),
    installed: true,
    version: request.current,
    executablePath: request.executablePath,
    durationMs: 0,
    state: "ok",
    message: "Ready",
  };
  const status: SetupStatus = {
    checks: [check, { ...check, id: "git" }, { ...check, id: "codex", installed: false }],
    ready: true,
    setupCompleted: true,
    checkedAt: "2026-12-13T00:00:00Z",
    warnings: [],
  };
  const setup = { status: vi.fn(async () => status), checkTool: vi.fn(async () => check) };
  const enabled = vi.fn(() => true);
  const fetcher = vi.fn<typeof fetch>(async () => Response.json({ latest: request.latest }));
  const exec = vi.fn<Exec>(async () => ({
    stdout: "",
    stderr: "",
    code: 0,
    timedOut: false,
    notFound: false,
    path: request.executablePath,
  }));
  const service = new CliUpdateService({
    setup,
    exec,
    home: "/home/user",
    enabled,
    fetch: fetcher,
  });
  return { check, status, setup, enabled, fetcher, exec, service };
}

describe("updates to installed provider CLIs", () => {
  it("recognises global npm installs on both platforms without targeting a different copy", () => {
    const prefix = "/opt/node";
    const win = "C:\\User Tools";
    const pkg = "@openai/codex";
    expect(
      npmInstallPrefix(
        `${prefix}/bin/codex`,
        `${prefix}/lib/node_modules/@openai/codex/bin/codex.js`,
        pkg,
        false,
      ),
    ).toBe(prefix);
    expect(
      npmInstallPrefix(
        `${win}\\codex.cmd`,
        `${win}\\node_modules\\@openai\\codex\\bin\\codex.js`,
        pkg,
        true,
      ),
    ).toBe(win);
    expect(npmInstallPrefix("/usr/bin/codex", "/home/me/codex", pkg, false)).toBeNull();
    expect(
      npmInstallPrefix(
        "/app/node_modules/.bin/codex",
        "/app/node_modules/@openai/codex/bin/codex.js",
        pkg,
        false,
      ),
    ).toBeNull();
  });

  it("shares release checks, skips missing tools and never installs in the background", async () => {
    const { enabled, fetcher, service, exec } = fixture();
    enabled.mockReturnValue(false);
    expect((await service.status(true)).enabled).toBe(false);
    await expect(service.install(request)).rejects.toMatchObject({ status: 403 });
    expect(fetcher).not.toHaveBeenCalled();
    enabled.mockReturnValue(true);
    const [result] = await Promise.all([service.status(), service.status()]);
    expect(result.tools).toMatchObject([{ ...request, updateAvailable: true }]);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0]?.[0]).toBe(
      "https://registry.npmjs.org/-/package/@opencode%2fcli/dist-tags",
    );
    await service.status(true);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(exec).not.toHaveBeenCalled();
  });

  it("runs agy's own updater without looking it up on npm", async () => {
    const { check, fetcher, service } = fixture();
    check.id = "antigravity";
    check.executablePath = "/bin/agy";
    expect((await service.status()).tools[0]).toMatchObject({
      latest: null,
      command: expect.stringMatching(/agy.*update/),
    });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("isolates invalid registry data and rejects stale targets or changed paths", async () => {
    const { check, status, fetcher, service, exec } = fixture();
    status.checks.push({ ...check, id: "claude", version: "0.80.0" });
    fetcher.mockImplementationOnce(async () =>
      Response.json({ latest: "2.4.10 && echo unexpected" }),
    );
    const result = await service.status();
    expect(result.tools[0]).toMatchObject({
      error: expect.any(String),
      command: null,
      updateAvailable: false,
    });
    expect(result.tools[1]?.updateAvailable).toBe(true);
    await expect(service.install({ ...request, latest: "9.0.0" })).rejects.toMatchObject({
      status: 409,
    });
    check.executablePath = "/other/opencode";
    await expect(service.install(request)).rejects.toMatchObject({ status: 409 });
    expect(exec).not.toHaveBeenCalled();
  });

  it("serialises updates, runs the detected copy and verifies the result after re-detection", async () => {
    const { check, exec, service } = fixture();
    const unchanged = service.install(request);
    await expect(service.install(request)).rejects.toMatchObject({ status: 409 });
    await expect(unchanged).rejects.toThrow("Couldn't verify");
    exec.mockImplementationOnce(async () => {
      check.version = request.latest;
      return {
        code: 0,
        stdout: "",
        stderr: "",
        timedOut: false,
        notFound: false,
        path: check.executablePath,
      };
    });
    const result = await service.install(request);
    expect(exec).toHaveBeenLastCalledWith(
      request.executablePath,
      ["upgrade", request.latest],
      expect.objectContaining({ cwd: "/home/user" }),
    );
    expect(result.tools[0]).toMatchObject({
      current: request.latest,
      updateAvailable: false,
      command: null,
    });
    await expect(service.install(request)).rejects.toMatchObject({ status: 409 });
    expect(exec).toHaveBeenCalledTimes(2);
  });
});
