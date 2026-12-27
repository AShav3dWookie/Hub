import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import request from "supertest";
import type { Express } from "express";
import { createTestDb } from "../testUtils/testDb.js";
import { garbagePoster, movieEvent, progressReport, seasonEvent, tempPhotosDir } from "../testUtils/watchFixtures.js";

/**
 * A report the intake refuses is a 400 the plugin never retries (a dead letter), so the hub's
 * log has to say so: a `warn` naming the report and what failed, and never the body's poster.
 */
describe("/api/watches: refused reports in the hub's log", () => {
  let ctx: ReturnType<typeof createTestDb>;
  let photosDir: string;

  afterEach(() => {
    ctx?.cleanup();
    if (photosDir) fs.rmSync(photosDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  async function setup() {
    vi.resetModules();
    ctx = createTestDb();
    photosDir = tempPhotosDir();
    const { createApp } = await import("../app.js");
    const { createDeviceToken } = await import("../services/deviceTokensService.js");
    const app: Express = createApp(ctx.db, photosDir, { vapidPublicKey: "k", sendPush: vi.fn() }, null);
    const jellyfin = createDeviceToken(ctx.db, "Jellyfin", "jellyfin");
    const auth = { Authorization: `Bearer ${jellyfin.token}` };
    const warns = async () =>
      (
        (await request(app).get("/api/device/logs?source=watches&level=warn&limit=1000").expect(200)).body as {
          message: string;
          data: unknown;
        }[]
      );
    return { app, auth, warns };
  }

  it("a refused season is a 400 and a warn naming it and the missing fields", async () => {
    const { app, auth, warns } = await setup();
    const event = { ...seasonEvent(), season: null, jellyfin: { itemId: "x", seriesId: null, userName: "aaron" } };
    await request(app).post("/api/watches").set(auth).send(event).expect(400);

    const [line] = await warns();
    expect(line.message).toContain(`Refused a watch "${event.title}" from the plugin (400, it won't be retried)`);
    expect(line.message).toContain("season: A tv_season needs a season of 1 or more");
    expect(line.message).toContain("jellyfin.seriesId: A tv_season needs jellyfin.seriesId");
    expect(line.data).toMatchObject({ eventKey: event.eventKey, kind: "tv_season" });
  });

  it("the poster never reaches the log", async () => {
    const { app, auth, warns } = await setup();
    const poster = garbagePoster(4096);
    await request(app).post("/api/watches").set(auth).send({ ...movieEvent(), year: "1995", poster }).expect(400);

    const logged = JSON.stringify(await warns());
    expect(logged).toContain("year");
    expect(logged).not.toContain(poster.base64.slice(0, 40));
  });

  it("a refused progress report is a 400 and a warn naming the series", async () => {
    const { app, auth, warns } = await setup();
    await request(app)
      .put("/api/watches/progress")
      .set(auth)
      .send({ ...progressReport(), total: 0 })
      .expect(400);

    const [line] = await warns();
    expect(line.message).toContain(`Refused a progress report "${progressReport().seriesTitle}"`);
    expect(line.message).toContain("total:");
  });

  it("a body that isn't an object says so, and many problems are listed only up to five", async () => {
    const { app, auth, warns } = await setup();
    await request(app).post("/api/watches").set(auth).send([1, 2]).expect(400);
    await request(app)
      .post("/api/watches")
      .set(auth)
      .send({ eventKey: 1, kind: 1, watchedAt: 1, title: 1, year: "x", backfill: "x", season: "x" })
      .expect(400);

    const [notObject, empty] = await warns();
    expect(notObject.message).toContain("Refused a watch from the plugin");
    expect(notObject.message).toContain("(body):");
    expect(empty.message).toMatch(/\(\+\d+ more\)$/);
  });

  it("accepted reports log no warn", async () => {
    const { app, auth, warns } = await setup();
    await request(app).post("/api/watches").set(auth).send(movieEvent()).expect(201);
    await request(app).put("/api/watches/progress").set(auth).send(progressReport()).expect(204);
    expect((await warns()).filter((l) => l.message.startsWith("Refused"))).toEqual([]);
  });
});
