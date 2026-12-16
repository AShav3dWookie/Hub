import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import fs from "node:fs";
import request from "supertest";
import sharp from "sharp";
import type { Express } from "express";
import type { WatchEventRequest } from "@logger/shared";
import { createTestDb } from "../testUtils/testDb.js";
import { garbagePoster, jpegPoster, movieEvent, tempPhotosDir } from "../testUtils/watchFixtures.js";
import type { PushSendResult, PushSender } from "../lib/webPush.js";

/**
 * `/api/watches` with auth off (the default, LAN use), through `createApp`. The phone prompt goes
 * to a fake `PushSender`. Auth-on behaviour is in `watches.auth.test.ts`; the plugin contract in
 * `watches.contract.test.ts`.
 */

const ENDPOINT = "https://fcm.googleapis.com/fcm/send/phone-1";

/** Lets the not-awaited push and its log line run. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

describe("/api/watches", () => {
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

  async function setup(push: PushSendResult | "never" = "ok", { subscribed = true } = {}) {
    ctx = createTestDb();
    photosDir = tempPhotosDir();
    const sendPush = vi.fn<PushSender>(async () => {
      if (push === "never") return new Promise<PushSendResult>(() => undefined);
      return push;
    });
    const { createApp } = await import("../app.js");
    const { createDeviceToken } = await import("../services/deviceTokensService.js");
    const { upsertSubscription } = await import("../services/pushSubscriptionsService.js");
    const { findOrCreateEntity } = await import("../services/entityService.js");
    const { createLog } = await import("../services/logService.js");
    if (subscribed) upsertSubscription(ctx.db, { endpoint: ENDPOINT, p256dh: "p256dh-key", auth: "auth-secret" });
    const app: Express = createApp(ctx.db, photosDir, { vapidPublicKey: "public-key", sendPush }, null);
    const jellyfin = createDeviceToken(ctx.db, "Jellyfin", "jellyfin");
    const post = (body: unknown) =>
      request(app).post("/api/watches").set("Authorization", `Bearer ${jellyfin.token}`).send(body as object);
    const movie = (title: string, releaseYear: number | null = null) =>
      findOrCreateEntity(ctx.db, "movie", title, { releaseYear });
    const logOn = (entityId: number) =>
      createLog(ctx.db, { entityId, rating: 3, date: "2020-05-01", notes: null, people: [] });
    const inbox = async () => (await request(app).get("/api/watches").expect(200)).body;
    const watchLogs = async () =>
      (await request(app).get("/api/device/logs?source=watches&limit=1000").expect(200)).body as {
        level: string;
        message: string;
        data: unknown;
      }[];
    return { app, sendPush, jellyfin, post, movie, logOn, inbox, watchLogs };
  }

  it("AC1.1: a Jellyfin-scope token can be created and is listed with that scope", async () => {
    const { app } = await setup();
    const created = await request(app).post("/api/device-tokens").send({ name: "Living room Jellyfin", scope: "jellyfin" });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ name: "Living room Jellyfin", scope: "jellyfin" });
    expect(created.body.token).toMatch(/^hub_/);

    const listed = await request(app).get("/api/device-tokens");
    expect(listed.body).toContainEqual(expect.objectContaining({ id: created.body.id, scope: "jellyfin" }));
  });

  describe("intake", () => {
    it("AC1.2: a finished movie is a 201 and waits in the inbox to be rated", async () => {
      const { app, post, inbox } = await setup();
      const event = movieEvent({ title: "Dune: Part Two", year: 2024, watchedAt: "2026-12-15T22:41:07Z" });

      const res = await post(event);

      expect(res.status).toBe(201);
      expect(res.body).toEqual({ id: expect.any(Number), status: "pending" });
      const { toRate, backfill, inProgress } = await inbox();
      expect(backfill).toEqual([]);
      expect(inProgress).toEqual([]);
      expect(toRate).toHaveLength(1);
      expect(toRate[0]).toMatchObject({
        id: res.body.id,
        kind: "movie",
        title: "Dune: Part Two",
        year: 2024,
        season: null,
        watchedAt: "2026-12-15T22:41:07Z",
        backfill: false,
        status: "pending",
      });

      const one = await request(app).get(`/api/watches/${res.body.id}`);
      expect(one.status).toBe(200);
      expect(one.body).toMatchObject({ id: res.body.id, title: "Dune: Part Two", status: "pending" });
    });

    it("AC1.2: the inbox lists the newest watch first", async () => {
      const { post, inbox } = await setup();
      const older = (await post(movieEvent({ watchedAt: "2026-12-10T20:00:00Z" }))).body.id;
      const newer = (await post(movieEvent({ watchedAt: "2026-12-12T20:00:00Z" }))).body.id;
      const middle = (await post(movieEvent({ watchedAt: "2026-12-11T20:00:00Z" }))).body.id;

      expect((await inbox()).toRate.map((w: { id: number }) => w.id)).toEqual([newer, middle, older]);
    });

    it("AC1.3: a known eventKey is a 200 with the same id, and creates nothing", async () => {
      const { post, inbox, sendPush } = await setup();
      const event = movieEvent();
      const first = await post(event);
      await settle();

      const again = await post(event);
      await settle();

      expect(again.status).toBe(200);
      expect(again.body).toEqual({ id: first.body.id, status: "pending" });
      expect((await inbox()).toRate).toHaveLength(1);
      expect(sendPush).toHaveBeenCalledTimes(1);
    });

    it("AC1.3: a known eventKey reports a logged or discarded watch's state, and doesn't bring it back", async () => {
      const { app, post, inbox } = await setup();
      const logged = movieEvent({ title: "Heat", year: 1995 });
      const discarded = movieEvent({ title: "Cats", year: 2019 });
      const loggedId = (await post(logged)).body.id;
      const discardedId = (await post(discarded)).body.id;
      await request(app).post(`/api/watches/${loggedId}/resolve`).send({ rating: 4 }).expect(200);
      await request(app).post(`/api/watches/${discardedId}/discard`).expect(200);

      const againLogged = await post(logged);
      const againDiscarded = await post(discarded);

      expect(againLogged.status).toBe(200);
      expect(againLogged.body).toEqual({ id: loggedId, status: "logged" });
      expect(againDiscarded.status).toBe(200);
      expect(againDiscarded.body).toEqual({ id: discardedId, status: "discarded" });
      expect((await inbox()).toRate).toEqual([]);
      const heat = await request(app).get("/api/entities/search?category=movie&q=Heat");
      const heatId = heat.body[0].id;
      expect((await request(app).get(`/api/entities/${heatId}`)).body.logs).toHaveLength(1);
    });

    it("AC1.5: two concurrent posts of one key give one 201 and one 200, and one watch", async () => {
      const { post, inbox } = await setup();
      const event = movieEvent({ poster: await jpegPoster() });

      const [a, b] = await Promise.all([post(event), post(event)]);

      expect([a.status, b.status].sort()).toEqual([200, 201]);
      expect(a.body.id).toBe(b.body.id);
      expect((await inbox()).toRate).toHaveLength(1);
    });

    it.each<[string, (e: WatchEventRequest) => unknown]>([
      ["no eventKey", ({ eventKey: _eventKey, ...rest }) => rest],
      ["no title", ({ title: _title, ...rest }) => rest],
      ["a blank title", (e) => ({ ...e, title: "   " })],
      ["an unknown kind", (e) => ({ ...e, kind: "episode" })],
      ["watchedAt with no zone", (e) => ({ ...e, watchedAt: "2026-12-15T22:41:07" })],
      ["watchedAt that isn't a date-time", (e) => ({ ...e, watchedAt: "15/12/2026" })],
      ["a fractional year", (e) => ({ ...e, year: 2024.5 })],
      ["a year given as text", (e) => ({ ...e, year: "2024" })],
    ])("AC1.6: a body with %s is a 400 and stores nothing", async (_label, broken) => {
      const { post, inbox } = await setup();
      const res = await post(broken(movieEvent()));
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ error: expect.any(String), details: expect.anything() });
      expect((await inbox()).toRate).toEqual([]);
    });

    it("AC1.6: watchedAt with an offset is accepted", async () => {
      const { post } = await setup();
      expect((await post(movieEvent({ watchedAt: "2026-12-15T23:41:07+01:00" }))).status).toBe(201);
    });

    it("AC1.6: a blank provider id is accepted and ignored (the contract says any string or null)", async () => {
      const { app, post, inbox } = await setup();
      const first = await post(
        movieEvent({ title: "Heat", year: 1995, externalIds: { tmdb: "", imdb: "tt0113277", tvdb: "   " } }),
      );
      expect(first.status).toBe(201);
      await request(app).post(`/api/watches/${first.body.id}/resolve`).send({ rating: 4 }).expect(200);

      // The blank ids were never mapped onto Heat; the real one was.
      await post(movieEvent({ title: "Something Else", year: 2001, externalIds: { tmdb: "", tvdb: "   " } })).expect(201);
      await post(movieEvent({ title: "Heat: Director's Cut", year: 1995, externalIds: { imdb: "tt0113277" } })).expect(201);
      const byTitle = Object.fromEntries(
        (await inbox()).toRate.map((w: { title: string; entity: { title: string } | null }) => [w.title, w.entity?.title ?? null]),
      );
      expect(byTitle).toEqual({ "Something Else": null, "Heat: Director's Cut": "Heat" });
    });

    it.each([3, 0])("AC1.6: season %i on a movie is ignored, not refused", async (season) => {
      const { post, inbox } = await setup();
      const res = await post(movieEvent({ title: "Heat", year: 1995, season }));
      expect(res.status).toBe(201);
      expect((await inbox()).toRate[0]).toMatchObject({ title: "Heat", season: null });
    });

    it("AC1.6: unknown fields are ignored", async () => {
      const { post, inbox } = await setup();
      const res = await post({ ...movieEvent({ title: "Heat" }), director: "Michael Mann", jellyfin: { itemId: "x", extra: 1 } });
      expect(res.status).toBe(201);
      expect((await inbox()).toRate[0].title).toBe("Heat");
    });
  });

  describe("body limits", () => {
    it("AC1.7: a body over 1 MB is a 413, not a 500", async () => {
      const { post, inbox, app } = await setup();
      const res = await post(movieEvent({ poster: { contentType: "image/jpeg", base64: "A".repeat(1_200_000) } }));
      expect(res.status).toBe(413);
      expect(res.body.error).toEqual(expect.any(String));
      expect((await inbox()).toRate).toEqual([]);
      const errors = await request(app).get("/api/device/logs?source=http&level=error");
      expect(errors.body).toEqual([]);
    });

    it("AC1.7: a body of about 900 kB is accepted (the global 100 kB limit doesn't apply)", async () => {
      const { post } = await setup();
      const res = await post(movieEvent({ poster: garbagePoster(650_000) }));
      expect(res.status).toBe(201);
    });

    it("AC1.7: malformed JSON is a 400 on /api/watches and on any other route, never a 500", async () => {
      const { app, jellyfin } = await setup();
      const watches = await request(app)
        .post("/api/watches")
        .set("Authorization", `Bearer ${jellyfin.token}`)
        .set("Content-Type", "application/json")
        .send('{"eventKey": ');
      expect(watches.status).toBe(400);

      const entities = await request(app).post("/api/entities").set("Content-Type", "application/json").send('{"title": ');
      expect(entities.status).toBe(400);
      expect(entities.body.error).toEqual(expect.any(String));

      const errors = await request(app).get("/api/device/logs?source=http&level=error");
      expect(errors.body).toEqual([]);
    });
  });

  describe("the inbox is for a signed-in browser only", () => {
    it("AC1.9: with auth off, any bearer token on an inbox route is a 403 and changes nothing", async () => {
      const { app, post, jellyfin, inbox } = await setup();
      const { createDeviceToken } = await import("../services/deviceTokensService.js");
      const phone = createDeviceToken(ctx.db, "Pixel", "device");
      const id = (await post(movieEvent({ poster: await jpegPoster() }))).body.id;

      for (const token of [jellyfin.token, phone.token]) {
        const auth = { Authorization: `Bearer ${token}` };
        expect((await request(app).get("/api/watches").set(auth)).status).toBe(403);
        expect((await request(app).get("/api/watches/health").set(auth)).status).toBe(403);
        expect((await request(app).get(`/api/watches/${id}`).set(auth)).status).toBe(403);
        expect((await request(app).get(`/api/watches/${id}/poster`).set(auth)).status).toBe(403);
        expect((await request(app).post(`/api/watches/${id}/resolve`).set(auth).send({ rating: 5 })).status).toBe(403);
        expect((await request(app).post(`/api/watches/${id}/discard`).set(auth)).status).toBe(403);
        expect((await request(app).post("/api/watches/bulk").set(auth).send({ action: "discard", ids: [id] })).status).toBe(403);
      }

      const { toRate } = await inbox();
      expect(toRate.map((w: { id: number; status: string }) => [w.id, w.status])).toEqual([[id, "pending"]]);
    });
  });

  describe("resolving", () => {
    it("AC1.12: logging with a rating puts one log on the suggested film, with the local date, and empties the inbox", async () => {
      const { app, post, movie, inbox } = await setup();
      const heat = movie("Heat", 1995);
      const id = (await post(movieEvent({ title: "Heat", year: 1995, watchedAt: "2026-07-14T23:30:00Z" }))).body.id;

      const res = await request(app).post(`/api/watches/${id}/resolve`).send({ rating: 4 });

      expect(res.status).toBe(200);
      expect(res.body.watch).toMatchObject({ id, status: "logged", entity: { id: heat.id }, logId: res.body.log.id });
      expect(res.body.log).toMatchObject({ entityId: heat.id, rating: 4, date: "2026-07-15" });
      const detail = await request(app).get(`/api/entities/${heat.id}`);
      expect(detail.body.logs).toEqual([expect.objectContaining({ id: res.body.log.id, rating: 4, date: "2026-07-15" })]);
      expect((await inbox()).toRate).toEqual([]);
    });

    it("AC1.12: logging without a rating, against another film the user picked", async () => {
      const { app, post, movie } = await setup();
      movie("Heat", 1995);
      const other = movie("Heat (TV cut)", 1995);
      const id = (await post(movieEvent({ title: "Heat", year: 1995 }))).body.id;

      const res = await request(app)
        .post(`/api/watches/${id}/resolve`)
        .send({ rating: null, target: { type: "entity", entityId: other.id } });

      expect(res.status).toBe(200);
      expect(res.body.log).toMatchObject({ entityId: other.id, rating: null });
      expect((await request(app).get(`/api/entities/${other.id}`)).body.logs).toHaveLength(1);
    });

    it("AC1.12: a bad rating, another category's entity or an unknown entity is refused and changes nothing", async () => {
      const { app, post, movie } = await setup();
      const { findOrCreateEntity } = await import("../services/entityService.js");
      const heat = movie("Heat", 1995);
      const show = findOrCreateEntity(ctx.db, "tv", "Heat");
      const id = (await post(movieEvent({ title: "Heat", year: 1995 }))).body.id;
      const resolve = (body: object) => request(app).post(`/api/watches/${id}/resolve`).send(body);

      expect((await resolve({ rating: 6 })).status).toBe(400);
      expect((await resolve({ rating: 0 })).status).toBe(400);
      expect((await resolve({ rating: 3.5 })).status).toBe(400);
      expect((await resolve({ rating: 4, target: { type: "entity", entityId: show.id } })).status).toBe(400);
      expect((await resolve({ rating: 4, target: { type: "entity", entityId: 99_999 } })).status).toBe(404);

      expect((await request(app).get(`/api/watches/${id}`)).body.status).toBe("pending");
      expect((await request(app).get(`/api/entities/${heat.id}`)).body.logs).toEqual([]);
      expect((await request(app).get(`/api/entities/${show.id}`)).body.logs).toEqual([]);
    });
  });

  describe("the state machine", () => {
    it("AC1.16: Don't log discards the watch, takes it off the inbox and logs nothing", async () => {
      const { app, post, inbox } = await setup();
      const id = (await post(movieEvent({ title: "Cats", year: 2019 }))).body.id;

      const res = await request(app).post(`/api/watches/${id}/discard`);

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ id, status: "discarded", logId: null });
      expect((await inbox()).toRate).toEqual([]);
      expect((await request(app).get("/api/entities/search?category=movie&q=Cats")).body).toEqual([]);
      expect((await request(app).get(`/api/watches/${id}`)).body.status).toBe("discarded");
    });

    it("AC1.16: resolving or discarding a watch that isn't pending is a 409 and creates nothing", async () => {
      const { app, post, movie } = await setup();
      const heat = movie("Heat", 1995);
      const logged = (await post(movieEvent({ title: "Heat", year: 1995 }))).body.id;
      const discarded = (await post(movieEvent({ title: "Cats", year: 2019 }))).body.id;
      await request(app).post(`/api/watches/${logged}/resolve`).send({ rating: 4 }).expect(200);
      await request(app).post(`/api/watches/${discarded}/discard`).expect(200);

      expect((await request(app).post(`/api/watches/${logged}/resolve`).send({ rating: 5 })).status).toBe(409);
      expect((await request(app).post(`/api/watches/${logged}/discard`)).status).toBe(409);
      expect((await request(app).post(`/api/watches/${discarded}/resolve`).send({ rating: 5 })).status).toBe(409);
      expect((await request(app).post(`/api/watches/${discarded}/discard`)).status).toBe(409);

      expect((await request(app).get(`/api/entities/${heat.id}`)).body.logs).toHaveLength(1);
      expect((await request(app).get(`/api/watches/${logged}`)).body.status).toBe("logged");
      expect((await request(app).get(`/api/watches/${discarded}`)).body.status).toBe("discarded");
    });

    it("AC1.16: an unknown watch is a 404 saying so", async () => {
      const { app } = await setup();
      for (const res of [
        await request(app).get("/api/watches/4242"),
        await request(app).get("/api/watches/4242/poster"),
        await request(app).post("/api/watches/4242/resolve").send({ rating: 3 }),
        await request(app).post("/api/watches/4242/discard"),
      ]) {
        expect(res.status).toBe(404);
        expect(res.body).toEqual({ error: expect.any(String) });
      }
    });
  });

  describe("bulk", () => {
    it("AC1.17: bulk log over HTTP logs the backfill unrated, skipping the already-logged", async () => {
      const { app, post, movie, logOn, inbox } = await setup();
      logOn(movie("Heat", 1995).id);
      await post(movieEvent({ title: "Heat", year: 1995, backfill: true }));
      await post(movieEvent({ title: "Arrival", year: 2016, backfill: true }));
      const live = (await post(movieEvent({ title: "Prisoners", year: 2013 }))).body.id;

      const res = await request(app).post("/api/watches/bulk").send({ action: "log" });

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ logged: 1, discarded: 0, skipped: 1 });
      const after = await inbox();
      expect(after.backfill.map((w: { title: string }) => w.title)).toEqual(["Heat"]);
      expect(after.backfill[0].alreadyLogged).toBe(true);
      expect(after.toRate.map((w: { id: number }) => w.id)).toEqual([live]);
    });
  });

  describe("the phone prompt", () => {
    it("AC1.18: a new watch sends one prompt to each device, with its title, buttons, tag, poster and a day's TTL", async () => {
      const { post, sendPush } = await setup();
      const id = (await post(movieEvent({ title: "Dune: Part Two", year: 2024, poster: await jpegPoster() }))).body.id;

      await vi.waitFor(() => expect(sendPush).toHaveBeenCalledTimes(1));
      expect(sendPush).toHaveBeenCalledWith(
        expect.objectContaining({ endpoint: ENDPOINT }),
        expect.objectContaining({
          title: "Finished Dune: Part Two (2024). Rate it?",
          url: `/watches/${id}`,
          tag: `watch:${id}`,
          actions: [
            { action: "log-unrated", title: "Log, no rating" },
            { action: "discard", title: "Don't log" },
          ],
          image: `/api/watches/${id}/poster`,
          // The service worker routes a push carrying watchId to the watch's buttons (slice 3).
          watchId: id,
          body: expect.any(String),
        }),
        { ttlSeconds: 86_400 },
      );
    });

    it("AC1.18: each film gets its own tag, so one prompt never replaces another", async () => {
      const { post, sendPush } = await setup();
      await post(movieEvent());
      await post(movieEvent());
      await vi.waitFor(() => expect(sendPush).toHaveBeenCalledTimes(2));
      const tags = sendPush.mock.calls.map((call) => call[1].tag);
      expect(new Set(tags).size).toBe(2);
    });

    it("AC1.18: without a poster the prompt has no image", async () => {
      const { post, sendPush } = await setup();
      await post(movieEvent({ title: "Heat", year: 1995 }));
      await vi.waitFor(() => expect(sendPush).toHaveBeenCalledTimes(1));
      expect(sendPush.mock.calls[0][1].image).toBeUndefined();
      expect(sendPush.mock.calls[0][1].title).toBe("Finished Heat (1995). Rate it?");
    });

    it("AC1.19: the 201 doesn't wait for the push service", async () => {
      const { post, sendPush } = await setup("never");
      const res = await post(movieEvent());
      expect(res.status).toBe(201);
      await vi.waitFor(() => expect(sendPush).toHaveBeenCalledTimes(1));
    });

    it("AC1.19: a backfill watch sends nothing", async () => {
      const { post, sendPush } = await setup();
      expect((await post(movieEvent({ backfill: true }))).status).toBe(201);
      await settle();
      expect(sendPush).not.toHaveBeenCalled();
    });

    it("AC1.19: a prompt no device accepts is a warning in the hub's log, and isn't retried", async () => {
      const { post, sendPush, watchLogs } = await setup("failed");
      // Faked from before the post, so a retry scheduled after the failure would be on the fake clock.
      vi.useFakeTimers({ toFake: ["setTimeout", "setInterval"] });
      try {
        await post(movieEvent());

        await vi.waitFor(async () => {
          const warnings = (await watchLogs()).filter((e) => e.level === "warn");
          expect(warnings.length).toBeGreaterThan(0);
        });
        // Well past any retry delay (the test notification's retry is 2 s; a day covers any backoff).
        await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
        expect(sendPush).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it("AC1.19: a prompt that reaches a device isn't a warning", async () => {
      const { post, sendPush, watchLogs } = await setup("ok");
      await post(movieEvent());
      await vi.waitFor(() => expect(sendPush).toHaveBeenCalledTimes(1));
      await settle();
      expect((await watchLogs()).filter((e) => e.level !== "info")).toEqual([]);
    });
  });

  describe("posters", () => {
    it("AC1.20: a poster is stored and served as webp", async () => {
      const { app, post } = await setup();
      const id = (await post(movieEvent({ poster: await jpegPoster(400, 600) }))).body.id;

      const watch = (await request(app).get(`/api/watches/${id}`)).body;
      expect(watch.posterUrl).toBe(`/api/watches/${id}/poster`);
      const res = await request(app)
        .get(watch.posterUrl)
        .buffer(true)
        .parse((response, done) => {
          const chunks: Buffer[] = [];
          response.on("data", (chunk: Buffer) => chunks.push(chunk));
          response.on("end", () => done(null, Buffer.concat(chunks)));
        });
      expect(res.status).toBe(200);
      expect(res.headers["content-type"]).toMatch(/^image\/webp/);
      expect((await sharp(res.body as Buffer).metadata()).format).toBe("webp");
    });

    it("AC1.20: an undecodable poster is dropped, and the watch is still stored", async () => {
      const { app, post } = await setup();
      const res = await post(movieEvent({ title: "Heat", poster: garbagePoster() }));
      expect(res.status).toBe(201);

      expect((await request(app).get(`/api/watches/${res.body.id}`)).body.posterUrl).toBeNull();
      expect((await request(app).get(`/api/watches/${res.body.id}/poster`)).status).toBe(404);
    });
  });

  describe("plugin health", () => {
    it("AC1.22: a ping answers with the hub's version, and the health view shows the latest report and watch", async () => {
      const { app, post, jellyfin } = await setup();
      const ping = (body: object) =>
        request(app).post("/api/watches/ping").set("Authorization", `Bearer ${jellyfin.token}`).send(body);

      const empty = await request(app).get("/api/watches/health");
      expect(empty.status).toBe(200);
      expect(empty.body).toEqual({ lastWatchAt: null, reports: [] });

      const first = await ping({ outboxQueued: 3, deadLetters: 1, lastError: "hub unreachable" });
      expect(first.status).toBe(200);
      expect(first.body).toEqual({ version: expect.any(String) });
      await post(movieEvent());

      const health = (await request(app).get("/api/watches/health")).body;
      expect(health.lastWatchAt).toEqual(expect.any(String));
      expect(health.reports).toEqual([
        {
          tokenId: jellyfin.id,
          outboxQueued: 3,
          deadLetters: 1,
          lastError: "hub unreachable",
          reportedAt: expect.any(String),
        },
      ]);

      await ping({ outboxQueued: 0, deadLetters: 0, lastError: null });
      expect((await request(app).get("/api/watches/health")).body.reports).toEqual([
        expect.objectContaining({ tokenId: jellyfin.id, outboxQueued: 0, deadLetters: 0, lastError: null }),
      ]);
    });

    it("AC1.22: lastWatchAt is the latest watch received", async () => {
      const { app, post } = await setup();
      await post(movieEvent());
      const firstAt = (await request(app).get("/api/watches/health")).body.lastWatchAt;
      await new Promise((resolve) => setTimeout(resolve, 20));
      await post(movieEvent());
      const secondAt = (await request(app).get("/api/watches/health")).body.lastWatchAt;
      expect(Number.isNaN(Date.parse(firstAt))).toBe(false);
      expect(Date.parse(secondAt)).toBeGreaterThan(Date.parse(firstAt));
    });

    it("AC1.22: revoking the token removes its report", async () => {
      const { app, jellyfin } = await setup();
      await request(app)
        .post("/api/watches/ping")
        .set("Authorization", `Bearer ${jellyfin.token}`)
        .send({ outboxQueued: 0, deadLetters: 0, lastError: null })
        .expect(200);

      await request(app).delete(`/api/device-tokens/${jellyfin.id}`).expect(204);

      expect((await request(app).get("/api/watches/health")).body.reports).toEqual([]);
    });

    it.each([
      ["a negative count", { outboxQueued: -1, deadLetters: 0, lastError: null }],
      ["a missing count", { deadLetters: 0, lastError: null }],
      ["a fractional count", { outboxQueued: 1.5, deadLetters: 0, lastError: null }],
      ["an error that isn't text", { outboxQueued: 0, deadLetters: 0, lastError: 42 }],
    ])("AC1.22: a report with %s is a 400 and isn't stored", async (_label, body) => {
      const { app, jellyfin } = await setup();
      const res = await request(app).post("/api/watches/ping").set("Authorization", `Bearer ${jellyfin.token}`).send(body);
      expect(res.status).toBe(400);
      expect((await request(app).get("/api/watches/health")).body.reports).toEqual([]);
    });
  });

  describe("the hub's log", () => {
    it("AC1.23: intake, a repeat, resolve, discard and the push each leave a line under watches, never the token", async () => {
      const { app, post, jellyfin, watchLogs, sendPush } = await setup();
      const count = async () => (await watchLogs()).length;

      const event = movieEvent({ title: "Heat", year: 1995 });
      const id = (await post(event)).body.id;
      await vi.waitFor(() => expect(sendPush).toHaveBeenCalledTimes(1));
      await settle();
      const afterIntake = await count();
      expect(afterIntake).toBeGreaterThanOrEqual(2); // the intake and the push result

      await post(event);
      const afterRepeat = await count();
      expect(afterRepeat).toBeGreaterThan(afterIntake);

      await request(app).post(`/api/watches/${id}/resolve`).send({ rating: 4 }).expect(200);
      const afterResolve = await count();
      expect(afterResolve).toBeGreaterThan(afterRepeat);

      const other = (await post(movieEvent({ title: "Cats", year: 2019, backfill: true }))).body.id;
      const beforeDiscard = await count();
      await request(app).post(`/api/watches/${other}/discard`).expect(200);
      expect(await count()).toBeGreaterThan(beforeDiscard);

      const everything = JSON.stringify((await request(app).get("/api/device/logs?limit=1000")).body);
      expect(everything).not.toContain(jellyfin.token);
      expect(everything).not.toContain(jellyfin.token.slice(4));
    });
  });
});
