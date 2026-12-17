import { homedir } from "node:os";
import { join } from "node:path";
import { field, readSettingsFile, stringList } from "../acp/allow-lists";
import { ProviderSessionError } from "../adapter";

/**
 * ACP only forwards calls that agy asks about. Its saved allow rules and permissive
 * presets can bypass CodeDen even in default mode. Never rewrite the user's settings.
 */
export function checkAntigravityPermissions(env?: Record<string, string>) {
  const home = (process.platform === "win32" ? env?.USERPROFILE : env?.HOME) || homedir();
  const file = readSettingsFile(join(home, ".gemini", "antigravity-cli", "settings.json"));
  if (!file.exists) return;
  const settings = file.data;
  const preset = field(settings, "toolPermission");
  const allowed = stringList(field(field(settings, "permissions"), "allow"));
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
    throw new ProviderSessionError(
      "invalid_settings",
      "CodeDen could not verify permissions in ~/.gemini/antigravity-cli/settings.json. Check the file before starting a session.",
      "setup",
    );
  }
  if (preset !== "strict" && (allowed.length || (preset && preset !== "request-review"))) {
    throw new ProviderSessionError(
      "unsafe_permissions",
      "Antigravity CLI settings can skip CodeDen approvals. Set toolPermission to strict in ~/.gemini/antigravity-cli/settings.json before starting a session.",
      "setup",
    );
  }
}
