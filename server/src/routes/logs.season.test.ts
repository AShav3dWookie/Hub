import { describe, it, expect, afterEach } from "vitest";
import request from "supertest";
import { createTestDb } from "../testUtils/testDb.js";
import { createApp } from "../app.js";

/**
 * Slice 4 (jellyfin-watch-logging), AC4.1: a TV log's season, through the log routes. It copies the
 * appointment time's rules (823b73e): kept only for categories with `hasSeason`, and an update that
 * leaves it out keeps it, so a client from before seasons can't wipe one.
 */
describe("a TV log's season", () => {
  let ctx: ReturnType<typeof createTestDb>;
  afterEach(() => ctx?.cleanup());

  function setup() {
    ctx = createTestDb();
    return createApp(ctx.db);
  }

  const tv = (season?: number | null) => ({
    category: "tv",
    title: "Severance",
    rating: 4,
    date: "2026-01-01",
    notes: null,
    people: [],
    ...(season === undefined ? {} : { season }),
  });
  const edit = (season?: number | null) => ({
    rating: 4,
    date: "2026-01-01",
    notes: null,
    people: [],
    ...(season === undefined ? {} : { season }),
  });

  it("AC4.1: a TV log is created with its season, returned in the log and on its entity", async () => {
    const app = setup();
    const res = await request(app).post("/api/logs").send(tv(3));
    expect(res.status).toBe(201);
    expect(res.body.season).toBe(3);

    const entity = await request(app).get(`/api/entities/${res.body.entityId}`);
    expect(entity.status).toBe(200);
    expect(entity.body.logs.map((l: { season: number | null }) => l.season)).toEqual([3]);
    expect((await request(app).get(`/api/logs/${res.body.id}`)).body.season).toBe(3);
  });

  it("AC4.1: a TV log without a season has season null", async () => {
    const app = setup();
    const res = await request(app).post("/api/logs").send(tv());
    expect(res.status).toBe(201);
    expect(res.body.season).toBeNull();
  });

  it("AC4.1: an update changes the season, or clears it with null", async () => {
    const app = setup();
    const { body: log } = await request(app).post("/api/logs").send(tv(3));

    const changed = await request(app).put(`/api/logs/${log.id}`).send(edit(4));
    expect(changed.status).toBe(200);
    expect(changed.body.season).toBe(4);

    const cleared = await request(app).put(`/api/logs/${log.id}`).send(edit(null));
    expect(cleared.body.season).toBeNull();
    expect((await request(app).get(`/api/logs/${log.id}`)).body.season).toBeNull();
  });

  it("AC4.1: an update that leaves the season out keeps it", async () => {
    const app = setup();
    const { body: log } = await request(app).post("/api/logs").send(tv(3));

    const res = await request(app).put(`/api/logs/${log.id}`).send(edit());
    expect(res.status).toBe(200);
    expect(res.body.season).toBe(3);
  });

  it("AC4.1: the server nulls a season on any other category, on create and on update", async () => {
    const app = setup();
    for (const category of ["movie", "book", "game", "eating_out", "hang_out", "appointment"]) {
      const res = await request(app)
        .post("/api/logs")
        .send({ ...tv(2), category, title: `Not a show (${category})`, rating: null });
      expect(res.status, category).toBe(201);
      expect(res.body.season, category).toBeNull();

      const updated = await request(app).put(`/api/logs/${res.body.id}`).send({ ...edit(2), rating: null });
      expect(updated.body.season, category).toBeNull();
    }
  });

  it("AC4.1: a season against an existing TV entity is kept", async () => {
    const app = setup();
    const { body: first } = await request(app).post("/api/logs").send(tv(1));
    const res = await request(app)
      .post("/api/logs")
      .send({ entityId: first.entityId, rating: 5, date: "2027-01-01", notes: null, people: [], season: 2 });
    expect(res.status).toBe(201);
    expect(res.body.season).toBe(2);
  });

  it.each([0, -1, 1.5, "3"])("AC4.1: a season of %j is a 400 and creates nothing", async (season) => {
    const app = setup();
    const res = await request(app).post("/api/logs").send({ ...tv(), season });
    expect(res.status).toBe(400);
    expect((await request(app).get("/api/entities/search?category=tv&q=Severance")).body).toEqual([]);
  });

  it("AC4.1: an update with an invalid season is a 400 and changes nothing", async () => {
    const app = setup();
    const { body: log } = await request(app).post("/api/logs").send(tv(3));
    expect((await request(app).put(`/api/logs/${log.id}`).send(edit(0))).status).toBe(400);
    expect((await request(app).get(`/api/logs/${log.id}`)).body.season).toBe(3);
  });
});
