import { test, expect, type APIRequestContext, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { gotoHome } from "./helpers/app";

/**
 * AC3.10: the Jellyfin watch flow in the built app. A token minted in Settings, a watch posted with
 * it the way the plugin posts one, then the phone's side: Home's card, the inbox, the rate screen,
 * and the log on the entity page. A second watch is discarded and leaves no log.
 */

/** Mints a Jellyfin token through Settings → Devices, as the user does, and returns it. */
async function mintTokenInSettings(page: Page, name: string): Promise<string> {
  await page.goto("/settings");
  const devices = page.getByRole("heading", { name: "Devices" }).locator("..");
  await devices.getByRole("textbox", { name: "New device name" }).fill(name);
  await devices.getByRole("combobox", { name: "What the token can do" }).selectOption("jellyfin");
  await devices.getByRole("button", { name: "Add device" }).click();
  const token = devices.getByRole("textbox", { name: `Token for ${name}` });
  await expect(token).toHaveValue(/^hub_/);
  return token.inputValue();
}

/** Posts a finished movie as the plugin would; returns the watch id. */
async function postWatch(request: APIRequestContext, token: string, title: string, watchedAt: string): Promise<number> {
  const itemId = randomUUID().replace(/-/g, "");
  const res = await request.post("/api/watches", {
    headers: { Authorization: `Bearer ${token}`, "User-Agent": "jellyfin-hub-logger/1.0.0.0" },
    data: {
      eventKey: `movie:e2e0000000000000000000000000000:${itemId}:${watchedAt.replace(/\.\d+Z$/, "Z")}`,
      kind: "movie",
      watchedAt,
      backfill: false,
      title,
      year: 2024,
      season: null,
      episodeCount: null,
      runtimeMinutes: 101,
      externalIds: { tmdb: null, imdb: null, tvdb: null },
      jellyfin: { itemId, seriesId: null, userName: "e2e" },
    },
  });
  expect(res.status()).toBe(201);
  return ((await res.json()) as { id: number }).id;
}

test("AC3.10: a watch posted with a Jellyfin token is rated 4 stars from the inbox and logged on the right date", async ({
  page,
  request,
}) => {
  const token = await mintTokenInSettings(page, "Jellyfin (e2e)");
  const title = `E2E Watch ${randomUUID().slice(0, 8)}`;
  // 23:30 UTC on 15 July is 00:30 on the 16th in London (BST): the log takes the local day.
  const id = await postWatch(request, token, title, "2026-07-15T23:30:00Z");

  // Home: "N to rate", N being what the hub has to rate.
  const inbox = (await (await request.get("/api/watches")).json()) as { toRate: unknown[] };
  await gotoHome(page);
  const card = page.getByRole("link", { name: new RegExp(`\\b${inbox.toRate.length} to rate`) });
  await expect(card).toBeVisible();
  await card.click();
  await expect(page).toHaveURL(/\/watches$/);

  // The inbox lists it; its row opens the rate screen.
  await page.getByRole("link", { name: new RegExp(title) }).click();
  await expect(page).toHaveURL(new RegExp(`/watches/${id}$`));
  await expect(page.getByRole("heading", { level: 1, name: new RegExp(title) })).toBeVisible();
  await expect(page.getByText(new RegExp(`New:\\s*${title}`))).toBeVisible();

  await page.getByRole("radio", { name: "4 stars" }).click();
  await page.getByRole("button", { name: "Log", exact: true }).click();
  await expect(page).toHaveURL(/\/watches$/);
  await expect(page.getByRole("link", { name: new RegExp(title) })).toHaveCount(0);

  // The hub logged it, to a new film of that title.
  const watch = (await (await request.get(`/api/watches/${id}`)).json()) as {
    status: string;
    entity: { id: number; title: string } | null;
    logId: number | null;
  };
  expect(watch.status).toBe("logged");
  expect(watch.entity?.title).toBe(title);
  expect(watch.logId).not.toBeNull();

  // And the entity page shows the log with that rating and the local date.
  await page.goto(`/entity/${watch.entity!.id}`);
  await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible();
  await expect(page.getByText("2026-07-16")).toBeVisible();
  await expect(page.getByRole("radio", { name: "4 stars" }).first()).toHaveAttribute("aria-checked", "true");
  await expect(page.getByRole("radio", { name: "5 stars" }).first()).toHaveAttribute("aria-checked", "false");
});

test("AC3.10: a watch discarded with \"Don't log\" leaves no log", async ({ page, request }) => {
  const token = await mintTokenInSettings(page, "Jellyfin (e2e discard)");
  const title = `E2E Skip ${randomUUID().slice(0, 8)}`;
  const id = await postWatch(request, token, title, "2026-07-10T20:00:00Z");

  await page.goto(`/watches/${id}`);
  await expect(page.getByRole("heading", { level: 1, name: new RegExp(title) })).toBeVisible();
  await page.getByRole("button", { name: "Don't log" }).click();
  await expect(page).toHaveURL(/\/watches$/);
  await expect(page.getByRole("link", { name: new RegExp(title) })).toHaveCount(0);

  const watch = (await (await request.get(`/api/watches/${id}`)).json()) as { status: string; logId: number | null };
  expect(watch).toMatchObject({ status: "discarded", logId: null });
  const search = await request.get(`/api/search?q=${encodeURIComponent(title)}`);
  expect(search.ok()).toBe(true);
  expect(JSON.stringify(await search.json())).not.toContain(title);

  // Opening it again shows the outcome, with nothing left to press.
  await page.goto(`/watches/${id}`);
  await expect(page.getByText("Not logged")).toBeVisible();
  await expect(page.getByRole("button", { name: "Don't log" })).toHaveCount(0);
});
