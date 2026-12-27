import { describe, it, expect, afterEach } from "vitest";
import request from "supertest";
import { createTestDb } from "../testUtils/testDb.js";
import { createApp } from "../app.js";
import { createLog, getLogById } from "../services/logService.js";
import type { MutationEnvelope, MutationResult, SyncChangesResponse } from "@logger/shared";

/**
 * Slice 4 (jellyfin-watch-logging), AC4.2, hub side: a TV log's season goes out in the change
 * feed and comes back in through the offline write replay, with the same "absent keeps it" rule
 * as the log routes.
 */
describe("a TV log's season through sync", () => {
  let ctx: ReturnType<typeof createTestDb>;
  afterEach(() => ctx?.cleanup());

  function setup() {
    ctx = createTestDb();
    return createApp(ctx.db);
  }

  const changes = async (app: ReturnType<typeof createApp>) => {
    const res = await request(app).get("/api/sync/changes?since=0");
    expect(res.status).toBe(200);
    return res.body as SyncChangesResponse;
  };

  const mutate = async (app: ReturnType<typeof createApp>, mutations: MutationEnvelope[]): Promise<MutationResult[]> => {
    const res = await request(app).post("/api/sync/mutations").send({ mutations });
    expect(res.status).toBe(200);
    return res.body.results as MutationResult[];
  };

  it("AC4.2: the change feed carries a TV log's season, and null for a log without one", async () => {
    const app = setup();
    createLog(ctx.db, { category: "movie", title: "Heat", rating: 4, date: "2026-01-01", notes: null, people: [] });
    createLog(ctx.db, { category: "tv", title: "Severance", rating: 4, date: "2026-01-01", notes: null, people: [], season: 2 });

    const feed = await changes(app);
    expect(feed.changes.logs.map((l) => l.season ?? null)).toEqual([null, 2]);
    expect(feed.changes.logs[1].season).toBe(2);
  });

  it("AC4.2: an offline-created TV log keeps its season when it reaches the hub", async () => {
    const app = setup();
    const results = await mutate(app, [
      { mutationId: "e1", type: "entity.create", tempId: -1, payload: { category: "tv", title: "Severance" } },
      {
        mutationId: "l1",
        type: "log.create",
        tempId: -2,
        payload: { entityId: -1, rating: 4, date: "2026-01-01", notes: null, people: [], season: 2 },
      },
    ]);

    expect(results.map((r) => r.status)).toEqual(["applied", "applied"]);
    const logId = results[1].idMap?.[-2];
    expect(getLogById(ctx.db, logId!).season).toBe(2);
  });

  it("AC4.2: an offline edit changes the season, and one that leaves it out keeps it", async () => {
    const app = setup();
    const log = createLog(ctx.db, {
      category: "tv",
      title: "Severance",
      rating: 4,
      date: "2026-01-01",
      notes: null,
      people: [],
      season: 2,
    });
    const base = { logId: log.id, rating: 5, date: "2026-01-01", notes: null, people: [] };

    await mutate(app, [{ mutationId: "u1", type: "log.update", payload: base }]);
    expect(getLogById(ctx.db, log.id)).toMatchObject({ rating: 5, season: 2 });

    await mutate(app, [{ mutationId: "u2", type: "log.update", payload: { ...base, season: 3 } }]);
    expect(getLogById(ctx.db, log.id).season).toBe(3);
  });

  it("AC4.2: an offline write with an invalid season is refused and changes nothing", async () => {
    const app = setup();
    const log = createLog(ctx.db, {
      category: "tv",
      title: "Severance",
      rating: 4,
      date: "2026-01-01",
      notes: null,
      people: [],
      season: 2,
    });

    const res = await request(app)
      .post("/api/sync/mutations")
      .send({
        mutations: [
          {
            mutationId: "bad",
            type: "log.update",
            payload: { logId: log.id, rating: 4, date: "2026-01-01", notes: null, people: [], season: 0 },
          },
        ],
      });

    const refused = res.status === 400 || (res.body.results as MutationResult[] | undefined)?.[0]?.status === "error";
    expect(refused).toBe(true);
    expect(getLogById(ctx.db, log.id).season).toBe(2);
  });
});
