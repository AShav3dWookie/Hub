import type {
  BulkWatchRequest,
  BulkWatchResult,
  LogDTO,
  PendingWatchDTO,
  PluginPingRequest,
  ResolveWatchRequest,
  WatchEventRequest,
  WatchHealthDTO,
  WatchInboxDTO,
} from "@logger/shared";
import type { AppDb } from "../db/client.js";
import type { PushSender } from "../lib/webPush.js";

/**
 * Jellyfin watch logging (docs/jellyfin.md): the plugin's finished movies held as pending watches
 * until the user logs or discards them. STUBS for slice 1: every body throws until implemented.
 */

/** The clock a call runs at. Defaults: `new Date()` and `config.notifyTimezone`. */
export interface WatchClock {
  now?: Date;
  timeZone?: string;
}

/** A resolved watch keeps its poster this long after `resolved_at`; the row is kept forever. */
export const POSTER_RETENTION_DAYS = 30;

/** How long the push service holds a watch prompt for an offline phone. */
export const WATCH_PUSH_TTL_SECONDS = 86_400;

function notImplemented(): never {
  throw new Error("not implemented");
}

/**
 * Stores one finished movie or season. Insert-or-ignore on `eventKey` first: a known key returns
 * `{ created: false }` with that watch, in whatever state, and does nothing else. Only a new row
 * gets its poster converted (sharp → webp; an undecodable one is dropped), a suggested entity
 * (external id, then title + year, else none) and `alreadyLogged`. Also deletes the poster files
 * of watches resolved more than `POSTER_RETENTION_DAYS` ago. Never sends the push: the route does,
 * after responding.
 */
export async function receiveWatch(
  db: AppDb,
  photosDir: string,
  input: WatchEventRequest,
  clock?: WatchClock,
): Promise<{ created: boolean; watch: PendingWatchDTO }> {
  void db;
  void photosDir;
  void input;
  void clock;
  return notImplemented();
}

/** The "To rate" inbox: pending watches, split into live ones and backfill. */
export function getInbox(db: AppDb): WatchInboxDTO {
  void db;
  return notImplemented();
}

/** One watch in any state. `NotFoundError` for an unknown id. */
export function getWatch(db: AppDb, id: number): PendingWatchDTO {
  void db;
  void id;
  return notImplemented();
}

/**
 * Logs a pending watch through `createLog`, against the suggested entity, another entity of the
 * same category, or a new one (a clashing title becomes "<title> (<year>)"; a clash with no year
 * is a `BadRequestError`). Dated by the local date of `watchedAt`. Saves the watch's external ids
 * onto the chosen entity, moving any mapped to another. `ConflictError` if not pending.
 */
export function resolveWatch(
  db: AppDb,
  id: number,
  input: ResolveWatchRequest,
  clock?: WatchClock,
): { watch: PendingWatchDTO; log: LogDTO } {
  void db;
  void id;
  void input;
  void clock;
  return notImplemented();
}

/** Marks a pending watch "don't log". `ConflictError` if not pending, `NotFoundError` if unknown. */
export function discardWatch(db: AppDb, id: number, clock?: WatchClock): PendingWatchDTO {
  void db;
  void id;
  void clock;
  return notImplemented();
}

/** Bulk log-unrated or discard (see `BulkWatchRequest`). */
export function bulkWatches(db: AppDb, input: BulkWatchRequest, clock?: WatchClock): BulkWatchResult {
  void db;
  void input;
  void clock;
  return notImplemented();
}

/** Absolute path of a watch's stored poster, or null (none, undecodable, or pruned). */
export function watchPosterPath(db: AppDb, photosDir: string, id: number): string | null {
  void db;
  void photosDir;
  void id;
  return notImplemented();
}

/** Keeps the latest plugin report for a token (`POST /api/watches/ping`). */
export function recordPluginReport(db: AppDb, tokenId: number, report: PluginPingRequest, clock?: WatchClock): void {
  void db;
  void tokenId;
  void report;
  void clock;
  notImplemented();
}

/** The latest watch received and each token's latest report, for Settings → Devices. */
export function getWatchHealth(db: AppDb): WatchHealthDTO {
  void db;
  return notImplemented();
}

/**
 * The phone prompt for a new watch, to every subscribed device (tag `watch:<id>`, TTL
 * `WATCH_PUSH_TTL_SECONDS`, the two `WATCH_NOTIFICATION_ACTIONS`, the poster as image). Never
 * throws and never retries; logs the outcome under `watches`. Returns how many devices accepted.
 */
export async function sendWatchPrompt(db: AppDb, watch: PendingWatchDTO, send: PushSender): Promise<number> {
  void db;
  void watch;
  void send;
  return notImplemented();
}
