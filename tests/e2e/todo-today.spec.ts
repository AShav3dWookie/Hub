import { test, expect } from "@playwright/test";
import type { TodayTodoDTO } from "@logger/shared";
import { bootstrap, feedWhere } from "./helpers/writes";

/**
 * The day's one thing to do (#27) on the To-do screen: the Today card shows the hub's pick (the
 * same one the 8am notification names), Skip moves on and Done ticks it off everywhere.
 *
 * The notification's own buttons run in the service worker and need a real push; sw.test.ts
 * covers them. This spec uses the card, which calls the same endpoints.
 */

test.beforeEach(async ({ page }) => bootstrap(page));

test("the Today card shows the hub's pick, skips to another, and Done ticks it off", async ({ page }) => {
  const today = async () => (await (await page.request.get("/api/todo/today")).json()) as TodayTodoDTO;
  const first = await today();
  test.skip(!first.item, "today's pick was already used up by an earlier run against this hub");

  await page.goto("/todo");
  const card = page.getByRole("region", { name: "Today's one thing" });
  await expect(card).toContainText(first.item!.text);

  await card.getByRole("button", { name: "Skip" }).click();
  const second = await today();
  expect(second.item?.id).not.toBe(first.item!.id);
  await expect(card).toContainText(second.item!.text);
  // Skipping leaves it on the list.
  await expect(page.getByRole("button", { name: `Remove ${first.item!.text}` })).toBeVisible();

  await card.getByRole("button", { name: "Done" }).click();
  await expect(card).toContainText("Done for today");
  await expect(page.getByRole("button", { name: `Remove ${second.item!.text}` })).toHaveCount(0);

  const feed = await feedWhere(page.request, (f) => !f.listItems.some((i) => i.id === second.item!.id));
  expect(feed.listItems.some((i) => i.id === second.item!.id)).toBe(false);
  expect(await today()).toEqual({ item: null, done: true });
});
