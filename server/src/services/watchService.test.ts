import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import { createTestDb } from "../testUtils/testDb.js";
import { DAY_MS, jpegPoster, movieEvent, tempPhotosDir } from "../testUtils/watchFixtures.js";
import {
  bulkWatches,
  discardWatch,
  getInbox,
  getWatch,
  getWatchHealth,
  receiveWatch,
  resolveWatch,
  watchPosterPath,
} from "./watchService.js";
import { findEntity, findOrCreateEntity } from "./entityService.js";
import { createLog, getLogsForEntity } from "./logService.js";
import { listLogs } from "./serverLogService.js";
import { entityExternalIds } from "../db/schema.js";

/**
 * Jellyfin watch logging, through the service's own entry points (docs/jellyfin.md, slice 1).
 * Every call takes an explicit clock, so dates, the 30-day poster window and local midnights are
 * fixed. The time zone is the hub's default, Europe/London.
 */

const LONDON = "Europe/London";
const T0 = new Date("2026-10-01T20:00:00Z");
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

describe("watchService", () => {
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

  const movie = (title: string, releaseYear: number | null = null) =>
    findOrCreateEntity(ctx.db, "movie", title, { releaseYear });
  const logOn = (entityId: number, date = "2020-05-01") =>
    createLog(ctx.db, { entityId, rating: 3, date, notes: null, people: [] });
  const receive = (overrides: Parameters<typeof movieEvent>[0] = {}, now: Date = T0) =>
    receiveWatch(ctx.db, dir, movieEvent(overrides), at(now));

  describe("idempotency", () => {
    it("AC1.4: a key whose watch was resolved 31 days ago is still known, and nothing is created", async () => {
      const event = movieEvent({ title: "Heat", year: 1995 });
      const first = await receiveWatch(ctx.db, dir, event, at(T0));
      expect(first.created).toBe(true);
      resolveWatch(ctx.db, first.watch.id, { rating: 4 }, at(T0));

      const again = await receiveWatch(ctx.db, dir, event, at(new Date(T0.getTime() + 31 * DAY_MS)));

      expect(again.created).toBe(false);
      expect(again.watch.id).toBe(first.watch.id);
      expect(again.watch.status).toBe("logged");
      expect(getLogsForEntity(ctx.db, findEntity(ctx.db, "movie", "Heat")!.id)).toHaveLength(1);
      expect(getInbox(ctx.db).toRate).toHaveLength(0);
    });

    it("AC1.4: a key whose watch was discarded 31 days ago comes back as discarded, not as a new prompt", async () => {
      const event = movieEvent({ title: "Cats", year: 2019 });
      const first = await receiveWatch(ctx.db, dir, event, at(T0));
      discardWatch(ctx.db, first.watch.id, at(T0));

      const again = await receiveWatch(ctx.db, dir, event, at(new Date(T0.getTime() + 31 * DAY_MS)));

      expect(again.created).toBe(false);
      expect(again.watch.status).toBe("discarded");
      expect(getInbox(ctx.db).toRate).toHaveLength(0);
    });
  });

  describe("the suggested entity", () => {
    it("AC1.10: a stored external id wins over the title, even when the titles differ", async () => {
      const handTyped = movie("Dune Pt 2", 2024);
      movie("Dune: Part Two", 2024);
      const first = await receive({ title: "Dune: Part Two", year: 2024, externalIds: { tmdb: "693134" } });
      resolveWatch(ctx.db, first.watch.id, { rating: 5, target: { type: "entity", entityId: handTyped.id } }, at());

      const second = await receive({ title: "Dune: Part Two", year: 2024, externalIds: { tmdb: "693134" } });

      expect(second.watch.entity?.id).toBe(handTyped.id);
    });

    it('AC1.10: "<title> (<year>)" is preferred over a plain "<title>" of another year', async () => {
      movie("Dune", 1984);
      const dune2021 = movie("Dune (2021)", 2021);
      const { watch } = await receive({ title: "Dune", year: 2021 });
      expect(watch.entity?.id).toBe(dune2021.id);
    });

    it('AC1.10: a "<title>" with the same release year is suggested, case and spacing aside', async () => {
      const heat = movie("Heat", 1995);
      const { watch } = await receive({ title: "  heat ", year: 1995 });
      expect(watch.entity).toEqual({ id: heat.id, title: "Heat", releaseYear: 1995 });
    });

    it('AC1.10: a "<title>" with no release year is suggested (OP-1)', async () => {
      const heat = movie("Heat", null);
      const { watch } = await receive({ title: "Heat", year: 1995 });
      expect(watch.entity?.id).toBe(heat.id);
    });

    it('AC1.10: a "<title>" with a different release year is not suggested: the watch is "new"', async () => {
      movie("Dune", 1984);
      const { watch } = await receive({ title: "Dune", year: 2021 });
      expect(watch.entity).toBeNull();
    });

    it("AC1.10: with no match at all the watch is new", async () => {
      const { watch } = await receive({ title: "Arrival", year: 2016, externalIds: { tmdb: "329865" } });
      expect(watch.entity).toBeNull();
    });

    it("AC1.10: an external id stored on a TV entity never matches a movie (TMDB numbers them separately)", async () => {
      // Only tv_season intake (slice 4) maps a show's ids, so the mapping is written directly here.
      const show = findOrCreateEntity(ctx.db, "tv", "Game of Thrones");
      ctx.db.insert(entityExternalIds).values({ entityId: show.id, category: "tv", provider: "tmdb", externalId: "1399" }).run();

      const { watch } = await receive({ title: "Unrelated Film", year: 2011, externalIds: { tmdb: "1399" } });

      expect(watch.entity).toBeNull();
    });

    it("AC1.10: an entity of another category with the same title is never suggested for a movie", async () => {
      findOrCreateEntity(ctx.db, "tv", "Fargo");
      findOrCreateEntity(ctx.db, "book", "Fargo");
      const { watch } = await receive({ title: "Fargo", year: 1996 });
      expect(watch.entity).toBeNull();
    });
  });

  describe("already logged", () => {
    it("AC1.11: a movie whose suggested entity has a log is flagged, and can still be logged", async () => {
      const heat = movie("Heat", 1995);
      logOn(heat.id);

      const { watch } = await receive({ title: "Heat", year: 1995 });
      expect(watch.alreadyLogged).toBe(true);

      const { watch: resolved } = resolveWatch(ctx.db, watch.id, { rating: 5 }, at());
      expect(resolved.status).toBe("logged");
      expect(getLogsForEntity(ctx.db, heat.id)).toHaveLength(2);
    });

    it("AC1.11: a suggested entity with no log, or no suggestion, isn't flagged", async () => {
      movie("Heat", 1995);
      expect((await receive({ title: "Heat", year: 1995 })).watch.alreadyLogged).toBe(false);
      expect((await receive({ title: "Arrival", year: 2016 })).watch.alreadyLogged).toBe(false);
    });
  });

  describe("the log's date", () => {
    it.each([
      ["2026-07-14T23:30:00Z", "2026-07-15", "late evening UTC is the next day in BST"],
      ["2026-12-14T23:30:00Z", "2026-12-14", "the same day in GMT"],
      ["2026-12-31T23:59:59Z", "2026-12-31", "New Year's Eve, a second before midnight"],
      ["2027-01-01T00:30:00+01:00", "2026-12-31", "an offset timestamp converted to London time"],
    ])("AC1.13: watched at %s is logged on %s (%s)", async (watchedAt, date) => {
      const { watch } = await receive({ title: "Heat", year: 1995, watchedAt });
      const { log } = resolveWatch(ctx.db, watch.id, { rating: null }, at());
      expect(log.date).toBe(date);
    });
  });

  describe("resolving as new", () => {
    it("AC1.14: with no clash, creates the film with its release year and logs it", async () => {
      const { watch } = await receive({ title: "Arrival", year: 2016 });
      const { log, watch: resolved } = resolveWatch(ctx.db, watch.id, { rating: 4, target: { type: "new" } }, at());

      const arrival = findEntity(ctx.db, "movie", "Arrival");
      expect(arrival).toMatchObject({ title: "Arrival", releaseYear: 2016 });
      expect(log.entityId).toBe(arrival!.id);
      expect(resolved.entity?.id).toBe(arrival!.id);
    });

    it("AC1.14: with no target and nothing suggested, the film is created as new", async () => {
      const { watch } = await receive({ title: "Arrival", year: 2016 });
      const { log } = resolveWatch(ctx.db, watch.id, { rating: null }, at());
      expect(log.entityId).toBe(findEntity(ctx.db, "movie", "Arrival")!.id);
    });

    it('AC1.14: a clashing title is created as "<title> (<year>)" and never attaches to the existing film', async () => {
      const dune1984 = movie("Dune", 1984);
      logOn(dune1984.id);
      const { watch } = await receive({ title: "Dune", year: 2021 });

      const { log } = resolveWatch(ctx.db, watch.id, { rating: 4, target: { type: "new" } }, at());

      const dune2021 = findEntity(ctx.db, "movie", "Dune (2021)");
      expect(dune2021).toMatchObject({ title: "Dune (2021)", releaseYear: 2021 });
      expect(log.entityId).toBe(dune2021!.id);
      expect(getLogsForEntity(ctx.db, dune1984.id)).toHaveLength(1);
    });

    it('AC1.14: when "<title> (<year>)" exists too, it is the same film and gets the log', async () => {
      const dune1984 = movie("Dune", 1984);
      const dune2021 = movie("Dune (2021)", 2021);
      const { watch } = await receive({ title: "Dune", year: 2021 });

      const { log } = resolveWatch(ctx.db, watch.id, { rating: 4, target: { type: "new" } }, at());

      expect(log.entityId).toBe(dune2021.id);
      expect(getLogsForEntity(ctx.db, dune1984.id)).toHaveLength(0);
    });

    it("AC1.14: an edited title follows the same rule", async () => {
      const original = movie("Blade Runner", 1982);
      const { watch } = await receive({ title: "Blade Runner 2049", year: 2017 });

      const { log } = resolveWatch(
        ctx.db,
        watch.id,
        { rating: 5, target: { type: "new", title: "Blade Runner" } },
        at(),
      );

      expect(log.entityId).toBe(findEntity(ctx.db, "movie", "Blade Runner (2017)")!.id);
      expect(getLogsForEntity(ctx.db, original.id)).toHaveLength(0);
    });

    it("AC1.14: a TV show with the same title isn't a clash", async () => {
      findOrCreateEntity(ctx.db, "tv", "Fargo");
      const { watch } = await receive({ title: "Fargo", year: 1996 });

      const { log } = resolveWatch(ctx.db, watch.id, { rating: 4, target: { type: "new" } }, at());

      expect(log.entityId).toBe(findEntity(ctx.db, "movie", "Fargo")!.id);
      expect(findEntity(ctx.db, "movie", "Fargo (1996)")).toBeUndefined();
    });

    it("AC1.14: a clash when the watch has no year is a 400 and changes nothing (OP-2)", async () => {
      const dune = movie("Dune", 1984);
      const { watch } = await receive({ title: "Dune", year: null });

      expect(thrown(() => resolveWatch(ctx.db, watch.id, { rating: 3, target: { type: "new" } }, at())).statusCode).toBe(400);

      expect(getWatch(ctx.db, watch.id).status).toBe("pending");
      expect(getLogsForEntity(ctx.db, dune.id)).toHaveLength(0);
    });
  });

  describe("external ids", () => {
    it("AC1.15: after a resolve, a watch carrying any of the same ids suggests the chosen film", async () => {
      const first = await receive({ title: "The Thing", year: 1982, externalIds: { tmdb: "1091", imdb: "tt0084787" } });
      const { log } = resolveWatch(ctx.db, first.watch.id, { rating: 5, target: { type: "new" } }, at());

      const second = await receive({ title: "John Carpenter's The Thing", year: 1982, externalIds: { imdb: "tt0084787" } });

      expect(second.watch.entity?.id).toBe(log.entityId);
    });

    it("AC1.15: logging an id mapped to one film against another moves the mapping, and says so in the log", async () => {
      const a = movie("Old Boy", 2003);
      const b = movie("Oldboy", 2003);
      const first = await receive({ title: "Oldeuboi", year: 2003, externalIds: { tmdb: "670" } });
      resolveWatch(ctx.db, first.watch.id, { rating: 4, target: { type: "entity", entityId: a.id } }, at());
      const second = await receive({ title: "Oldeuboi", year: 2003, externalIds: { tmdb: "670" } });
      expect(second.watch.entity?.id).toBe(a.id);

      const { log } = resolveWatch(ctx.db, second.watch.id, { rating: 5, target: { type: "entity", entityId: b.id } }, at());
      expect(log.entityId).toBe(b.id);

      const third = await receive({ title: "Oldeuboi", year: 2003, externalIds: { tmdb: "670" } });
      expect(third.watch.entity?.id).toBe(b.id);

      const moves = listLogs(ctx.db, { source: "watches" }).filter((e) => {
        const text = JSON.stringify(e);
        return text.includes("670") && text.includes("Old Boy") && text.includes("Oldboy");
      });
      expect(moves.length).toBeGreaterThan(0);
    });
  });

  describe("bulk actions for backfill", () => {
    async function backfillSetup() {
      const heat = movie("Heat", 1995);
      logOn(heat.id);
      const flagged = (await receive({ title: "Heat", year: 1995, backfill: true })).watch;
      const a = (await receive({ title: "Arrival", year: 2016, backfill: true })).watch;
      const b = (await receive({ title: "Sicario", year: 2015, backfill: true })).watch;
      const live = (await receive({ title: "Prisoners", year: 2013 })).watch;
      return { heat, flagged, a, b, live };
    }

    it("AC1.17: bulk log without ids logs every backfill watch unrated and skips the already-logged ones", async () => {
      const { heat, flagged, live } = await backfillSetup();

      const result = bulkWatches(ctx.db, { action: "log" }, at());

      expect(result).toEqual({ logged: 2, discarded: 0, skipped: 1 });
      const inbox = getInbox(ctx.db);
      expect(inbox.backfill.map((w) => w.id)).toEqual([flagged.id]);
      expect(inbox.toRate.map((w) => w.id)).toEqual([live.id]);
      expect(getLogsForEntity(ctx.db, heat.id)).toHaveLength(1);
      const arrivalLogs = getLogsForEntity(ctx.db, findEntity(ctx.db, "movie", "Arrival")!.id);
      expect(arrivalLogs).toHaveLength(1);
      expect(arrivalLogs[0].rating).toBeNull();
    });

    it("AC1.17: bulk log with ids logs exactly those, flagged ones included", async () => {
      const { heat, flagged, a, b } = await backfillSetup();

      const result = bulkWatches(ctx.db, { action: "log", ids: [flagged.id, a.id] }, at());

      expect(result).toEqual({ logged: 2, discarded: 0, skipped: 0 });
      expect(getLogsForEntity(ctx.db, heat.id)).toHaveLength(2);
      expect(getInbox(ctx.db).backfill.map((w) => w.id)).toEqual([b.id]);
    });

    it("AC1.17: bulk discard without ids discards the backfill and leaves the live watches", async () => {
      const { live } = await backfillSetup();

      const result = bulkWatches(ctx.db, { action: "discard" }, at());

      expect(result).toEqual({ logged: 0, discarded: 3, skipped: 0 });
      const inbox = getInbox(ctx.db);
      expect(inbox.backfill).toEqual([]);
      expect(inbox.toRate.map((w) => w.id)).toEqual([live.id]);
      expect(findEntity(ctx.db, "movie", "Arrival")).toBeUndefined();
    });

    it("AC1.17: ids that are no longer pending are counted as skipped", async () => {
      const { a, b } = await backfillSetup();
      discardWatch(ctx.db, a.id, at());

      const result = bulkWatches(ctx.db, { action: "log", ids: [a.id, b.id] }, at());

      expect(result).toEqual({ logged: 1, discarded: 0, skipped: 1 });
      expect(getWatch(ctx.db, a.id).status).toBe("discarded");
    });
  });

  describe("plugin health", () => {
    it("AC1.22: lastWatchAt is when the latest watch was received, not the first", async () => {
      expect(getWatchHealth(ctx.db).lastWatchAt).toBeNull();
      const first = new Date("2026-12-01T20:00:00Z");
      const latest = new Date("2026-12-03T21:15:00Z");
      await receive({}, first);
      await receive({}, latest);
      expect(getWatchHealth(ctx.db).lastWatchAt).toBe(latest.toISOString());
    });

    it("AC1.22: a repeat of an old key doesn't count as a new watch received", async () => {
      const event = movieEvent();
      const first = new Date("2026-12-01T20:00:00Z");
      await receiveWatch(ctx.db, dir, event, at(first));
      await receiveWatch(ctx.db, dir, event, at(new Date("2026-12-05T20:00:00Z")));
      expect(getWatchHealth(ctx.db).lastWatchAt).toBe(first.toISOString());
    });
  });

  describe("poster retention", () => {
    it("AC1.21: posters of watches resolved over 30 days ago are deleted on intake; the rows stay", async () => {
      const poster = await jpegPoster();
      const old = (await receive({ title: "Heat", year: 1995, poster }, T0)).watch;
      resolveWatch(ctx.db, old.id, { rating: 4 }, at(T0));
      const recent = (await receive({ title: "Arrival", year: 2016, poster }, T0)).watch;
      resolveWatch(ctx.db, recent.id, { rating: 4 }, at(new Date(T0.getTime() + 2 * DAY_MS)));
      const oldFile = watchPosterPath(ctx.db, dir, old.id);
      expect(oldFile).not.toBeNull();
      expect(fs.existsSync(oldFile!)).toBe(true);

      await receive({ title: "Sicario", year: 2015 }, new Date(T0.getTime() + 31 * DAY_MS));

      expect(watchPosterPath(ctx.db, dir, old.id)).toBeNull();
      expect(fs.existsSync(oldFile!)).toBe(false);
      expect(getWatch(ctx.db, old.id)).toMatchObject({ status: "logged", posterUrl: null });
      const recentFile = watchPosterPath(ctx.db, dir, recent.id);
      expect(recentFile).not.toBeNull();
      expect(fs.existsSync(recentFile!)).toBe(true);
      expect(getWatch(ctx.db, recent.id).posterUrl).toBe(`/api/watches/${recent.id}/poster`);
    });

    it("AC1.21: a pending watch keeps its poster however old it is", async () => {
      const pending = (await receive({ title: "Heat", year: 1995, poster: await jpegPoster() }, T0)).watch;

      await receive({ title: "Sicario", year: 2015 }, new Date(T0.getTime() + 90 * DAY_MS));

      expect(watchPosterPath(ctx.db, dir, pending.id)).not.toBeNull();
    });
  });
});
