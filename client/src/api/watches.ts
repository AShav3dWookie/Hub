import type { UseMutationResult, UseQueryResult } from "@tanstack/react-query";
import type {
  BulkWatchRequest,
  BulkWatchResult,
  PendingWatchDTO,
  ResolveWatchRequest,
  WatchHealthDTO,
  WatchInboxDTO,
} from "@logger/shared";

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
export function useWatchInbox(): UseQueryResult<WatchInboxDTO> {
  throw new Error("not implemented");
}

/** `GET /api/watches/:id`: one watch, in any state. Disabled offline. */
export function useWatch(_id: number): UseQueryResult<PendingWatchDTO> {
  throw new Error("not implemented");
}

/** `POST /api/watches/:id/resolve`: log it, with a rating or none, to a target. */
export function useResolveWatch(): UseMutationResult<PendingWatchDTO, Error, { id: number } & ResolveWatchRequest> {
  throw new Error("not implemented");
}

/** `POST /api/watches/:id/discard`: don't log it. */
export function useDiscardWatch(): UseMutationResult<PendingWatchDTO, Error, number> {
  throw new Error("not implemented");
}

/** `POST /api/watches/bulk`: "Log all unrated" / "Discard all" on the From history section. */
export function useBulkWatches(): UseMutationResult<BulkWatchResult, Error, BulkWatchRequest> {
  throw new Error("not implemented");
}

/** `GET /api/watches/health`: the last watch received and the plugin's reports, for Settings. */
export function useWatchHealth(_enabled: boolean): UseQueryResult<WatchHealthDTO> {
  throw new Error("not implemented");
}
