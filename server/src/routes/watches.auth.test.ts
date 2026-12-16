import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import fs from "node:fs";
import request from "supertest";
import bcrypt from "bcryptjs";
import { createTestDb } from "../testUtils/testDb.js";
import { movieEvent, tempPhotosDir } from "../testUtils/watchFixtures.js";

/**
 * Who may use `/api/watches` with auth on, as in production (`AUTH_ENABLED=true`). Config is read
 * at module load, so each test resets modules and imports the app after setting the env.
 */
describe("/api/watches with auth on", () => {
  let ctx: ReturnType<typeof createTestDb>;
  let photosDir: string;

  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    ctx?.cleanup();
    if (photosDir) fs.rmSync(photosDir, { recursive: true, force: true });
    delete process.env.AUTH_ENABLED;
    delete process.env.AUTH_PASSWORD_HASH;
  });

  async function setup() {
    process.env.AUTH_ENABLED = "true";
    process.env.AUTH_PASSWORD_HASH = await bcrypt.hash("correct-horse", 4);
    ctx = createTestDb();
    photosDir = tempPhotosDir();
    const { createApp } = await import("../app.js");
    const { createDeviceToken } = await import("../services/deviceTokensService.js");
    const sendPush = vi.fn(async () => "ok" as const);
    const app = createApp(ctx.db, photosDir, { vapidPublicKey: "public-key", sendPush }, null);
    const jellyfin = createDeviceToken(ctx.db, "Jellyfin", "jellyfin").token;
    const phone = createDeviceToken(ctx.db, "Pixel 6", "device").token;
    const logs = createDeviceToken(ctx.db, "Desktop PC", "logs").token;
    const browser = request.agent(app);
    await browser.post("/api/auth/login").send({ password: "correct-horse" }).expect(200);
    const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
    return { app, jellyfin, phone, logs, browser, bearer };
  }

  it("AC1.8: the intake takes a Jellyfin token", async () => {
    const { app, jellyfin, bearer } = await setup();
    const posted = await request(app).post("/api/watches").set(bearer(jellyfin)).send(movieEvent());
    expect(posted.status).toBe(201);
    const pinged = await request(app)
      .post("/api/watches/ping")
      .set(bearer(jellyfin))
      .send({ outboxQueued: 0, deadLetters: 0, lastError: null });
    expect(pinged.status).toBe(200);
  });

  it("AC1.8: a device or logs token on the intake is a 403 that names what the token is for", async () => {
    const { app, phone, logs, bearer, browser } = await setup();
    for (const [token, label] of [
      [phone, /a device/],
      [logs, /reading logs/],
    ] as const) {
      const posted = await request(app).post("/api/watches").set(bearer(token)).send(movieEvent());
      expect(posted.status).toBe(403);
      expect(posted.body.error).toMatch(label);
      const pinged = await request(app)
        .post("/api/watches/ping")
        .set(bearer(token))
        .send({ outboxQueued: 0, deadLetters: 0, lastError: null });
      expect(pinged.status).toBe(403);
    }
    const inbox = (await browser.get("/api/watches").expect(200)).body;
    expect(inbox.toRate).toEqual([]);
  });

  it("AC1.8: a Jellyfin token used elsewhere is refused with a message naming the Jellyfin plugin", async () => {
    const { app, jellyfin, bearer } = await setup();
    const res = await request(app).post("/api/voice").set(bearer(jellyfin)).send({ text: "add milk to shopping" });
    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/Jellyfin/);
  });

  it("AC1.8: an unknown token on the intake is a 401", async () => {
    const { app, bearer } = await setup();
    const res = await request(app).post("/api/watches").set(bearer("hub_not-a-real-token")).send(movieEvent());
    expect(res.status).toBe(401);
  });

  it("AC1.8: a Jellyfin token is refused on every inbox route, and changes nothing", async () => {
    const { app, jellyfin, bearer, browser } = await setup();
    const id = (await request(app).post("/api/watches").set(bearer(jellyfin)).send(movieEvent())).body.id;
    const auth = bearer(jellyfin);

    const attempts = [
      request(app).get("/api/watches").set(auth),
      request(app).get("/api/watches/health").set(auth),
      request(app).get(`/api/watches/${id}`).set(auth),
      request(app).get(`/api/watches/${id}/poster`).set(auth),
      request(app).post(`/api/watches/${id}/resolve`).set(auth).send({ rating: 5 }),
      request(app).post(`/api/watches/${id}/discard`).set(auth),
      request(app).post("/api/watches/bulk").set(auth).send({ action: "log", ids: [id] }),
    ];
    for (const attempt of attempts) {
      expect([401, 403]).toContain((await attempt).status);
    }

    const watch = (await browser.get(`/api/watches/${id}`).expect(200)).body;
    expect(watch.status).toBe("pending");
  });

  it("AC1.8: a Jellyfin token is refused off /api/watches", async () => {
    const { app, jellyfin, bearer } = await setup();
    expect((await request(app).get("/api/entities/search?category=movie").set(bearer(jellyfin))).status).toBe(401);
    expect((await request(app).get("/api/device-tokens").set(bearer(jellyfin))).status).toBe(401);
  });

  it("AC1.8: a signed-in browser uses the inbox, and with no session it's a 401", async () => {
    const { app, jellyfin, bearer, browser } = await setup();
    const id = (await request(app).post("/api/watches").set(bearer(jellyfin)).send(movieEvent())).body.id;

    expect((await request(app).get("/api/watches")).status).toBe(401);
    expect((await browser.get("/api/watches")).body.toRate.map((w: { id: number }) => w.id)).toEqual([id]);
    expect((await browser.post(`/api/watches/${id}/resolve`).send({ rating: 3 })).status).toBe(200);
    expect((await browser.get("/api/watches/health")).status).toBe(200);
  });
});
