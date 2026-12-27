import { and, asc, desc, eq, inArray, isNotNull, lt, ne, sql } from "drizzle-orm";
import {
  WATCH_NOTIFICATION_ACTIONS,
  watchPromptTitle,
  type BulkWatchRequest,
  type BulkWatchResult,
  type LogDTO,
  type PendingWatchDTO,
  type PluginPingRequest,
  type ResolveWatchRequest,
  type WatchEntityRef,
  type WatchEventRequest,
  type WatchHealthDTO,
  type WatchInboxDTO,
  type WatchProgressDTO,
  type WatchProgressRequest,
} from "@logger/shared";
import type { AppDb } from "../db/client.js";
import { deviceTokens, entities, entityExternalIds, pendingWatches, pluginReports, watchProgress } from "../db/schema.js";
import { config } from "../config.js";
import { BadRequestError, ConflictError, NotFoundError } from "../lib/errors.js";
import { localTime } from "../lib/localClock.js";
import type { PushSender } from "../lib/webPush.js";
import { findEntity, findOrCreateEntity, getEntityById } from "./entityService.js";
import { createLog } from "./logService.js";
import { listSubscriptions, sendToDevices } from "./pushSubscriptionsService.js";
import { writeLog } from "./serverLogService.js";
import {
  entityHasLogs,
  entityHasSeasonLog,
  presentExternalIds,
  suggestEntity,
  watchCategory,
} from "./watchMatching.js";
import { logPluginReportChange } from "./watchMonitor.js";
import { removeWatchPoster, storeWatchPoster, watchPosterFile } from "./watchPosters.js";

/**
 * Jellyfin watch logging (docs/jellyfin.md): the plugin's finished movies held as pending watches
 * until the user logs or discards them. Server-only data, never synced.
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

const DAY_MS = 24 * 60 * 60 * 1000;

type WatchRow = typeof pendingWatches.$inferSelect;
type EntityRow = typeof entities.$inferSelect;

function nowOf(clock: WatchClock | undefined): Date {
  return clock?.now ?? new Date();
}

function zoneOf(clock: WatchClock | undefined): string {
  return clock?.timeZone ?? config.notifyTimezone;
}

/** How a watch reads in the hub's log: `"Heat (1995)" #12`. */
function describeWatch(row: Pick<WatchRow, "id" | "title" | "year" | "season">): string {
  const detail = row.season != null ? ` S${row.season}` : row.year != null ? ` (${row.year})` : "";
  return `"${row.title}${detail}" #${row.id}`;
}

function log(db: AppDb, level: "info" | "warn", message: string, data?: Record<string, unknown>, now?: Date): void {
  writeLog(db, { level, source: "watches", message, data: data ?? null }, now);
}

// --- reading -----------------------------------------------------------------------------------

/** Rows to DTOs with one entity lookup for the lot (never one per row). */
function toDTOs(db: AppDb, rows: readonly WatchRow[]): PendingWatchDTO[] {
  const entityIds = [...new Set(rows.map((r) => r.entityId).filter((id): id is number => id != null))];
  const refs = new Map<number, WatchEntityRef>();
  if (entityIds.length > 0) {
    for (const e of db.select().from(entities).where(inArray(entities.id, entityIds)).all()) {
      refs.set(e.id, { id: e.id, title: e.title, releaseYear: e.releaseYear });
    }
  }
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    title: r.title,
    year: r.year,
    season: r.season,
    episodeCount: r.episodeCount,
    watchedAt: r.watchedAt,
    backfill: r.backfill,
    alreadyLogged: r.alreadyLogged,
    status: r.status,
    posterUrl: r.posterFilename ? `/api/watches/${r.id}/poster` : null,
    entity: r.entityId != null ? (refs.get(r.entityId) ?? null) : null,
    logId: r.logId,
    createdAt: r.createdAt,
    resolvedAt: r.resolvedAt,
  }));
}

function getRow(db: AppDb, id: number): WatchRow {
  const row = db.select().from(pendingWatches).where(eq(pendingWatches.id, id)).get();
  if (!row) throw new NotFoundError(`Watch ${id} not found`);
  return row;
}

/** Newest watched first, then newest id: a stored time with an offset must sort by the instant. */
function newestFirst(a: WatchRow, b: WatchRow): number {
  return Date.parse(b.watchedAt) - Date.parse(a.watchedAt) || b.id - a.id;
}

/** Mid-season progress, newest report first (id tie-break). */
function getInProgress(db: AppDb): WatchProgressDTO[] {
  return db
    .select()
    .from(watchProgress)
    .orderBy(desc(watchProgress.updatedAtMs), desc(watchProgress.id))
    .all()
    .map((r) => ({ seriesTitle: r.seriesTitle, season: r.season, watched: r.watched, total: r.total, updatedAt: r.updatedAt }));
}

/** The "To rate" inbox: pending watches, split into live ones and backfill. */
export function getInbox(db: AppDb): WatchInboxDTO {
  const pending = db.select().from(pendingWatches).where(eq(pendingWatches.status, "pending")).all().sort(newestFirst);
  const dtos = toDTOs(db, pending);
  return {
    toRate: dtos.filter((w) => !w.backfill),
    backfill: dtos.filter((w) => w.backfill),
    inProgress: getInProgress(db),
  };
}

/** One watch in any state. `NotFoundError` for an unknown id. */
export function getWatch(db: AppDb, id: number): PendingWatchDTO {
  return toDTOs(db, [getRow(db, id)])[0];
}

// --- intake ------------------------------------------------------------------------------------

/** Delete the posters of watches resolved more than `POSTER_RETENTION_DAYS` ago. Rows stay. */
function prunePosters(db: AppDb, photosDir: string, now: Date): void {
  const cutoff = new Date(now.getTime() - POSTER_RETENTION_DAYS * DAY_MS).toISOString();
  const stale = db
    .select({ id: pendingWatches.id, posterFilename: pendingWatches.posterFilename })
    .from(pendingWatches)
    .where(
      and(
        ne(pendingWatches.status, "pending"),
        isNotNull(pendingWatches.posterFilename),
        lt(pendingWatches.resolvedAt, cutoff),
      ),
    )
    .all();
  for (const { id, posterFilename } of stale) {
    if (posterFilename) removeWatchPoster(photosDir, posterFilename);
    db.update(pendingWatches).set({ posterFilename: null }).where(eq(pendingWatches.id, id)).run();
  }
  if (stale.length > 0) {
    log(db, "info", `Removed the posters of ${stale.length} watch(es) resolved over ${POSTER_RETENTION_DAYS} days ago`, undefined, now);
  }
}

/**
 * Stores one finished movie or season. Insert-or-ignore on `eventKey` first: a known key returns
 * `{ created: false }` with that watch, in whatever state, and does nothing else. Only a new row
 * gets its poster converted (sharp → webp; an undecodable one is dropped), a suggested entity
 * (external id, then title + year, else none) and `alreadyLogged`. Also deletes the poster files
 * of watches resolved more than `POSTER_RETENTION_DAYS` ago. Never sends the push: the route does,
 * after responding.
 *
 * Everything up to and including the insert is synchronous, so two posts of one key can't both
 * insert: the second finds the first's row. Only the poster conversion awaits, after the row exists.
 */
export async function receiveWatch(
  db: AppDb,
  photosDir: string,
  input: WatchEventRequest,
  clock?: WatchClock,
): Promise<{ created: boolean; watch: PendingWatchDTO }> {
  const now = nowOf(clock);
  prunePosters(db, photosDir, now);

  const known = (): { created: false; watch: PendingWatchDTO } | null => {
    const row = db.select().from(pendingWatches).where(eq(pendingWatches.eventKey, input.eventKey)).get();
    if (!row) return null;
    log(db, "info", `Repeat of ${describeWatch(row)} (${row.status}): nothing new stored`, { eventKey: row.eventKey }, now);
    return { created: false, watch: toDTOs(db, [row])[0] };
  };
  const repeat = known();
  if (repeat) return repeat;

  const year = input.year ?? null;
  const suggestion = suggestEntity(db, input.kind, input.title, year, input.externalIds);
  const inserted = db
    .insert(pendingWatches)
    .values({
      eventKey: input.eventKey,
      kind: input.kind,
      title: input.title,
      year,
      season: input.kind === "tv_season" ? (input.season ?? null) : null,
      episodeCount: input.kind === "tv_season" ? (input.episodeCount ?? null) : null,
      externalIds: Object.fromEntries(presentExternalIds(input.externalIds)),
      jellyfinItemId: input.jellyfin?.itemId ?? null,
      jellyfinSeriesId: input.jellyfin?.seriesId ?? null,
      watchedAt: input.watchedAt,
      backfill: input.backfill ?? false,
      // A film: any log. A season: a log of that same season (a show logged without one, or for
      // another season, doesn't count).
      alreadyLogged:
        suggestion != null &&
        (input.kind === "movie"
          ? entityHasLogs(db, suggestion.id)
          : input.season != null && entityHasSeasonLog(db, suggestion.id, input.season)),
      entityId: suggestion?.id ?? null,
      createdAt: now.toISOString(),
    })
    .onConflictDoNothing({ target: pendingWatches.eventKey })
    .returning()
    .get();
  if (!inserted) {
    // Lost a race to an identical post.
    return known() ?? notFoundAfterConflict(input.eventKey);
  }

  if (inserted.kind === "tv_season" && inserted.jellyfinSeriesId && inserted.season != null) {
    // The season is finished: its in-progress row has done its job.
    db.delete(watchProgress)
      .where(and(eq(watchProgress.jellyfinSeriesId, inserted.jellyfinSeriesId), eq(watchProgress.season, inserted.season)))
      .run();
  }

  log(
    db,
    "info",
    `Received ${describeWatch(inserted)}${inserted.backfill ? " from history" : ""}: ${
      suggestion ? `suggests "${suggestion.title}"` : "no match, would be new"
    }`,
    { eventKey: inserted.eventKey, backfill: inserted.backfill, hasPoster: input.poster != null },
    now,
  );

  if (input.poster) {
    const filename = await storeWatchPoster(photosDir, input.poster.base64);
    if (filename) {
      db.update(pendingWatches).set({ posterFilename: filename }).where(eq(pendingWatches.id, inserted.id)).run();
    } else {
      log(db, "warn", `The poster for ${describeWatch(inserted)} couldn't be decoded and was dropped`, undefined, now);
    }
  }
  return { created: true, watch: getWatch(db, inserted.id) };
}

function notFoundAfterConflict(eventKey: string): never {
  throw new Error(`Watch ${eventKey} vanished after a conflict`);
}

// --- resolving ---------------------------------------------------------------------------------

function assertPending(row: WatchRow): void {
  if (row.status !== "pending") throw new ConflictError(`Watch ${row.id} is already ${row.status}`);
}

/**
 * The entity a new watch becomes. A free title is created with the watch's release year. A title
 * an entity of the category already holds is never attached to silently: the film becomes
 * "<title> (<year>)" (which, if it exists too, is the same film). With no year to tell them apart
 * there's nothing to offer, so the user has to pick one or change the title.
 *
 * A show is different: it has no release year to tell two apart, so a season resolved as "new"
 * over an existing show of that title is logged onto that show, and a new show has no year.
 * Films of the same name never count: the check is per category.
 */
function entityForNew(db: AppDb, row: WatchRow, requestedTitle: string | undefined): EntityRow {
  const category = watchCategory(row.kind);
  const title = (requestedTitle ?? row.title).trim();
  if (!title) throw new BadRequestError("Title is required");
  if (category === "tv") return findOrCreateEntity(db, category, title);
  if (!findEntity(db, category, title)) {
    return findOrCreateEntity(db, category, title, { releaseYear: row.year });
  }
  if (row.year == null) {
    throw new BadRequestError(`"${title}" is already in your ${category} list: pick it, or change the title`);
  }
  return findOrCreateEntity(db, category, `${title} (${row.year})`, { releaseYear: row.year });
}

function entityForTarget(db: AppDb, row: WatchRow, target: ResolveWatchRequest["target"]): EntityRow {
  if (target?.type === "entity") {
    const entity = getEntityById(db, target.entityId);
    if (entity.category !== watchCategory(row.kind)) {
      throw new BadRequestError(`Can't log a ${row.kind === "movie" ? "film" : "season"} against a ${entity.category}`);
    }
    return entity;
  }
  if (target?.type === "new") return entityForNew(db, row, target.title);
  // "suggested", or nothing said: the suggestion if it still exists, else a new one.
  const suggested = row.entityId != null ? db.select().from(entities).where(eq(entities.id, row.entityId)).get() : undefined;
  return suggested ?? entityForNew(db, row, undefined);
}

/** The log's date: the local day of `watchedAt`; a season (slice 4) is dated 1 January of that year. */
function logDate(row: WatchRow, timeZone: string): string {
  const { dateISO } = localTime(new Date(row.watchedAt), timeZone);
  return row.kind === "movie" ? dateISO : `${dateISO.slice(0, 4)}-01-01`;
}

/** Map the watch's provider ids onto the chosen entity. An id mapped elsewhere moves (the user wins). */
function saveExternalIds(db: AppDb, row: WatchRow, entity: EntityRow, now: Date): void {
  const category = watchCategory(row.kind);
  for (const [provider, externalId] of presentExternalIds(row.externalIds)) {
    const same = and(
      eq(entityExternalIds.category, category),
      eq(entityExternalIds.provider, provider),
      eq(entityExternalIds.externalId, externalId),
    );
    const existing = db.select().from(entityExternalIds).where(same).get();
    if (!existing) {
      db.insert(entityExternalIds).values({ entityId: entity.id, category, provider, externalId }).run();
    } else if (existing.entityId !== entity.id) {
      const from = db.select().from(entities).where(eq(entities.id, existing.entityId)).get();
      db.update(entityExternalIds).set({ entityId: entity.id }).where(same).run();
      log(db, "info", `Moved ${provider} ${externalId} from "${from?.title ?? existing.entityId}" to "${entity.title}"`, undefined, now);
    }
  }
}

function logWatch(db: AppDb, row: WatchRow, input: ResolveWatchRequest, clock: WatchClock | undefined): { watch: PendingWatchDTO; log: LogDTO } {
  const now = nowOf(clock);
  return db.transaction(() => {
    assertPending(row);
    // createLog checks the rating too, but only after the entity may have been created.
    if (input.rating != null && (!Number.isInteger(input.rating) || input.rating < 1 || input.rating > 5)) {
      throw new BadRequestError("Rating must be an integer between 1 and 5");
    }
    const entity = entityForTarget(db, row, input.target);
    const created = createLog(db, {
      entityId: entity.id,
      rating: input.rating,
      date: logDate(row, zoneOf(clock)),
      notes: null,
      people: [],
      season: row.kind === "tv_season" ? row.season : null,
    });
    saveExternalIds(db, row, entity, now);
    db.update(pendingWatches)
      .set({ status: "logged", entityId: entity.id, logId: created.id, resolvedAt: now.toISOString() })
      .where(eq(pendingWatches.id, row.id))
      .run();
    log(
      db,
      "info",
      `Logged ${describeWatch(row)} on "${entity.title}" (${created.date}${input.rating != null ? `, rated ${input.rating}` : ", unrated"})`,
      { logId: created.id },
      now,
    );
    return { watch: getWatch(db, row.id), log: created };
  });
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
  return logWatch(db, getRow(db, id), input, clock);
}

function markDiscarded(db: AppDb, row: WatchRow, now: Date): void {
  assertPending(row);
  db.update(pendingWatches)
    .set({ status: "discarded", resolvedAt: now.toISOString() })
    .where(eq(pendingWatches.id, row.id))
    .run();
  log(db, "info", `Discarded ${describeWatch(row)}`, undefined, now);
}

/** Marks a pending watch "don't log". `ConflictError` if not pending, `NotFoundError` if unknown. */
export function discardWatch(db: AppDb, id: number, clock?: WatchClock): PendingWatchDTO {
  const row = getRow(db, id);
  markDiscarded(db, row, nowOf(clock));
  return getWatch(db, id);
}

/**
 * Bulk log-unrated or discard (see `BulkWatchRequest`). A watch that can't be handled (not
 * pending, flagged when no ids were named, or one whose title clashes with no year to tell them
 * apart) is skipped, and the rest still go through.
 */
export function bulkWatches(db: AppDb, input: BulkWatchRequest, clock?: WatchClock): BulkWatchResult {
  const now = nowOf(clock);
  const result: BulkWatchResult = { logged: 0, discarded: 0, skipped: 0 };

  const named = input.ids !== undefined;
  if (named && input.ids?.length === 0) return result;
  const selected = named
    ? db.select().from(pendingWatches).where(inArray(pendingWatches.id, input.ids ?? [])).orderBy(asc(pendingWatches.id)).all()
    : db
        .select()
        .from(pendingWatches)
        .where(and(eq(pendingWatches.status, "pending"), eq(pendingWatches.backfill, true)))
        .orderBy(asc(pendingWatches.id))
        .all();
  if (named) result.skipped += new Set(input.ids).size - selected.length; // ids that don't exist

  for (const row of selected) {
    if (row.status !== "pending" || (input.action === "log" && !named && row.alreadyLogged)) {
      result.skipped += 1;
      continue;
    }
    if (input.action === "discard") {
      markDiscarded(db, row, now);
      result.discarded += 1;
      continue;
    }
    try {
      logWatch(db, row, { rating: null }, clock);
      result.logged += 1;
    } catch (err) {
      if (!(err instanceof BadRequestError)) throw err;
      log(db, "warn", `Skipped ${describeWatch(row)} in a bulk log: ${err.message}`, undefined, now);
      result.skipped += 1;
    }
  }
  log(
    db,
    "info",
    `Bulk ${input.action}${named ? ` of ${input.ids?.length ?? 0} named watch(es)` : " of the history"}: ${result.logged} logged, ${result.discarded} discarded, ${result.skipped} skipped`,
    undefined,
    now,
  );
  return result;
}

// --- posters, health and the prompt -------------------------------------------------------------

/** Absolute path of a watch's stored poster, or null (none, undecodable, pruned, or unknown id). */
export function watchPosterPath(db: AppDb, photosDir: string, id: number): string | null {
  const row = db
    .select({ posterFilename: pendingWatches.posterFilename })
    .from(pendingWatches)
    .where(eq(pendingWatches.id, id))
    .get();
  return row?.posterFilename ? watchPosterFile(photosDir, row.posterFilename) : null;
}

/** Keeps the latest plugin report for a token (`POST /api/watches/ping`). */
export function recordPluginReport(db: AppDb, tokenId: number, report: PluginPingRequest, clock?: WatchClock): void {
  const now = nowOf(clock);
  const values = {
    outboxQueued: report.outboxQueued,
    deadLetters: report.deadLetters,
    lastError: report.lastError,
    reportedAt: now.toISOString(),
  };
  // Only a change is logged (watchMonitor), so a steady 15-minute ping stays out of the log.
  const previous = db.select().from(pluginReports).where(eq(pluginReports.tokenId, tokenId)).get() ?? null;
  const token = db.select({ name: deviceTokens.name }).from(deviceTokens).where(eq(deviceTokens.id, tokenId)).get();
  logPluginReportChange(db, token?.name ?? `#${tokenId}`, previous, values, now);
  db.insert(pluginReports)
    .values({ tokenId, ...values })
    .onConflictDoUpdate({ target: pluginReports.tokenId, set: values })
    .run();
}

/**
 * Slice 4: stores the plugin's mid-season progress (`PUT /api/watches/progress`), upserted on the
 * series id + season, never on the title. `watched` of 0 or `>= total` deletes the row, and a
 * report whose `updatedAt` is older than the stored row's is ignored. The inbox lists the rows as
 * `inProgress`, newest first; a `tv_season` intake for that series and season deletes its row.
 */
export function recordProgress(db: AppDb, input: WatchProgressRequest, clock?: WatchClock): void {
  const { seriesId } = input.jellyfin;
  const sameSeason = and(eq(watchProgress.jellyfinSeriesId, seriesId), eq(watchProgress.season, input.season));
  const updatedAtMs = Date.parse(input.updatedAt);
  const label = `"${input.seriesTitle}" S${input.season}`;

  db.transaction(() => {
    const existing = db.select().from(watchProgress).where(sameSeason).get();
    if (existing && updatedAtMs < existing.updatedAtMs) {
      log(db, "info", `Ignored an older progress report for ${label}`, undefined, clock?.now);
      return;
    }
    if (input.watched <= 0 || input.watched >= input.total) {
      if (existing) db.delete(watchProgress).where(sameSeason).run();
      log(db, "info", `Progress for ${label}: ${input.watched} of ${input.total}, nothing left to show`, undefined, clock?.now);
      return;
    }
    const values = {
      seriesTitle: input.seriesTitle,
      watched: input.watched,
      total: input.total,
      externalIds: Object.fromEntries(presentExternalIds(input.externalIds)),
      updatedAt: input.updatedAt,
      updatedAtMs,
    };
    db.insert(watchProgress)
      .values({ jellyfinSeriesId: seriesId, season: input.season, ...values })
      .onConflictDoUpdate({ target: [watchProgress.jellyfinSeriesId, watchProgress.season], set: values })
      .run();
    log(db, "info", `Progress for ${label}: ${input.watched} of ${input.total}`, undefined, clock?.now);
  });
}

/** The latest watch received and each token's latest report, for Settings → Devices. */
export function getWatchHealth(db: AppDb): WatchHealthDTO {
  const latest = db
    .select({ at: sql<string | null>`max(${pendingWatches.createdAt})` })
    .from(pendingWatches)
    .get();
  const reports = db.select().from(pluginReports).orderBy(asc(pluginReports.tokenId)).all();
  return {
    lastWatchAt: latest?.at ?? null,
    reports: reports.map((r) => ({
      tokenId: r.tokenId,
      outboxQueued: r.outboxQueued,
      deadLetters: r.deadLetters,
      lastError: r.lastError,
      reportedAt: r.reportedAt,
    })),
  };
}

/**
 * The phone prompt for a new watch, to every subscribed device (tag `watch:<id>`, TTL
 * `WATCH_PUSH_TTL_SECONDS`, the two `WATCH_NOTIFICATION_ACTIONS`, the poster as image). Never
 * throws and never retries; logs the outcome under `watches`. Returns how many devices accepted.
 */
export async function sendWatchPrompt(db: AppDb, watch: PendingWatchDTO, send: PushSender): Promise<number> {
  const label = describeWatch(watch);
  try {
    const devices = listSubscriptions(db);
    if (devices.length === 0) {
      log(db, "warn", `Prompt for ${label} not sent: no device has notifications turned on`);
      return 0;
    }
    const accepted = await sendToDevices(
      db,
      devices,
      {
        title: watchPromptTitle(watch),
        body: "Tap to rate it",
        url: `/watches/${watch.id}`,
        tag: `watch:${watch.id}`,
        actions: WATCH_NOTIFICATION_ACTIONS,
        ...(watch.posterUrl ? { image: watch.posterUrl } : {}),
        watchId: watch.id,
      },
      WATCH_PUSH_TTL_SECONDS,
      send,
    );
    if (accepted === 0) {
      log(db, "warn", `Prompt for ${label}: none of ${devices.length} device(s) accepted it, not retrying`);
    } else {
      log(db, "info", `Prompt for ${label} sent to ${accepted} of ${devices.length} device(s)`);
    }
    return accepted;
  } catch (err) {
    log(db, "warn", `Prompt for ${label} failed: ${(err as Error)?.message ?? String(err)}`);
    return 0;
  }
}
