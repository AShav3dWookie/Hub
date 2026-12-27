import { test, expect, type APIRequestContext } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { readStore, syncFromSettings } from "./helpers/app";
import { addLog, assertReplicaClean, bootstrap, feedWhere, openEntity } from "./helpers/writes";

/**
 * AC4.14 (jellyfin-watch-logging slice 4): a TV log's season in the built app on the phone layout.
 * Added with a season online and offline, it shows "S<n>" on its show's page and reaches the hub;
 * a finished season posted the way the plugin posts one is rated from the inbox and logged on the
 * show with that season and the watched year.
 */

const unique = (prefix: string) => `${prefix} ${randomUUID().slice(0, 8)}`;

/** The show's TV log rows in the change feed, once one exists. */
async function feedLogsFor(request: APIRequestContext, title: string) {
  const feed = await feedWhere(request, (f) =>
    f.entities.some((e) => e.title === title && f.logs.some((l) => l.entityId === e.id)),
  );
  const entity = feed.entities.find((e) => e.title === title);
  expect(entity, `${title} reached the hub`).toBeDefined();
  return feed.logs.filter((l) => l.entityId === entity!.id);
}

test.describe("a TV log's season", () => {
  test.beforeEach(async ({ page }) => {
    await bootstrap(page);
  });

  test("AC4.14: a TV log added with season 2 shows S2 on its page and reaches the hub with it", async ({ page }) => {
    const title = unique("E2E Show");
    await addLog(page, "tv", { title, year: "2026", rating: 4, season: 2 });

    await openEntity(page, title);
    await expect(page.getByText(/\bS2\b/)).toBeVisible();

    await syncFromSettings(page);
    const logs = await feedLogsFor(page.request, title);
    expect(logs.map((l) => l.season)).toEqual([2]);
  });

  test("AC4.14: a season added offline shows S3 at once, and lands on the hub after sync", async ({ page, context }) => {
    const title = unique("E2E Offline Show");
    await context.setOffline(true);
    await addLog(page, "tv", { title, year: "2026", season: 3 });

    const queued = await readStore<{ type: string; payload: { season?: number | null } }>(page, "logger", "outbox");
    expect(queued.find((e) => e.type === "log.create")?.payload.season).toBe(3);
    await openEntity(page, title);
    await expect(page.getByText(/\bS3\b/)).toBeVisible();

    await context.setOffline(false);
    await syncFromSettings(page);
    const logs = await feedLogsFor(page.request, title);
    expect(logs.map((l) => l.season)).toEqual([3]);
    await assertReplicaClean(page);
  });
});

test("AC4.14: a finished season posted with a Jellyfin token is rated from the inbox and logged with its season and year", async ({
  page,
  request,
}) => {
  const minted = await request.post("/api/device-tokens", { data: { name: unique("Jellyfin (e2e seasons)"), scope: "jellyfin" } });
  expect(minted.status()).toBe(201);
  const { token } = (await minted.json()) as { token: string };

  const title = unique("E2E Series");
  const seasonId = randomUUID().replace(/-/g, "");
  const posted = await request.post("/api/watches", {
    headers: { Authorization: `Bearer ${token}`, "User-Agent": "jellyfin-hub-logger/1.0.0.0" },
    data: {
      eventKey: `tv_season:e2e0000000000000000000000000000:${seasonId}:2026-07-15T23:30:00Z`,
      kind: "tv_season",
      watchedAt: "2026-07-15T23:30:00Z",
      backfill: false,
      title,
      year: 2022,
      season: 2,
      episodeCount: 2,
      runtimeMinutes: null,
      externalIds: { tmdb: null, imdb: null, tvdb: null },
      jellyfin: { itemId: seasonId, seriesId: randomUUID().replace(/-/g, ""), userName: "e2e" },
    },
  });
  expect(posted.status()).toBe(201);
  const { id } = (await posted.json()) as { id: number };

  // The inbox row names the series and its season, and opens the rate screen.
  await page.goto("/watches");
  const row = page.getByRole("link", { name: new RegExp(title) });
  await expect(row).toContainText(/\bS2\b/);
  await row.click();
  await expect(page).toHaveURL(new RegExp(`/watches/${id}$`));
  await expect(page.getByRole("heading", { level: 1, name: new RegExp(title) })).toBeVisible();

  await page.getByRole("radio", { name: "3 stars" }).click();
  await page.getByRole("button", { name: "Log", exact: true }).click();
  await expect(page).toHaveURL(/\/watches$/);

  // The hub logged it on a TV show of that title, with the season and the watched year.
  const watch = (await (await request.get(`/api/watches/${id}`)).json()) as {
    status: string;
    entity: { id: number; title: string } | null;
  };
  expect(watch.status).toBe("logged");
  const entity = (await (await request.get(`/api/entities/${watch.entity!.id}`)).json()) as {
    category: string;
    title: string;
    logs: { season: number | null; date: string; rating: number | null }[];
  };
  expect(entity).toMatchObject({ category: "tv", title });
  expect(entity.logs).toEqual([expect.objectContaining({ season: 2, date: "2026-01-01", rating: 3 })]);

  await page.goto(`/entity/${watch.entity!.id}`);
  await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible();
  await expect(page.getByText(/\bS2\b/)).toBeVisible();
  await expect(page.getByText("2026", { exact: false }).first()).toBeVisible();
});
