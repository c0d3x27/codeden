import type { Project } from "@codeden/contracts";
import { projectProviderModels } from "../providers/project-models";
import { isRemoteRunner, type RunnerPort } from "../runner-port";
import type { AgentChoice } from "./agent-choice";
import type { FactoryContext } from "./context";

/**
 * Verify the exact selected model IDs against the runner's project-aware catalog.
 * Also require runner-side static loopback configuration evidence. Neither
 * check constitutes a network sandbox or proof of an actual inference call.
 * Unknown IDs, warnings, missing read-only support and failed probes never
 * fall back to another provider or a default model.
 */
export async function localModelBlocker(
  ctx: FactoryContext,
  runner: RunnerPort,
  project: Project,
  builder: AgentChoice,
  reviewer: AgentChoice,
): Promise<string | null> {
  if (!runner.isConnected() || isRemoteRunner(runner)) {
    return "A connected home runner is required";
  }
  const agents = [builder, reviewer];
  if (agents.some((a) => a.provider === "auto" || !a.model || a.model === "default")) {
    return "Select explicit builder and reviewer models";
  }
  // Check each unique provider/model pair once. Only the runner sees the config file.
  const seen = new Set<string>();
  for (const agent of agents) {
    const model = agent.model;
    if (!model) return "Select explicit builder and reviewer models";
    const key = JSON.stringify([agent.provider, model]);
    if (seen.has(key)) continue;
    seen.add(key);
    try {
      const evidence = await runner.request({
        name: "provider.localEndpoint",
        providerId: agent.provider,
        model,
        projectDir: project.path,
      });
      if (evidence.state !== "configured" || evidence.reason !== "loopback_config") {
        return `Local endpoint configuration is unverified (${evidence.reason})`;
      }
    } catch {
      return "Local endpoint configuration could not be verified";
    }
  }
  const choices = await ctx.sessions.choices();
  for (const agent of agents) {
    const choice = choices.find((p) => p.id === agent.provider);
    if (!choice?.checked || !choice.runnable) {
      return "A selected factory provider is unavailable";
    }
  }
  const providers = runner.providers();
  if (!providers.find((p) => p.id === reviewer.provider)?.capabilities?.readOnly) {
    return "The selected reviewer must support read-only sessions";
  }
  // A single project model lookup per selected provider, even if both roles use it.
  for (const providerId of new Set(agents.map((a) => a.provider))) {
    try {
      const result = await projectProviderModels(runner, project, providerId, false);
      if (result.warnings.length) {
        return "The selected provider's project model catalog has unresolved warnings";
      }
      for (const agent of agents.filter((a) => a.provider === providerId)) {
        if (!result.models.some((m) => m.id === agent.model)) {
          return "An explicitly selected factory model is not in the project catalog";
        }
      }
    } catch {
      // Provider diagnostics can contain configuration or credentials; do not persist them.
      return "The selected provider's model catalog could not be verified";
    }
  }
  return null;
}
