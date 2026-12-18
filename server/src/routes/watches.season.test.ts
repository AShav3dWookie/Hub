import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import fs from "node:fs";
import request from "supertest";
import type { Express } from "express";
import { createTestDb } from "../testUtils/testDb.js";
import { progressReport, seasonEvent, tempPhotosDir } from "../testUtils/watchFixtures.js";
import type { PushSender } from "../lib/webPush.js";

/**
 * Slice 4 (jellyfin-watch-logging): TV seasons and progress through `/api/watches` with auth off
 * (LAN use), through `createApp`. AC4.5 intake and the push, AC4.6 a resolve's log, AC4.7
 * `PUT /api/watches/progress`. Auth on is in `watches.contract.season.test.ts`.
 */

const ENDPOINT = "https://fcm.googleapis.com/fcm/send/phone-1";
const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

describe("/api/watches: TV seasons and progress", () => {
  let ctx: ReturnType<typeof createTestDb>;
  let photosDir: string;

  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    ctx?.cleanup();
    if (photosDir) fs.rmSync(photosDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  async function setup() {
    ctx = createTestDb();
    photosDir = tempPhotosDir();
    const sendPush = vi.fn<PushSender>(async () => "ok" as const);
    const { createApp } = await import("../app.js");
    const { createDeviceToken } = await import("../services/deviceTokensService.js");
    const { upsertSubscription } = await import("../services/pushSubscriptionsService.js");
    upsertSubscription(ctx.db, { endpoint: ENDPOINT, p256dh: "p256dh-key", auth: "auth-secret" });
    const app: Express = createApp(ctx.db, photosDir, { vapidPublicKey: "public-key", sendPush }, null);
    const jellyfin = createDeviceToken(ctx.db, "Jellyfin", "jellyfin");
    const bearer = { Authorization: `Bearer ${jellyfin.token}` };
    const post = (body: unknown) => request(app).post("/api/watches").set(bearer).send(body as object);
    const progress = (body: unknown) => request(app).put("/api/watches/progress").set(bearer).send(body as object);
    const inbox = async () => (await request(app).get("/api/watches").expect(200)).body;
    return { app, sendPush, post, progress, inbox };
  }

  describe("a finished season", () => {
    it("AC4.5: a tv_season event is a 201 and waits to be rated with its season and episode count", async () => {
      const { post, inbox } = await setup();
      const res = await post(seasonEvent({ title: "Severance", season: 2, episodeCount: 10 }));
      expect(res.status).toBe(201);
      expect(res.body).toEqual({ id: expect.any(Number), status: "pending" });

      const { toRate } = await inbox();
      expect(toRate).toHaveLength(1);
      expect(toRate[0]).toMatchObject({ id: res.body.id, kind: "tv_season", title: "Severance", season: 2, episodeCount: 10 });
    });

    it("AC4.5: re-sending a season's eventKey is a 200 and creates nothing", async () => {
      const { post, inbox } = await setup();
      const event = seasonEvent();
      const first = await post(event);
      const again = await post(event);
      expect(again.status).toBe(200);
      expect(again.body).toEqual({ id: first.body.id, status: "pending" });
      expect((await inbox()).toRate).toHaveLength(1);
    });

    it.each([
      ["no season", { season: undefined }],
      ["season null", { season: null }],
      ["season 0", { season: 0 }],
      ["a fractional season", { season: 1.5 }],
      ["no jellyfin.seriesId", { jellyfin: { itemId: "c3d4e5f60718293a4b5c6d7e8f9a0b1c", userName: "aaron" } }],
      ["a null jellyfin.seriesId", { jellyfin: { itemId: "c3d4e5f60718293a4b5c6d7e8f9a0b1c", seriesId: null, userName: "aaron" } }],
      ["no jellyfin object", { jellyfin: undefined }],
    ])("AC4.5: a tv_season with %s is a 400 and stores nothing", async (_name, overrides) => {
      const { post, inbox } = await setup();
      const event: Record<string, unknown> = { ...seasonEvent(), ...overrides };
      for (const key of Object.keys(event)) if (event[key] === undefined) delete event[key];

      const res = await post(event);
      expect(res.status).toBe(400);
      expect(res.body.error).toEqual(expect.any(String));
      expect((await inbox()).toRate).toEqual([]);
    });

    it("AC4.5: a movie still doesn't need a season or a series id", async () => {
      const { post } = await setup();
      const res = await post({
        ...seasonEvent(),
        kind: "movie",
        title: "Heat",
        season: null,
        episodeCount: null,
        jellyfin: { itemId: "a91c2b3d4e5f60718293a4b5c6d7e8f9", seriesId: null, userName: "aaron" },
      });
      expect(res.status).toBe(201);
    });

    it("AC4.5: the phone is asked \"Finished Severance S2. Rate it?\", with no year", async () => {
      const { post, sendPush } = await setup();
      const res = await post(seasonEvent({ title: "Severance", year: 2022, season: 2 }));
      await settle();

      expect(sendPush).toHaveBeenCalledTimes(1);
      expect(sendPush.mock.calls[0][1]).toMatchObject({
        title: "Finished Severance S2. Rate it?",
        url: `/watches/${res.body.id}`,
        tag: `watch:${res.body.id}`,
        watchId: res.body.id,
      });
    });

    it("AC4.5: a backfill season asks nothing", async () => {
      const { post, sendPush } = await setup();
      expect((await post(seasonEvent({ backfill: true }))).status).toBe(201);
      await settle();
      expect(sendPush).not.toHaveBeenCalled();
    });

    it("AC4.6: resolving a season logs it on the show with its season and the watched year", async () => {
      const { app, post } = await setup();
      const { body } = await post(seasonEvent({ title: "Severance", season: 2, watchedAt: "2026-12-15T22:41:07Z" }));

      const resolved = await request(app).post(`/api/watches/${body.id}/resolve`).send({ rating: 4 });
      expect(resolved.status).toBe(200);
      expect(resolved.body.log).toMatchObject({ rating: 4, date: "2026-01-01", season: 2 });

      const entity = await request(app).get(`/api/entities/${resolved.body.log.entityId}`);
      expect(entity.body).toMatchObject({ category: "tv", title: "Severance" });
      expect(entity.body.logs).toEqual([expect.objectContaining({ season: 2, date: "2026-01-01", rating: 4 })]);
    });
  });

  describe("PUT /api/watches/progress", () => {
    it("AC4.7: a report is a 204 and shows in the inbox's inProgress", async () => {
      const { progress, inbox } = await setup();
      const res = await progress(progressReport({ seriesTitle: "Severance", season: 2, watched: 4, total: 10 }));
      expect(res.status).toBe(204);
      expect(res.text).toBe("");

      const { inProgress } = await inbox();
      expect(inProgress).toEqual([expect.objectContaining({ seriesTitle: "Severance", season: 2, watched: 4, total: 10 })]);
    });

    it("AC4.7: an older report is still a 204, and changes nothing", async () => {
      const { progress, inbox } = await setup();
      await progress(progressReport({ watched: 5, updatedAt: "2026-12-15T21:00:00Z" }));
      const res = await progress(progressReport({ watched: 3, updatedAt: "2026-12-15T20:00:00Z" }));
      expect(res.status).toBe(204);
      expect((await inbox()).inProgress.map((p: { watched: number }) => p.watched)).toEqual([5]);
    });

    it("AC4.7: a finished season posted for that series and season clears its progress", async () => {
      const { post, progress, inbox } = await setup();
      const seriesId = "f0e1d2c3b4a5968778695a4b3c2d1e0f";
      await progress(progressReport({ jellyfin: { seriesId }, season: 2, watched: 9, total: 10 }));

      await post(seasonEvent({ seriesId, season: 2 }));

      expect((await inbox()).inProgress).toEqual([]);
    });

    it.each([
      ["no seriesId", { jellyfin: {} }],
      ["no jellyfin object", { jellyfin: undefined }],
      ["no seriesTitle", { seriesTitle: undefined }],
      ["season 0", { season: 0 }],
      ["a negative watched", { watched: -1 }],
      ["total 0", { total: 0 }],
      ["a fractional watched", { watched: 1.5 }],
      ["updatedAt without an offset", { updatedAt: "2026-12-15T22:41:07" }],
      ["no updatedAt", { updatedAt: undefined }],
    ])("AC4.7: a report with %s is a 400 and stores nothing", async (_name, overrides) => {
      const { progress, inbox } = await setup();
      const report: Record<string, unknown> = { ...progressReport(), ...overrides };
      for (const key of Object.keys(report)) if (report[key] === undefined) delete report[key];

      const res = await progress(report);
      expect(res.status).toBe(400);
      expect((await inbox()).inProgress).toEqual([]);
    });

    it("AC4.7: unknown fields are ignored", async () => {
      const { progress } = await setup();
      expect((await progress({ ...progressReport(), addedLater: true })).status).toBe(204);
    });

    it("AC4.7: a bearer token is still refused on the inbox, which shows the progress", async () => {
      const { app, progress } = await setup();
      await progress(progressReport());
      const { createDeviceToken } = await import("../services/deviceTokensService.js");
      const token = createDeviceToken(ctx.db, "Other", "jellyfin").token;
      expect((await request(app).get("/api/watches").set("Authorization", `Bearer ${token}`)).status).toBe(403);
    });
  });
});
