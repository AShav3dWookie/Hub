import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import fs from "node:fs";
import request from "supertest";
import { createTestDb } from "../testUtils/testDb.js";
import { jpegPoster, movieEvent, tempPhotosDir } from "../testUtils/watchFixtures.js";

/** Corners of `/api/watches` the acceptance tests don't walk. Auth off, as in watches.test.ts. */
describe("/api/watches edges", () => {
  let ctx: ReturnType<typeof createTestDb>;
  let photosDir: string;

  beforeEach(() => {
    vi.resetModules();
  });
  afterEach(() => {
    ctx?.cleanup();
    if (photosDir) fs.rmSync(photosDir, { recursive: true, force: true });
    vi.doUnmock("../services/pushKeysService.js");
  });

  async function setup(push?: Parameters<(typeof import("../app.js"))["createApp"]>[2]) {
    ctx = createTestDb();
    photosDir = tempPhotosDir();
    const { createApp } = await import("../app.js");
    const { createDeviceToken } = await import("../services/deviceTokensService.js");
    const app = createApp(ctx.db, photosDir, push, null);
    const jellyfin = createDeviceToken(ctx.db, "Jellyfin", "jellyfin");
    return { app, jellyfin };
  }

  it("a ping with no token (a browser, auth off) is answered and stores nothing", async () => {
    const { app } = await setup();
    const res = await request(app).post("/api/watches/ping").send({ outboxQueued: 0, deadLetters: 0, lastError: null });
    expect(res.status).toBe(200);
    expect((await request(app).get("/api/watches/health")).body.reports).toEqual([]);
  });

  it("a poster whose file has gone missing is a 404, not a 500", async () => {
    const { app, jellyfin } = await setup();
    const id = (
      await request(app)
        .post("/api/watches")
        .set("Authorization", `Bearer ${jellyfin.token}`)
        .send(movieEvent({ poster: await jpegPoster() }))
    ).body.id;
    fs.rmSync(`${photosDir}/watches`, { recursive: true, force: true });

    const res = await request(app).get(`/api/watches/${id}/poster`);

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: expect.any(String) });
  });

  it("a push that can't even start is a warning in the log, and the watch is still stored", async () => {
    vi.doMock("../services/pushKeysService.js", () => ({
      getOrCreateVapidKeys: () => {
        throw new Error("no keys today");
      },
    }));
    const { app, jellyfin } = await setup();

    const res = await request(app).post("/api/watches").set("Authorization", `Bearer ${jellyfin.token}`).send(movieEvent());

    expect(res.status).toBe(201);
    await vi.waitFor(async () => {
      const lines = (await request(app).get("/api/device/logs?source=watches&level=warn")).body as { message: string }[];
      expect(lines.map((l) => l.message)).toEqual([expect.stringContaining("no keys today")]);
    });
  });

  it("a watch id that isn't a number is a 400", async () => {
    const { app } = await setup();
    expect((await request(app).get("/api/watches/abc")).status).toBe(400);
  });

  it("a season without its series id is refused", async () => {
    const { app, jellyfin } = await setup();
    const res = await request(app)
      .post("/api/watches")
      .set("Authorization", `Bearer ${jellyfin.token}`)
      .send(movieEvent({ kind: "tv_season", season: 1 }));
    expect(res.status).toBe(400);
  });

  it("a season with its series id is taken", async () => {
    const { app, jellyfin } = await setup();
    const res = await request(app)
      .post("/api/watches")
      .set("Authorization", `Bearer ${jellyfin.token}`)
      .send(movieEvent({ kind: "tv_season", season: 1, jellyfin: { seriesId: "f0e1" } }));
    expect(res.status).toBe(201);
  });
});
