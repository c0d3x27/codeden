import type { ModelSpeed, ProviderInfo } from "@codeden/contracts";

/** Saved presets may outlive the tier a provider advertised. Never substitute
 * another paid tier or carry it over to an unrelated provider. */
export function supportedSpeed(
  provider: ProviderInfo | undefined,
  model: string | null,
  speed?: ModelSpeed | null,
): ModelSpeed | null {
  if (!speed || !provider?.capabilities.modelSpeed) return null;
  const models = provider.models;
  const selected =
    models.find((m) => m.id === model) ??
    (!model || model === "default"
      ? (models.find((m) => m.isDefault) ?? models[0])
      : models.find((m) => m.resolvedId === model));
  return selected?.speeds?.some((s) => s.id === speed) ? speed : null;
}
