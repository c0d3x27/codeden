import { useQuery } from "@tanstack/react-query";
import { useClient } from "./api";
import { useSnapshotData } from "./queries";

/** One shared check while CodeDen is open. The server also caches releases across windows. */
export function useCliUpdates() {
  const client = useClient();
  const enabled = useSnapshotData((s) => s.settings.updates.mode !== "off", false);
  const queryKey = ["cli-updates", enabled] as const;
  const query = useQuery({
    queryKey,
    queryFn: () => client.getCliUpdates(),
    enabled,
    staleTime: 5 * 60_000,
    refetchInterval: 6 * 3600_000,
    retry: false,
  });
  return {
    queryKey,
    query,
    enabled: enabled && query.data?.enabled !== false,
    count: enabled ? (query.data?.tools.filter((tool) => tool.updateAvailable).length ?? 0) : 0,
  };
}
