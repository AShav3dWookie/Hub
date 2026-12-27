import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import fs from "node:fs";
import request from "supertest";
import bcrypt from "bcryptjs";
import { createTestDb } from "../testUtils/testDb.js";
import { PROGRESS_CONTRACT_EXAMPLE, SEASON_CONTRACT_EXAMPLE, tempPhotosDir } from "../testUtils/watchFixtures.js";

/**
 * The Jellyfin plugin contract (docs/jellyfin.md), hub side, slice 4's additions: the `tv_season`
 * example and `PUT /api/watches/progress`, with auth on as in production and the plugin's own
 * headers. The plugin's side is `HubContractTests` in jellyfin-hub-logger (`e2e/contract.sh`).
 */
describe("the Jellyfin plugin contract (docs/jellyfin.md): seasons and progress", () => {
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

  async function plugin() {
    process.env.AUTH_ENABLED = "true";
    process.env.AUTH_PASSWORD_HASH = await bcrypt.hash("correct-horse", 4);
    ctx = createTestDb();
    photosDir = tempPhotosDir();
    const { createApp } = await import("../app.js");
    const { createDeviceToken, revokeDeviceToken } = await import("../services/deviceTokensService.js");
    const app = createApp(ctx.db, photosDir, { vapidPublicKey: "public-key", sendPush: vi.fn(async () => "ok" as const) }, null);
    const jellyfin = createDeviceToken(ctx.db, "Jellyfin", "jellyfin");
    const headers = (token: string) => ({
      Authorization: `Bearer ${token}`,
      "User-Agent": "jellyfin-hub-logger/1.0.0.0",
    });
    const send = (body: unknown, token = jellyfin.token) =>
      request(app).post("/api/watches").set(headers(token)).send(body as object);
    const progress = (body: unknown, token = jellyfin.token) =>
      request(app).put("/api/watches/progress").set(headers(token)).send(body as object);
    return { app, ctx, jellyfin, send, progress, createDeviceToken, revokeDeviceToken };
  }

  it("AC4.5: 201 { id, status } for the documented season example, and 200 for its repeat", async () => {
    const { send } = await plugin();
    const res = await send(SEASON_CONTRACT_EXAMPLE);
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ id: expect.any(Number), status: "pending" });

    const again = await send(SEASON_CONTRACT_EXAMPLE);
    expect(again.status).toBe(200);
    expect(again.body).toEqual({ id: res.body.id, status: "pending" });
  });

  it("AC4.5: 400 { error, details } for a season without its season number or series id", async () => {
    const { send } = await plugin();
    for (const body of [
      { ...SEASON_CONTRACT_EXAMPLE, eventKey: `${SEASON_CONTRACT_EXAMPLE.eventKey}-a`, season: null },
      {
        ...SEASON_CONTRACT_EXAMPLE,
        eventKey: `${SEASON_CONTRACT_EXAMPLE.eventKey}-b`,
        jellyfin: { ...SEASON_CONTRACT_EXAMPLE.jellyfin, seriesId: null },
      },
    ]) {
      const res = await send(body);
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ error: expect.any(String), details: expect.anything() });
    }
  });

  it("AC4.7: 204 with no body for the documented progress example", async () => {
    const { progress } = await plugin();
    const res = await progress(PROGRESS_CONTRACT_EXAMPLE);
    expect(res.status).toBe(204);
    expect(res.text).toBe("");
  });

  it("AC4.7: progress unknown fields are ignored (changes are additive)", async () => {
    const { progress } = await plugin();
    expect((await progress({ ...PROGRESS_CONTRACT_EXAMPLE, addedInPluginV2: { anything: true } })).status).toBe(204);
  });

  it("AC4.7: progress follows the status table: 400 invalid, 401 revoked, 403 other scope, 413 too large", async () => {
    const { progress, ctx: { db }, jellyfin, createDeviceToken, revokeDeviceToken } = await plugin();

    const invalid = await progress({ ...PROGRESS_CONTRACT_EXAMPLE, season: 0 });
    expect(invalid.status).toBe(400);
    expect(invalid.body).toMatchObject({ error: expect.any(String) });

    const big = await progress({ ...PROGRESS_CONTRACT_EXAMPLE, seriesTitle: "x".repeat(1_100_000) });
    expect(big.status).toBe(413);
    expect(big.body).toMatchObject({ error: expect.any(String) });

    const device = createDeviceToken(db, "Phone", "device");
    const other = await progress(PROGRESS_CONTRACT_EXAMPLE, device.token);
    expect(other.status).toBe(403);
    expect(other.body).toMatchObject({ error: expect.any(String) });

    revokeDeviceToken(db, jellyfin.id);
    const revoked = await progress(PROGRESS_CONTRACT_EXAMPLE);
    expect(revoked.status).toBe(401);
    expect(revoked.body).toMatchObject({ error: expect.any(String) });
  });

  it("AC4.7: progress with no token is refused when auth is on", async () => {
    const { app } = await plugin();
    const res = await request(app).put("/api/watches/progress").send(PROGRESS_CONTRACT_EXAMPLE);
    expect(res.status).toBe(401);
  });

  it("AC4.5, AC4.7: docs/jellyfin.md documents the season example and the progress endpoint", () => {
    const doc = fs.readFileSync(new URL("../../../docs/jellyfin.md", import.meta.url), "utf8");
    expect(doc).toContain("PUT /api/watches/progress");
    expect(doc).toContain('"kind": "tv_season"');
    expect(doc).toMatch(/Response \*\*204\*\*/);
    expect(doc).not.toMatch(/not available yet/i);
    expect(doc).not.toMatch(/accepts `"movie"` only/);
  });
});
