import { and, count, eq } from "drizzle-orm";
import type { Category, WatchExternalIds, WatchKind } from "@logger/shared";
import type { AppDb } from "../db/client.js";
import { entities, entityExternalIds, logs } from "../db/schema.js";
import { findEntity } from "./entityService.js";

/** What kind of entity a watch belongs to: a film is a `movie`, a season belongs to its `tv` show. */
export function watchCategory(kind: WatchKind): Category {
  return kind === "movie" ? "movie" : "tv";
}

export const EXTERNAL_ID_PROVIDERS = ["tmdb", "imdb", "tvdb"] as const;
export type ExternalIdProvider = (typeof EXTERNAL_ID_PROVIDERS)[number];
type EntityRow = typeof entities.$inferSelect;

/** The provider ids a watch carries, without the empty ones. */
export function presentExternalIds(ids: WatchExternalIds | null | undefined): [ExternalIdProvider, string][] {
  const found: [ExternalIdProvider, string][] = [];
  for (const provider of EXTERNAL_ID_PROVIDERS) {
    const value = ids?.[provider]?.trim();
    if (value) found.push([provider, value]);
  }
  return found;
}

/**
 * The entity a new watch most likely is, first hit winning:
 * 1. one the user already mapped one of its provider ids to (same category);
 * 2. a film titled "<title> (<year>)";
 * 3. an entity titled "<title>" whose release year is the watch's year or unknown (a TV show has
 *    no year to compare, so its title alone matches).
 * Null means "new".
 */
export function suggestEntity(
  db: AppDb,
  kind: WatchKind,
  title: string,
  year: number | null,
  externalIds: WatchExternalIds | null | undefined,
): EntityRow | null {
  const category = watchCategory(kind);

  for (const [provider, externalId] of presentExternalIds(externalIds)) {
    const hit = db
      .select({ entity: entities })
      .from(entityExternalIds)
      .innerJoin(entities, eq(entities.id, entityExternalIds.entityId))
      .where(
        and(
          eq(entityExternalIds.category, category),
          eq(entityExternalIds.provider, provider),
          eq(entityExternalIds.externalId, externalId),
        ),
      )
      .get();
    if (hit) return hit.entity;
  }

  if (category === "tv") return findEntity(db, category, title) ?? null;

  if (year != null) {
    const withYear = findEntity(db, category, `${title} (${year})`);
    if (withYear) return withYear;
  }
  const plain = findEntity(db, category, title);
  if (plain && (plain.releaseYear == null || plain.releaseYear === year)) return plain;
  return null;
}

/** Whether the show has a log of that season, so a season's inbox row can say "Already logged". */
export function entityHasSeasonLog(db: AppDb, entityId: number, season: number): boolean {
  const row = db
    .select({ n: count() })
    .from(logs)
    .where(and(eq(logs.entityId, entityId), eq(logs.season, season)))
    .get();
  return (row?.n ?? 0) > 0;
}

/** Whether the entity has any log already, so the inbox can say "Already logged". */
export function entityHasLogs(db: AppDb, entityId: number): boolean {
  const row = db.select({ n: count() }).from(logs).where(eq(logs.entityId, entityId)).get();
  return (row?.n ?? 0) > 0;
}
