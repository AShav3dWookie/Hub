/**
 * Jellyfin watch logging: the Jellyfin plugin reports each finished movie (and, later, TV season)
 * to the hub as a pending watch, and the phone is asked whether to log it. The wire contract is
 * `docs/jellyfin.md`; these are its types plus the inbox's. Server-only data: nothing here is
 * synced or in the offline replica.
 */

export const WATCH_KINDS = ["movie", "tv_season"] as const;
export type WatchKind = (typeof WATCH_KINDS)[number];

/** `pending` moves to `logged` or `discarded`, and nothing else. */
export const WATCH_STATUSES = ["pending", "logged", "discarded"] as const;
export type WatchStatus = (typeof WATCH_STATUSES)[number];

/** Provider ids, the series' for a season and the film's for a movie. */
export interface WatchExternalIds {
  tmdb?: string | null;
  imdb?: string | null;
  tvdb?: string | null;
}

/** The plugin's `POST /api/watches` body (docs/jellyfin.md). Unknown fields are ignored. */
export interface WatchEventRequest {
  /** Unique forever: `movie:<jfUserId>:<itemId>:<LastPlayedDate>`. Opaque to the hub. */
  eventKey: string;
  kind: WatchKind;
  /** ISO 8601 with `Z` or an offset. */
  watchedAt: string;
  /** From History import: no push. Defaults to false. */
  backfill?: boolean;
  title: string;
  year?: number | null;
  season?: number | null;
  episodeCount?: number | null;
  runtimeMinutes?: number | null;
  externalIds?: WatchExternalIds;
  jellyfin?: { itemId?: string; seriesId?: string | null; userName?: string };
  poster?: { contentType: "image/jpeg" | "image/png" | "image/webp"; base64: string };
}

/** 201 for a new watch, 200 for a known `eventKey` (in any state). */
export interface WatchIntakeResponse {
  id: number;
  status: WatchStatus;
}

export interface WatchEntityRef {
  id: number;
  title: string;
  releaseYear: number | null;
}

export interface PendingWatchDTO {
  id: number;
  kind: WatchKind;
  title: string;
  year: number | null;
  season: number | null;
  episodeCount: number | null;
  watchedAt: string;
  backfill: boolean;
  /** The suggested entity already has a log (for a season: one with that season). Shown, not blocking. */
  alreadyLogged: boolean;
  status: WatchStatus;
  /** `/api/watches/<id>/poster`, or null when there is none (never sent, undecodable, or pruned). */
  posterUrl: string | null;
  /** Pending: the suggested entity (null = "new"). Logged: the entity it was logged against. */
  entity: WatchEntityRef | null;
  logId: number | null;
  createdAt: string;
  resolvedAt: string | null;
}

/** Where a resolve logs. Omitted means "suggested": the suggested entity, or a new one if there is none. */
export type ResolveWatchTarget =
  | { type: "suggested" }
  | { type: "entity"; entityId: number }
  | { type: "new"; title?: string };

export interface ResolveWatchRequest {
  /** 1–5, or null for "log without rating". */
  rating: number | null;
  target?: ResolveWatchTarget;
}

/**
 * Without `ids`: every pending backfill watch (`log` skips `alreadyLogged` ones). With `ids`:
 * exactly those pending watches, flagged ones included.
 */
export interface BulkWatchRequest {
  action: "log" | "discard";
  ids?: number[];
}

export interface BulkWatchResult {
  logged: number;
  discarded: number;
  skipped: number;
}

/**
 * The plugin's `PUT /api/watches/progress` body (docs/jellyfin.md, slice 4): how far the tracked
 * user is through one season. Upserted on `jellyfin.seriesId` + `season`, never on the title.
 */
export interface WatchProgressRequest {
  jellyfin: { seriesId: string };
  seriesTitle: string;
  /** The season number, 1 or more. */
  season: number;
  /** Played non-virtual episodes; 0 (or `>= total`) removes the row. */
  watched: number;
  /** Non-virtual episodes in the season, 1 or more. */
  total: number;
  externalIds?: { tmdb?: string | null; imdb?: string | null; tvdb?: string | null };
  /** ISO 8601 with `Z` or an offset. A report older than the stored row's is ignored. */
  updatedAt: string;
}

/** Mid-season progress (slice 4). */
export interface WatchProgressDTO {
  seriesTitle: string;
  season: number;
  watched: number;
  total: number;
  updatedAt: string;
}

export interface WatchInboxDTO {
  /** Pending, not backfill; newest `watchedAt` first, id tie-break. */
  toRate: PendingWatchDTO[];
  /** Pending backfill; same order. */
  backfill: PendingWatchDTO[];
  /** Slice 4; always [] before it. */
  inProgress: WatchProgressDTO[];
}

/** `POST /api/watches/ping`: the plugin's outbox, for the health view. */
export interface PluginPingRequest {
  outboxQueued: number;
  deadLetters: number;
  lastError: string | null;
}

export interface PluginPingResponse {
  /** The hub's APP_VERSION. */
  version: string;
}

export interface PluginReportDTO {
  tokenId: number;
  outboxQueued: number;
  deadLetters: number;
  lastError: string | null;
  reportedAt: string;
}

export interface WatchHealthDTO {
  /** When the latest watch was received, or null if none ever was. */
  lastWatchAt: string | null;
  /** The latest report per token. */
  reports: PluginReportDTO[];
}

/** The watch prompt's buttons. Chrome on Android shows at most two. */
export const WATCH_NOTIFICATION_ACTIONS = [
  { action: "log-unrated", title: "Log, no rating" },
  { action: "discard", title: "Don't log" },
] as const;

export type WatchNotificationAction = (typeof WATCH_NOTIFICATION_ACTIONS)[number]["action"];

/**
 * The phone prompt's title: "Finished Dune: Part Two (2024). Rate it?" ("Finished Dune. Rate it?"
 * without a year). Slice 4 adds seasons: "Finished Severance S2. Rate it?".
 */
export function watchPromptTitle(watch: {
  kind: WatchKind;
  title: string;
  year: number | null;
  season: number | null;
}): string {
  if (watch.kind === "tv_season" && watch.season != null) {
    return `Finished ${watch.title} S${watch.season}. Rate it?`;
  }
  const year = watch.year != null ? ` (${watch.year})` : "";
  return `Finished ${watch.title}${year}. Rate it?`;
}
