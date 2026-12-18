import type {
  CustomModel,
  ModelRef,
  ProviderInfo,
  Settings,
  SettingsPatch,
  Snapshot,
} from "@codeden/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { toast } from "sonner";
import { useClient } from "@/lib/api";
import { snapshotKey, useSnapshotData } from "@/lib/queries";
import type { CustomModels } from "./custom";
import { type HiddenModels, toggleHidden } from "./hidden";
import { rowKey, toggleFavorite } from "./logic";

/** Use each model's most recent session once, even across many projects. */
export function useRecentModels(): ModelRef[] {
  const sessions = useSnapshotData((s) => s.sessions, []);
  return useMemo(() => {
    const latest = new Map<string, ModelRef & { at: number }>();
    for (const { provider, model, updatedAt, archivedAt } of sessions) {
      if (!model || archivedAt) continue;
      const key = rowKey(provider, model);
      const at = Date.parse(updatedAt);
      if ((latest.get(key)?.at ?? -Infinity) < at) latest.set(key, { provider, model, at });
    }
    return [...latest.values()].sort((a, b) => b.at - a.at);
  }, [sessions]);
}

type ModelsSettings = Settings["models"];
const NONE: ModelsSettings = { favorites: [], hidden: {}, custom: {} };

const read = (s: Snapshot | undefined): ModelsSettings => s?.settings.models ?? NONE;

/**
 * Read `settings.models` and save changes to it. A change shows at once (the snapshot is
 * updated in place) and is then saved; lists in a settings patch replace the stored ones.
 */
function useModelsSettings() {
  const client = useClient();
  const queryClient = useQueryClient();
  const models = useSnapshotData(read, NONE);
  const current = () => read(queryClient.getQueryData<Snapshot>(snapshotKey));
  const save = (next: ModelsSettings, patch: SettingsPatch) => {
    queryClient.setQueryData<Snapshot>(snapshotKey, (s) =>
      s ? { ...s, settings: { ...s.settings, models: next } } : s,
    );
    client.updateSettings(patch).catch((e: Error) => {
      toast.error("Model setting not saved", { description: e.message });
      void queryClient.invalidateQueries({ queryKey: snapshotKey });
    });
  };
  return { models, current, save };
}

/** Starred models (`models.favorites`), in the order they were starred. */
export function useFavoriteModels(): {
  favorites: ModelRef[];
  toggle: (ref: ModelRef) => void;
} {
  const { models, current, save } = useModelsSettings();
  const toggle = (ref: ModelRef) => {
    const now = current();
    const favorites = toggleFavorite(now.favorites, ref);
    save({ ...now, favorites }, { models: { favorites } });
  };
  return { favorites: models.favorites, toggle };
}

/** Models left out of the picker (`models.hidden`), by provider. */
export function useHiddenModels(): {
  hidden: HiddenModels;
  toggle: (providerId: string, modelId: string) => void;
} {
  const { models, current, save } = useModelsSettings();
  const toggle = (providerId: string, modelId: string) => {
    const now = current();
    const ids = toggleHidden(now.hidden, providerId, modelId);
    const hiding = ids.includes(modelId);
    save(
      { ...now, hidden: { ...now.hidden, [providerId]: ids } },
      {
        models: { hidden: { [providerId]: ids } },
      },
    );
    toast(hiding ? "Model hidden" : "Model shown", {
      id: `model-visibility-${providerId}-${modelId}`,
      description: modelId,
      action: {
        label: "Undo",
        onClick: () => {
          const live = current();
          if ((live.hidden[providerId]?.includes(modelId) ?? false) !== hiding) return;
          const restored = toggleHidden(live.hidden, providerId, modelId);
          save(
            { ...live, hidden: { ...live.hidden, [providerId]: restored } },
            { models: { hidden: { [providerId]: restored } } },
          );
        },
      },
    });
  };
  return { hidden: models.hidden, toggle };
}

/** Model ids the user added (`models.custom`), by provider. */
export function useCustomModels(): {
  custom: CustomModels;
  /** Replace one provider's custom models. */
  set: (providerId: string, list: CustomModel[]) => void;
} {
  const { models, current, save } = useModelsSettings();
  const set = (providerId: string, list: CustomModel[]) => {
    const now = current();
    save(
      { ...now, custom: { ...now.custom, [providerId]: list } },
      { models: { custom: { [providerId]: list } } },
    );
  };
  return { custom: models.custom, set };
}

const NO_IDS: string[] = [];

/**
 * `providers` without the ones turned off in Settings → Providers (`settings.providers.disabled`),
 * so nothing offers them for new work. `keep` (a provider already chosen, such as a started
 * session's) stays even when it is turned off.
 */
export function useEnabledProviders(
  providers: ProviderInfo[],
  keep?: string | null,
): ProviderInfo[] {
  const disabled = useSnapshotData((s) => s.settings.providers.disabled, NO_IDS);
  return useMemo(
    () =>
      disabled.length === 0
        ? providers
        : providers.filter((p) => p.id === keep || !disabled.includes(p.id)),
    [providers, disabled, keep],
  );
}
