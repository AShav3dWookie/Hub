import { describe, it, expect, beforeEach } from "vitest";
import { applyLocalMutation } from "./localMutations.js";
import { listOutbox } from "./outbox.js";
import { buildSnapshot, loadSnapshot } from "./snapshot.js";
import * as q from "./queries.js";
import { makeEntity, makeLog, resetFixtureCounters, seedLocalDb } from "../test/seedLocalDb.js";

/**
 * Slice 4 (jellyfin-watch-logging), AC4.2, the offline side: the replica reads a TV log's season
 * (a row synced before seasons existed reads as none), and an offline create or edit keeps it, with
 * the server's rule that an edit leaving it out keeps it.
 */

/** The seasons of an entity's logs as the offline read shows them, newest first. */
async function seasonsOn(entityId: number): Promise<(number | null)[]> {
  const detail = q.getEntityDetail(await loadSnapshot(), entityId);
  if (detail.type !== "entity") throw new Error("expected an entity");
  return detail.logs.map((l) => l.season);
}

describe("a TV log's season offline", () => {
  beforeEach(() => resetFixtureCounters());

  it("AC4.2: the replica reads a TV log's season, and a row from before seasons as none", () => {
    const show = makeEntity({ title: "Severance", category: "tv" });
    const old = makeLog({ entityId: show.id, date: "2025-01-01" });
    expect("season" in old).toBe(false);
    const withSeason = makeLog({ entityId: show.id, date: "2026-01-01", season: 2 });

    const snap = buildSnapshot(
      { entities: [show], logs: [old, withSeason], photos: [], albums: [], notes: [] },
      new Date("2026-06-15T12:00:00.000Z"),
    );
    const detail = q.getEntityDetail(snap, show.id);
    if (detail.type !== "entity") throw new Error("expected an entity");
    expect(detail.logs.map((l) => [l.date, l.season])).toEqual([
      ["2026-01-01", 2],
      ["2025-01-01", null],
    ]);
  });

  it("AC4.2: an offline-created TV log shows its season and queues it for the hub", async () => {
    await seedLocalDb({ entities: [makeEntity({ id: 3, title: "Severance", category: "tv" })] });

    await applyLocalMutation({
      type: "log.create",
      input: { entityId: 3, rating: 4, date: "2026-01-01", notes: null, people: [], season: 2 },
    });

    expect(await seasonsOn(3)).toEqual([2]);
    const create = (await listOutbox()).find((e) => e.type === "log.create");
    expect(create?.payload).toMatchObject({ season: 2 });
  });

  it("AC4.2: an offline edit changes the season, and one that leaves it out keeps it", async () => {
    await seedLocalDb({
      entities: [makeEntity({ id: 3, title: "Severance", category: "tv" })],
      logs: [makeLog({ id: 5, entityId: 3, date: "2026-01-01", season: 2 })],
    });
    const base = { logId: 5, rating: 4, date: "2026-01-01", notes: null, people: [] };

    await applyLocalMutation({ type: "log.update", input: base });
    expect(await seasonsOn(3)).toEqual([2]);
    expect("season" in ((await listOutbox())[0].payload as object)).toBe(false);

    await applyLocalMutation({ type: "log.update", input: { ...base, season: 3 } });
    await applyLocalMutation({ type: "log.update", input: { ...base, notes: "rewatch" } });
    expect(await seasonsOn(3)).toEqual([3]);
    // Folded into one envelope, and the later edit didn't lose the earlier season.
    const envs = await listOutbox();
    expect(envs).toHaveLength(1);
    expect(envs[0].payload).toMatchObject({ season: 3, notes: "rewatch" });
  });

  it("AC4.2: an offline edit can clear the season", async () => {
    await seedLocalDb({
      entities: [makeEntity({ id: 3, title: "Severance", category: "tv" })],
      logs: [makeLog({ id: 5, entityId: 3, date: "2026-01-01", season: 2 })],
    });

    await applyLocalMutation({
      type: "log.update",
      input: { logId: 5, rating: 4, date: "2026-01-01", notes: null, people: [], season: null },
    });

    expect(await seasonsOn(3)).toEqual([null]);
    expect((await listOutbox())[0].payload).toMatchObject({ season: null });
  });
});
