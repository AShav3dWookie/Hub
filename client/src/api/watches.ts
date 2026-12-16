import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  BulkWatchRequest,
  BulkWatchResult,
  PendingWatchDTO,
  ResolveWatchRequest,
  WatchHealthDTO,
  WatchInboxDTO,
} from "@logger/shared";
import { api } from "./client.js";
import { useOnlineStatus } from "./localHooks.js";
import { refreshAfterMutation } from "./afterMutation.js";

/**
 * Jellyfin watches, read straight from the hub (`/api/watches`). Server-only and online-only: the
 * tables aren't synced, so there is no replica to fall back on, and a write can't be queued
 * offline. Writes follow `api/todo.ts` (`useMutation` + `refreshAfterMutation`), so the new log
 * reaches the replica by sync. Not `useRefreshingMutation`, which queues.
 */

export const WATCHES_KEY = ["watches"];
export const watchKey = (id: number) => ["watch", id];
export const WATCHES_HEALTH_KEY = ["watches-health"];

/** `GET /api/watches`: the inbox. Disabled offline. */
export function useWatchInbox() {
  const online = useOnlineStatus();
  return useQuery({
    queryKey: WATCHES_KEY,
    queryFn: () => api.get<WatchInboxDTO>("/watches"),
    enabled: online,
    retry: false,
    staleTime: 0,
  });
}

/** `GET /api/watches/:id`: one watch, in any state. Disabled offline. */
export function useWatch(id: number) {
  const online = useOnlineStatus();
  return useQuery({
    queryKey: watchKey(id),
    queryFn: () => api.get<PendingWatchDTO>(`/watches/${id}`),
    enabled: online && Number.isInteger(id),
    retry: false,
    staleTime: 0,
  });
}

/** What every write refreshes: the inbox, the one watch, and (by sync) the new log. */
function useRefreshWatches() {
  const queryClient = useQueryClient();
  return (id?: number) => {
    void queryClient.invalidateQueries({ queryKey: WATCHES_KEY });
    if (id != null) void queryClient.invalidateQueries({ queryKey: watchKey(id) });
    return refreshAfterMutation(queryClient);
  };
}

/** `POST /api/watches/:id/resolve`: log it, with a rating or none, to a target. */
export function useResolveWatch() {
  const refresh = useRefreshWatches();
  return useMutation({
    mutationFn: ({ id, ...body }: { id: number } & ResolveWatchRequest) =>
      api.post<PendingWatchDTO>(`/watches/${id}/resolve`, body),
    onSettled: (_watch, _error, { id }) => refresh(id),
  });
}

/** `POST /api/watches/:id/discard`: don't log it. */
export function useDiscardWatch() {
  const refresh = useRefreshWatches();
  return useMutation({
    mutationFn: (id: number) => api.post<PendingWatchDTO>(`/watches/${id}/discard`, {}),
    onSettled: (_watch, _error, id) => refresh(id),
  });
}

/** `POST /api/watches/bulk`: "Log all unrated" / "Discard all" on the From history section. */
export function useBulkWatches() {
  const refresh = useRefreshWatches();
  return useMutation({
    mutationFn: (request: BulkWatchRequest) => api.post<BulkWatchResult>("/watches/bulk", request),
    onSettled: () => refresh(),
  });
}

/** `GET /api/watches/health`: the last watch received and the plugin's reports, for Settings. */
export function useWatchHealth(enabled: boolean) {
  const online = useOnlineStatus();
  return useQuery({
    queryKey: WATCHES_HEALTH_KEY,
    queryFn: () => api.get<WatchHealthDTO>("/watches/health"),
    enabled: enabled && online,
    retry: false,
  });
}
