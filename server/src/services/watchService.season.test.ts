import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import { createTestDb } from "../testUtils/testDb.js";
import { movieEvent, progressReport, seasonEvent, tempPhotosDir } from "../testUtils/watchFixtures.js";
import { getInbox, receiveWatch, recordProgress, resolveWatch } from "./watchService.js";
import { findEntity, findOrCreateEntity } from "./entityService.js";
import { createLog, getLogsForEntity } from "./logService.js";

/**
 * Slice 4 (jellyfin-watch-logging): TV seasons and mid-season progress, through the service's own
 * entry points with an explicit clock (docs/jellyfin.md). AC4.5 matching and "already logged",
 * AC4.6 resolving a season, AC4.7 progress.
 */

const LONDON = "Europe/London";
const T0 = new Date("2026-12-16T09:00:00Z");
const at = (date: Date = T0) => ({ now: date, timeZone: LONDON });

/** The error a call throws, so its status can be checked. */
function thrown(fn: () => unknown): { statusCode?: number } {
  try {
    fn();
  } catch (err) {
    return err as { statusCode?: number };
  }
  throw new Error("expected the call to throw");
}

describe("watchService: TV seasons", () => {
  let ctx: ReturnType<typeof createTestDb>;
  let dir: string;

  beforeEach(() => {
    ctx = createTestDb();
    dir = tempPhotosDir();
  });

  afterEach(() => {
    ctx.cleanup();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const show = (title: string) => findOrCreateEntity(ctx.db, "tv", title);
  const film = (title: string, releaseYear: number | null = null) =>
    findOrCreateEntity(ctx.db, "movie", title, { releaseYear });
  const logOn = (entityId: number, season?: number | null) =>
    createLog(ctx.db, { entityId, rating: 3, date: "2024-01-01", notes: null, people: [], season });
  const receive = (overrides: Parameters<typeof seasonEvent>[0] = {}, now: Date = T0) =>
    receiveWatch(ctx.db, dir, seasonEvent(overrides), at(now));

  describe("intake and the suggestion", () => {
    it("AC4.5: a season is stored pending with its series title, season and episode count", async () => {
      const { created, watch } = await receive({ title: "Severance", season: 2, episodeCount: 10 });
      expect(created).toBe(true);
      expect(watch).toMatchObject({ kind: "tv_season", title: "Severance", season: 2, episodeCount: 10, status: "pending" });
      expect(getInbox(ctx.db).toRate.map((w) => w.id)).toEqual([watch.id]);
    });

    it("AC4.5: a TV show with the series title is suggested; a film of that name isn't", async () => {
      film("Severance", 2006);
      const severance = show("Severance");

      const { watch } = await receive({ title: "Severance" });
      expect(watch.entity?.id).toBe(severance.id);
    });

    it("AC4.5: with only a film of that name, the season is \"new\"", async () => {
      film("Severance", 2006);
      const { watch } = await receive({ title: "Severance" });
      expect(watch.entity).toBeNull();
    });

    it("AC4.5: the series' external ids, saved by a resolve, suggest that show next time even under another title", async () => {
      const us = show("Severance (US)");
      const { watch: first } = await receive({ title: "Severance", season: 1, externalIds: { tmdb: "95396", tvdb: "371980" } });
      resolveWatch(ctx.db, first.id, { rating: 4, target: { type: "entity", entityId: us.id } }, at());

      const { watch: next } = await receive({ title: "Severance", season: 2, externalIds: { tmdb: "95396" } });
      expect(next.entity?.id).toBe(us.id);
    });

    it("AC4.5: a film's stored external id never matches a season", async () => {
      const heat = film("Heat", 1995);
      // A film watch resolved to Heat stores its tmdb id on the film.
      const { watch: filmWatch } = await receiveWatch(ctx.db, dir, movieEvent({ title: "Heat", year: 1995, externalIds: { tmdb: "949" } }), at());
      resolveWatch(ctx.db, filmWatch.id, { rating: null, target: { type: "entity", entityId: heat.id } }, at());

      const { watch } = await receive({ title: "Some Show", externalIds: { tmdb: "949" } });
      expect(watch.entity).toBeNull();
    });

    it("AC4.5: \"already logged\" only when the show has a log with that season", async () => {
      const severance = show("Severance");
      logOn(severance.id, 1);
      logOn(severance.id, null);

      expect((await receive({ title: "Severance", season: 1 })).watch.alreadyLogged).toBe(true);
      expect((await receive({ title: "Severance", season: 2 })).watch.alreadyLogged).toBe(false);
    });
  });

  describe("resolving a season", () => {
    it("AC4.6: logs a TV entry with the season, on the suggested show", async () => {
      const severance = show("Severance");
      const { watch } = await receive({ title: "Severance", season: 2 });

      const { log, watch: resolved } = resolveWatch(ctx.db, watch.id, { rating: 5 }, at());

      expect(log).toMatchObject({ entityId: severance.id, rating: 5, season: 2 });
      expect(resolved).toMatchObject({ status: "logged", logId: log.id });
      expect(getLogsForEntity(ctx.db, severance.id).map((l) => l.season)).toEqual([2]);
    });

    it.each([
      ["2026-12-31T23:30:00Z", "2026-01-01", "late on New Year's Eve in London is still that year"],
      ["2026-12-31T23:30:00-01:00", "2027-01-01", "an offset time already in the new year in London"],
      ["2026-07-15T23:30:00Z", "2026-01-01", "a summer night"],
    ])("AC4.6: watched at %s is logged as %s (%s)", async (watchedAt, date) => {
      const { watch } = await receive({ title: "Severance", season: 2, watchedAt });
      const { log } = resolveWatch(ctx.db, watch.id, { rating: null }, at());
      expect(log.date).toBe(date);
    });

    it("AC4.6: resolving as new creates the show under the series title, with no year added", async () => {
      film("Severance", 2006);
      const { watch } = await receive({ title: "Severance", year: 2022, season: 2 });

      const { log } = resolveWatch(ctx.db, watch.id, { rating: 4, target: { type: "new" } }, at());

      const created = findEntity(ctx.db, "tv", "Severance");
      expect(created).toBeDefined();
      expect(log).toMatchObject({ entityId: created!.id, season: 2 });
      expect(findEntity(ctx.db, "tv", "Severance (2022)")).toBeUndefined();
    });

    // Open point 1 in slice-4.md: what "new" does when the show exists. Either outcome passes here;
    // what's pinned is that TV never gets the films' "<title> (<year>)" copy.
    it("AC4.6: resolving as new when the show exists never makes a \"(year)\" copy of it", async () => {
      const severance = show("Severance");
      logOn(severance.id, 1);
      const { watch } = await receive({ title: "Severance", year: 2022, season: 2 });

      let loggedOn: number | null = null;
      try {
        loggedOn = resolveWatch(ctx.db, watch.id, { rating: null, target: { type: "new" } }, at()).log.entityId;
      } catch (err) {
        expect((err as { statusCode?: number }).statusCode).toBe(400);
      }

      expect(findEntity(ctx.db, "tv", "Severance (2022)")).toBeUndefined();
      if (loggedOn != null) {
        expect(loggedOn).toBe(severance.id);
        expect(getLogsForEntity(ctx.db, severance.id).map((l) => l.season).sort()).toEqual([1, 2]);
      } else {
        expect(getInbox(ctx.db).toRate.map((w) => w.id)).toEqual([watch.id]);
      }
    });

    it("AC4.6: an edited title for a new show is used as given", async () => {
      const { watch } = await receive({ title: "Severance", season: 2 });
      const { log } = resolveWatch(ctx.db, watch.id, { rating: null, target: { type: "new", title: "Severance (Apple TV)" } }, at());
      expect(log.entityId).toBe(findEntity(ctx.db, "tv", "Severance (Apple TV)")?.id);
    });

    it("AC4.6: a season can't be logged against a film; that's a 400 and changes nothing", async () => {
      const heat = film("Heat", 1995);
      const { watch } = await receive({ title: "Severance", season: 2 });

      expect(thrown(() => resolveWatch(ctx.db, watch.id, { rating: 3, target: { type: "entity", entityId: heat.id } }, at())).statusCode).toBe(400);
      expect(getLogsForEntity(ctx.db, heat.id)).toEqual([]);
      expect(getInbox(ctx.db).toRate.map((w) => w.id)).toEqual([watch.id]);
    });
  });

  describe("mid-season progress", () => {
    const SERIES = "f0e1d2c3b4a5968778695a4b3c2d1e0f";

    it("AC4.7: a report shows in the inbox's inProgress with its series, season, watched and total", () => {
      recordProgress(ctx.db, progressReport({ jellyfin: { seriesId: SERIES }, seriesTitle: "Severance", season: 2, watched: 4, total: 10 }));
      const [row, ...rest] = getInbox(ctx.db).inProgress;
      expect(rest).toEqual([]);
      expect(row).toMatchObject({ seriesTitle: "Severance", season: 2, watched: 4, total: 10 });
      expect(Date.parse(row.updatedAt)).toBe(Date.parse("2026-12-15T22:41:07Z"));
    });

    it("AC4.7: rows are newest first; each series and season is its own row", () => {
      recordProgress(ctx.db, progressReport({ jellyfin: { seriesId: SERIES }, season: 1, watched: 2, total: 9, updatedAt: "2026-12-01T20:00:00Z" }));
      recordProgress(ctx.db, progressReport({ jellyfin: { seriesId: "a".repeat(32) }, seriesTitle: "Andor", season: 1, watched: 3, total: 12, updatedAt: "2026-12-10T20:00:00Z" }));
      recordProgress(ctx.db, progressReport({ jellyfin: { seriesId: SERIES }, season: 2, watched: 1, total: 10, updatedAt: "2026-12-05T20:00:00Z" }));

      expect(getInbox(ctx.db).inProgress.map((p) => [p.seriesTitle, p.season])).toEqual([
        ["Andor", 1],
        ["Severance", 2],
        ["Severance", 1],
      ]);
    });

    it("AC4.7: a later report for the same series id and season replaces it, even under another title", () => {
      recordProgress(ctx.db, progressReport({ jellyfin: { seriesId: SERIES }, seriesTitle: "Severance", watched: 4, updatedAt: "2026-12-15T20:00:00Z" }));
      recordProgress(ctx.db, progressReport({ jellyfin: { seriesId: SERIES }, seriesTitle: "Severance (US)", watched: 5, updatedAt: "2026-12-15T21:00:00Z" }));

      const [row, ...rest] = getInbox(ctx.db).inProgress;
      expect(rest).toEqual([]);
      expect(row).toMatchObject({ seriesTitle: "Severance (US)", season: 2, watched: 5, total: 10 });
      expect(Date.parse(row.updatedAt)).toBe(Date.parse("2026-12-15T21:00:00Z"));
    });

    it("AC4.7: a series with the same title but another id is a different row", () => {
      recordProgress(ctx.db, progressReport({ jellyfin: { seriesId: SERIES }, seriesTitle: "The Office", watched: 4 }));
      recordProgress(ctx.db, progressReport({ jellyfin: { seriesId: "b".repeat(32) }, seriesTitle: "The Office", watched: 7 }));
      expect(getInbox(ctx.db).inProgress.map((p) => p.watched).sort()).toEqual([4, 7]);
    });

    it("AC4.7: a report older than the stored one is ignored", () => {
      recordProgress(ctx.db, progressReport({ jellyfin: { seriesId: SERIES }, watched: 5, updatedAt: "2026-12-15T21:00:00Z" }));
      recordProgress(ctx.db, progressReport({ jellyfin: { seriesId: SERIES }, watched: 3, updatedAt: "2026-12-15T20:00:00Z" }));
      expect(getInbox(ctx.db).inProgress.map((p) => p.watched)).toEqual([5]);
    });

    it.each([
      ["watched 0", 0],
      ["watched equal to total", 10],
      ["watched over total", 11],
    ])("AC4.7: %s removes the row", (_name, watched) => {
      recordProgress(ctx.db, progressReport({ jellyfin: { seriesId: SERIES }, watched: 4, total: 10, updatedAt: "2026-12-15T20:00:00Z" }));
      recordProgress(ctx.db, progressReport({ jellyfin: { seriesId: SERIES }, watched, total: 10, updatedAt: "2026-12-15T21:00:00Z" }));
      expect(getInbox(ctx.db).inProgress).toEqual([]);
    });

    it("AC4.7: a finished season (tv_season intake) for that series and season removes its row, and only that one", async () => {
      recordProgress(ctx.db, progressReport({ jellyfin: { seriesId: SERIES }, season: 2, watched: 9, total: 10 }));
      recordProgress(ctx.db, progressReport({ jellyfin: { seriesId: SERIES }, season: 3, watched: 1, total: 10 }));

      await receive({ seriesId: SERIES, title: "Severance", season: 2 });

      expect(getInbox(ctx.db).inProgress.map((p) => p.season)).toEqual([3]);
    });
  });
});
