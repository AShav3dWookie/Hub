import { test, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";

/**
 * The Jellyfin intake against the built app (`index.ts`, the real body parsers, sharp in the build):
 * what the plugin does, with a token minted the way Settings → Devices mints one. No screens yet;
 * slice 3's `watches.spec.ts` drives the inbox.
 */

/** A 60×90 JPEG: a poster small enough to read, real enough for sharp. */
const POSTER_JPEG =
  "/9j/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCABaADwDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAT/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAAb/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCkBBLYAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAB//2Q==";

test("AC1.25: the built hub takes a watch from a Jellyfin token, knows it on a repeat, and serves its poster", async ({
  request,
}) => {
  const minted = await request.post("/api/device-tokens", { data: { name: "Jellyfin (e2e)", scope: "jellyfin" } });
  expect(minted.status()).toBe(201);
  const { token } = (await minted.json()) as { token: string };
  const plugin = { Authorization: `Bearer ${token}`, "User-Agent": "jellyfin-hub-logger/1.0.0.0" };

  const itemId = randomUUID().replace(/-/g, "");
  const event = {
    eventKey: `movie:e2e0000000000000000000000000000:${itemId}:2026-12-15T22:41:07Z`,
    kind: "movie",
    watchedAt: "2026-12-15T22:41:07Z",
    backfill: false,
    title: `E2E Film ${itemId.slice(0, 6)}`,
    year: 2024,
    season: null,
    episodeCount: null,
    runtimeMinutes: 120,
    externalIds: { tmdb: null, imdb: null, tvdb: null },
    jellyfin: { itemId, seriesId: null, userName: "e2e" },
    poster: { contentType: "image/jpeg", base64: POSTER_JPEG },
  };

  const first = await request.post("/api/watches", { headers: plugin, data: event });
  expect(first.status()).toBe(201);
  const { id } = (await first.json()) as { id: number };

  const repeat = await request.post("/api/watches", { headers: plugin, data: event });
  expect(repeat.status()).toBe(200);
  expect(await repeat.json()).toEqual({ id, status: "pending" });

  const watch = await (await request.get(`/api/watches/${id}`)).json();
  expect(watch.posterUrl).toBe(`/api/watches/${id}/poster`);
  const poster = await request.get(watch.posterUrl);
  expect(poster.status()).toBe(200);
  expect(poster.headers()["content-type"]).toMatch(/^image\/webp/);
  // RIFF....WEBP
  const bytes = await poster.body();
  expect(bytes.subarray(0, 4).toString("ascii")).toBe("RIFF");
  expect(bytes.subarray(8, 12).toString("ascii")).toBe("WEBP");
});
