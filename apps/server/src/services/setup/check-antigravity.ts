import {
  ANTIGRAVITY_MIN_VERSION,
  ANTIGRAVITY_UPGRADE_COMMAND,
  antigravityLogin,
  antigravityTooOldMessage,
  isSupportedAntigravityVersion,
} from "@codeden/providers";
import { base, type CheckEnv, type CheckResult, installFix } from "./check-base";
import { loginFix, lookupTool } from "./tool-lookup";

/** Check only the CLI's exit status and login method. Sign-in is always user-initiated. */
export async function checkAntigravity({
  locate,
  shell,
  platform,
  exec,
}: CheckEnv): Promise<CheckResult> {
  const tool = await lookupTool(
    locate,
    "agy",
    base("antigravity"),
    { message: "Antigravity CLI is not installed", fix: installFix("antigravity", platform) },
    { minVersion: ANTIGRAVITY_MIN_VERSION },
  );
  if (!tool.found) return tool.result;
  const installed = {
    ...base("antigravity"),
    ...tool.extra,
    installed: true,
    version: tool.version,
    executablePath: tool.path,
  };
  if (!isSupportedAntigravityVersion(tool.version)) {
    return {
      ...installed,
      state: "missing",
      message: antigravityTooOldMessage(tool.version),
      fix: { kind: "upgrade", command: ANTIGRAVITY_UPGRADE_COMMAND },
    };
  }
  const login = loginFix("antigravity", shell, tool.path);
  const auth = antigravityLogin(
    await exec(tool.path, ["login", "--status"], { timeoutMs: 10_000 }),
  );
  if (auth.loggedIn === null) {
    return {
      ...installed,
      authMethod: auth.authMethod,
      state: "warning",
      message: "Could not confirm the Antigravity CLI login",
      fix: login,
    };
  }
  if (!auth.loggedIn) {
    return {
      ...installed,
      loggedIn: false,
      state: "missing",
      message: "Not signed in to Antigravity CLI",
      fix: login,
    };
  }
  return {
    ...installed,
    loggedIn: true,
    authMethod: auth.authMethod,
    state: "ok",
    message: "Signed in",
  };
}
