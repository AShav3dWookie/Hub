import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import { entityExternalIds } from "../db/schema.js";
import type { PushSender } from "../lib/webPush.js";
import { createTestDb } from "../testUtils/testDb.js";
import { jpegPoster, movieEvent, tempPhotosDir } from "../testUtils/watchFixtures.js";
import {
  bulkWatches,
  getWatch,
  getWatchHealth,
  receiveWatch,
  recordPluginReport,
  resolveWatch,
  sendWatchPrompt,
  watchPosterPath,
} from "./watchService.js";
import { findEntity, findOrCreateEntity } from "./entityService.js";
import { getLogsForEntity } from "./logService.js";
import { upsertSubscription } from "./pushSubscriptionsService.js";
import { listLogs } from "./serverLogService.js";
import { createDeviceToken, revokeDeviceToken } from "./deviceTokensService.js";

/**
 * Edges of the watch service the acceptance tests don't walk: the prompt's failure paths, bulk's
 * odd inputs, and what the health view and poster lookup say when there's nothing to say.
 */

const clock = { now: new Date("2026-10-01T20:00:00Z"), timeZone: "Europe/London" };

describe("watchService edges", () => {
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

  const receive = (overrides: Parameters<typeof movieEvent>[0] = {}) =>
    receiveWatch(ctx.db, dir, movieEvent(overrides), clock);
  const warnings = () => listLogs(ctx.db, { source: "watches" }).filter((e) => e.level === "warn");

  describe("the phone prompt", () => {
    it("with nobody subscribed sends nothing and says so in the log", async () => {
      const { watch } = await receive();
      const send = vi.fn(async () => "ok" as const);

      expect(await sendWatchPrompt(ctx.db, watch, send)).toBe(0);

      expect(send).not.toHaveBeenCalled();
      expect(warnings().map((e) => e.message)).toEqual([expect.stringContaining("no device")]);
    });

    it("sends the watch's id and a body for the service worker, and asks once even when the push fails", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout"] });
      try {
        const { watch } = await receive({ title: "Heat", year: 1995 });
        upsertSubscription(ctx.db, { endpoint: "https://push.example/1", p256dh: "k", auth: "a" });
        const send = vi.fn<PushSender>(async () => "failed");

        await sendWatchPrompt(ctx.db, watch, send);
        await vi.advanceTimersByTimeAsync(60_000);

        expect(send).toHaveBeenCalledTimes(1);
        expect(send.mock.calls[0][1]).toMatchObject({ watchId: watch.id, body: "Tap to rate it" });
      } finally {
        vi.useRealTimers();
      }
    });

    it("never throws when the sender does, and logs it as a warning", async () => {
      const { watch } = await receive();
      upsertSubscription(ctx.db, { endpoint: "https://push.example/1", p256dh: "k", auth: "a" });
      const send = vi.fn(async () => {
        throw new Error("socket hang up");
      });

      expect(await sendWatchPrompt(ctx.db, watch, send)).toBe(0);

      expect(warnings().map((e) => e.message)).toEqual([expect.stringContaining("socket hang up")]);
    });
  });

  describe("the suggested entity", () => {
    it("never takes an external id mapped to a TV show for a film with the same number", async () => {
      const show = findOrCreateEntity(ctx.db, "tv", "Game of Thrones");
      ctx.db.insert(entityExternalIds).values({ entityId: show.id, category: "tv", provider: "tmdb", externalId: "1399" }).run();

      const { watch } = await receive({ title: "Some Film", year: 2001, externalIds: { tmdb: "1399" } });

      expect(watch.entity).toBeNull();
    });
  });

  describe("resolving", () => {
    it("refuses a rating outside 1-5 before it creates anything", async () => {
      const { watch } = await receive({ title: "Arrival", year: 2016 });
      expect(() => resolveWatch(ctx.db, watch.id, { rating: 9, target: { type: "new" } }, clock)).toThrow(/Rating/);
      expect(findEntity(ctx.db, "movie", "Arrival")).toBeUndefined();
      expect(getWatch(ctx.db, watch.id).status).toBe("pending");
    });

    it("falls back to a new film when the suggested one was deleted since", async () => {
      const heat = findOrCreateEntity(ctx.db, "movie", "Heat", { releaseYear: 1995 });
      const { watch } = await receive({ title: "Heat", year: 1995 });
      expect(watch.entity?.id).toBe(heat.id);
      const { entities } = await import("../db/schema.js");
      const { eq } = await import("drizzle-orm");
      ctx.db.delete(entities).where(eq(entities.id, heat.id)).run();

      const { log } = resolveWatch(ctx.db, watch.id, { rating: 4, target: { type: "suggested" } }, clock);

      expect(log.entityId).not.toBe(heat.id);
      expect(findEntity(ctx.db, "movie", "Heat")).toMatchObject({ id: log.entityId, releaseYear: 1995 });
    });

    it("refuses a blank edited title", async () => {
      const { watch } = await receive();
      expect(() => resolveWatch(ctx.db, watch.id, { rating: 3, target: { type: "new", title: "  " } }, clock)).toThrow(/Title/);
    });
  });

  describe("bulk", () => {
    it("with an empty list of ids does nothing", async () => {
      await receive({ backfill: true });
      expect(bulkWatches(ctx.db, { action: "discard", ids: [] }, clock)).toEqual({ logged: 0, discarded: 0, skipped: 0 });
    });

    it("counts ids that don't exist as skipped", async () => {
      const { watch } = await receive({ backfill: true });
      const result = bulkWatches(ctx.db, { action: "discard", ids: [watch.id, 9999, 9999] }, clock);
      expect(result).toEqual({ logged: 0, discarded: 1, skipped: 1 });
    });

    it("skips a film whose title clashes with no year to tell them apart, and still logs the rest", async () => {
      const dune = findOrCreateEntity(ctx.db, "movie", "Dune", { releaseYear: 1984 });
      const clash = (await receive({ title: "Dune", year: null, backfill: true })).watch;
      const fine = (await receive({ title: "Arrival", year: 2016, backfill: true })).watch;

      const result = bulkWatches(ctx.db, { action: "log" }, clock);

      expect(result).toEqual({ logged: 1, discarded: 0, skipped: 1 });
      expect(getWatch(ctx.db, clash.id).status).toBe("pending");
      expect(getWatch(ctx.db, fine.id).status).toBe("logged");
      expect(getLogsForEntity(ctx.db, dune.id)).toHaveLength(0);
      expect(warnings().length).toBeGreaterThan(0);
    });
  });

  describe("posters", () => {
    it("is null for an unknown watch, and a webp of its own otherwise", async () => {
      expect(watchPosterPath(ctx.db, dir, 404)).toBeNull();
      const { watch } = await receive({ poster: await jpegPoster() });
      const file = watchPosterPath(ctx.db, dir, watch.id)!;
      expect(file).toContain("watch-");
      expect(file).not.toContain("_thumb");
      expect(file.endsWith(".webp")).toBe(true);
    });

    it("an undecodable poster leaves a warning in the log", async () => {
      const { garbagePoster } = await import("../testUtils/watchFixtures.js");
      const { watch } = await receive({ poster: garbagePoster() });
      expect(watch.posterUrl).toBeNull();
      expect(warnings().map((e) => e.message)).toEqual([expect.stringContaining("poster")]);
    });
  });

  describe("health", () => {
    it("is empty with nothing received or reported", () => {
      expect(getWatchHealth(ctx.db)).toEqual({ lastWatchAt: null, reports: [] });
    });

    it("lastWatchAt is the newest watch received, not the first", async () => {
      await receiveWatch(ctx.db, dir, movieEvent(), { now: new Date("2026-10-01T20:00:00Z") });
      await receiveWatch(ctx.db, dir, movieEvent(), { now: new Date("2026-10-03T08:30:00Z") });
      await receiveWatch(ctx.db, dir, movieEvent(), { now: new Date("2026-10-02T12:00:00Z") });

      expect(getWatchHealth(ctx.db).lastWatchAt).toBe("2026-10-03T08:30:00.000Z");
    });

    it("keeps one report per token, the latest, and drops it with the token", () => {
      const a = createDeviceToken(ctx.db, "A", "jellyfin");
      const b = createDeviceToken(ctx.db, "B", "jellyfin");
      recordPluginReport(ctx.db, a.id, { outboxQueued: 1, deadLetters: 0, lastError: null }, clock);
      recordPluginReport(ctx.db, a.id, { outboxQueued: 5, deadLetters: 2, lastError: "boom" }, clock);
      recordPluginReport(ctx.db, b.id, { outboxQueued: 0, deadLetters: 0, lastError: null }, clock);

      expect(getWatchHealth(ctx.db).reports).toEqual([
        { tokenId: a.id, outboxQueued: 5, deadLetters: 2, lastError: "boom", reportedAt: clock.now.toISOString() },
        { tokenId: b.id, outboxQueued: 0, deadLetters: 0, lastError: null, reportedAt: clock.now.toISOString() },
      ]);
      revokeDeviceToken(ctx.db, a.id);
      expect(getWatchHealth(ctx.db).reports.map((r) => r.tokenId)).toEqual([b.id]);
    });
  });
});
