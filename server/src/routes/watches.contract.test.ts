import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import fs from "node:fs";
import request from "supertest";
import bcrypt from "bcryptjs";
import { createTestDb } from "../testUtils/testDb.js";
import { CONTRACT_EXAMPLE, tempPhotosDir } from "../testUtils/watchFixtures.js";

/**
 * The Jellyfin plugin contract (docs/jellyfin.md), hub side. Auth is on, as in production, and
 * every call is the plugin's: a `jellyfin` token, its User-Agent, the documented example body.
 * One test per row of the status table. The plugin's side is `HubContractTests` in
 * jellyfin-hub-logger, run by its `e2e/contract.sh` against a hub built from this repo.
 */
describe("the Jellyfin plugin contract (docs/jellyfin.md)", () => {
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
    const ping = (body: unknown, token = jellyfin.token) =>
      request(app).post("/api/watches/ping").set(headers(token)).send(body as object);
    return { app, ctx, jellyfin, send, ping, createDeviceToken, revokeDeviceToken };
  }

  it("AC1.24: 201 { id, status } for a new watch (the documented example)", async () => {
    const { send } = await plugin();
    const res = await send(CONTRACT_EXAMPLE);
    expect(res.status).toBe(201);
    expect(res.headers["content-type"]).toMatch(/application\/json/);
    expect(res.body).toEqual({ id: expect.any(Number), status: "pending" });
  });

  it("AC1.24: 200 { id, status } for a known eventKey", async () => {
    const { send } = await plugin();
    const first = await send(CONTRACT_EXAMPLE);
    const again = await send(CONTRACT_EXAMPLE);
    expect(again.status).toBe(200);
    expect(again.body).toEqual({ id: first.body.id, status: "pending" });
  });

  it("AC1.24: unknown fields are ignored (changes are additive)", async () => {
    const { send } = await plugin();
    const res = await send({ ...CONTRACT_EXAMPLE, addedInPluginV2: { anything: true } });
    expect(res.status).toBe(201);
  });

  it("AC1.24: the example with a poster, and with every optional field left out, are both accepted", async () => {
    const { send } = await plugin();
    const { eventKey, kind, watchedAt, title } = CONTRACT_EXAMPLE;
    expect((await send({ eventKey, kind, watchedAt, title })).status).toBe(201);
    const withPoster = {
      ...CONTRACT_EXAMPLE,
      eventKey: `${CONTRACT_EXAMPLE.eventKey}-poster`,
      poster: {
        contentType: "image/jpeg",
        base64:
          "/9j/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCABaADwDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAT/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAAb/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCkBBLYAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAB//2Q==",
      },
    };
    expect((await send(withPoster)).status).toBe(201);
  });

  it("AC1.24: 400 { error, details } for an invalid body", async () => {
    const { send } = await plugin();
    const res = await send({ ...CONTRACT_EXAMPLE, watchedAt: "last night" });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: expect.any(String), details: expect.anything() });
  });

  it("AC1.24: 400 { error } for malformed JSON", async () => {
    const { app, jellyfin } = await plugin();
    const res = await request(app)
      .post("/api/watches")
      .set("Authorization", `Bearer ${jellyfin.token}`)
      .set("Content-Type", "application/json")
      .send('{"eventKey":');
    expect(res.status).toBe(400);
    expect(res.body.error).toEqual(expect.any(String));
  });

  it("AC1.24: 401 { error } for a revoked token", async () => {
    const { send, ctx: { db }, jellyfin, revokeDeviceToken } = await plugin();
    revokeDeviceToken(db, jellyfin.id);
    const res = await send(CONTRACT_EXAMPLE);
    expect(res.status).toBe(401);
    expect(res.body.error).toEqual(expect.any(String));
  });

  it("AC1.24: 403 { error } for a token of another scope", async () => {
    const { send, ctx: { db }, createDeviceToken } = await plugin();
    const phone = createDeviceToken(db, "Pixel 6", "device");
    const res = await send(CONTRACT_EXAMPLE, phone.token);
    expect(res.status).toBe(403);
    expect(res.body.error).toEqual(expect.any(String));
  });

  it("AC1.24: 413 { error } for a body over 1 MB", async () => {
    const { send } = await plugin();
    const res = await send({ ...CONTRACT_EXAMPLE, poster: { contentType: "image/jpeg", base64: "A".repeat(1_100_000) } });
    expect(res.status).toBe(413);
    expect(res.body.error).toEqual(expect.any(String));
  });

  it("AC1.24: ping is a 200 { version }", async () => {
    const { ping } = await plugin();
    const res = await ping({ outboxQueued: 2, deadLetters: 0, lastError: null });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ version: expect.any(String) });
  });

  it("AC1.24: ping follows the same auth rows: 401 revoked, 403 other scope, 400 invalid", async () => {
    const { ping, ctx: { db }, jellyfin, createDeviceToken, revokeDeviceToken } = await plugin();
    expect((await ping({ outboxQueued: "lots" })).status).toBe(400);
    const logs = createDeviceToken(db, "Desktop PC", "logs");
    expect((await ping({ outboxQueued: 0, deadLetters: 0, lastError: null }, logs.token)).status).toBe(403);
    revokeDeviceToken(db, jellyfin.id);
    expect((await ping({ outboxQueued: 0, deadLetters: 0, lastError: null })).status).toBe(401);
  });

  it("AC1.24: docs/jellyfin.md documents both endpoints and every status in the table", () => {
    const doc = fs.readFileSync(new URL("../../../docs/jellyfin.md", import.meta.url), "utf8");
    for (const text of ["POST /api/watches", "POST /api/watches/ping", "eventKey", "jellyfin-hub-logger/"]) {
      expect(doc).toContain(text);
    }
    for (const status of ["201", "200", "400", "401", "403", "413", "5xx"]) {
      expect(doc).toMatch(new RegExp(`\\|\\s*${status}\\b`));
    }
  });
});
