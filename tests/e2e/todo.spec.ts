import { test, expect, type Page } from "@playwright/test";
import type { ListSummaryDTO } from "@logger/shared";
import { outboxCount, readStore, syncFromSettings } from "./helpers/app";
import { assertReplicaClean, bootstrap, feedWhere } from "./helpers/writes";

/**
 * The To-do screen (#25) in the built app: reached from the tab bar's second row, adding with a
 * priority, changing one, ticking one off — online and with no signal, then synced.
 *
 * Every spec shares one server, so each test's items carry its own tag.
 */

test.beforeEach(async ({ page }) => bootstrap(page));

const tagged = () => Date.now().toString(36);

/** Each priority section's heading and its items, top to bottom. */
async function sections(page: Page): Promise<[string, string[]][]> {
  const out: [string, string[]][] = [];
  for (const section of await page.getByRole("region").all()) {
    const heading = (await section.getByRole("heading").textContent()) ?? "";
    out.push([
      heading,
      await section
        .getByRole("listitem")
        .evaluateAll((rows) => rows.map((li) => li.querySelector("span")?.textContent ?? "")),
    ]);
  }
  return out;
}

const mine = (all: [string, string[]][], tag: string) =>
  all.map(([h, items]) => [h, items.filter((t) => t.endsWith(tag))] as [string, string[]]).filter(([, i]) => i.length);

async function todoListId(page: Page): Promise<number> {
  const lists = (await (await page.request.get("/api/lists?kind=todo")).json()) as ListSummaryDTO[];
  return lists[0].id;
}

test("To-do sits beside Shopping in the tab bar and opens straight onto the list", async ({ page }) => {
  await page.getByRole("button", { name: "More tabs" }).click();
  await page.getByRole("navigation", { name: "Navigation" }).getByRole("link", { name: "To-do" }).click();

  await expect(page).toHaveURL(/\/todo$/);
  await expect(page.getByRole("heading", { level: 1, name: "To-do" })).toBeVisible();
  await expect(page.getByRole("group", { name: "Priority" }).getByRole("button", { name: "Medium" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.getByRole("button", { name: "New list" })).toHaveCount(0);
});

test("add with a priority, change one and tick one off, and the hub agrees", async ({ page }) => {
  const tag = tagged();
  await page.goto("/todo");
  const field = page.getByRole("textbox", { name: "Add an item to To-do" });

  await field.fill(`Gutters ${tag}`);
  await field.press("Enter");
  await page.getByRole("button", { name: "High", exact: true }).click();
  await field.fill(`MOT ${tag}`);
  await field.press("Enter");
  await page.getByRole("button", { name: "Low", exact: true }).click();
  await field.fill(`Loft ${tag}`);
  await field.press("Enter");

  await expect.poll(async () => mine(await sections(page), tag)).toEqual([
    ["High", [`MOT ${tag}`]],
    ["Medium", [`Gutters ${tag}`]],
    ["Low", [`Loft ${tag}`]],
  ]);

  // Low steps up to Medium; then the high one is done.
  await page.getByRole("button", { name: `Loft ${tag}: Low priority. Tap to change` }).click();
  await page.getByRole("button", { name: `Remove MOT ${tag}` }).click();
  await expect.poll(async () => mine(await sections(page), tag)).toEqual([
    ["Medium", [`Gutters ${tag}`, `Loft ${tag}`]],
  ]);

  const id = await todoListId(page);
  const feed = await feedWhere(page.request, (f) =>
    f.listItems.some((i) => i.text === `Loft ${tag}` && i.priority === "medium") &&
    !f.listItems.some((i) => i.text === `MOT ${tag}`),
  );
  expect(feed.listItems.filter((i) => i.text?.endsWith(tag)).map((i) => [i.listId, i.text, i.priority])).toEqual([
    [id, `Gutters ${tag}`, "medium"],
    [id, `Loft ${tag}`, "medium"],
  ]);
  await assertReplicaClean(page);
});

test("offline: priorities set and changed with no signal hold across a reload, then sync", async ({
  page,
  context,
}) => {
  const tag = tagged();
  await page.goto("/todo");
  await page.getByRole("heading", { level: 1, name: "To-do" }).waitFor();

  await context.setOffline(true);
  const field = page.getByRole("textbox", { name: "Add an item to To-do" });
  await page.getByRole("button", { name: "High", exact: true }).click();
  await field.fill(`Passport ${tag}`);
  await field.press("Enter");
  await field.fill(`Shed ${tag}`);
  await field.press("Enter");
  // Two taps on one item: Medium → High → Low. One update is queued, folded into its create.
  await page.getByRole("button", { name: `Shed ${tag}: Medium priority. Tap to change` }).click();
  await page.getByRole("button", { name: `Shed ${tag}: High priority. Tap to change` }).click();
  await expect.poll(() => outboxCount(page)).toBe(2);

  await page.reload();
  await page.getByRole("heading", { level: 1, name: "To-do" }).waitFor();
  await expect.poll(async () => mine(await sections(page), tag)).toEqual([
    ["High", [`Passport ${tag}`]],
    ["Low", [`Shed ${tag}`]],
  ]);

  await context.setOffline(false);
  await syncFromSettings(page);
  const feed = await feedWhere(page.request, (f) => f.listItems.some((i) => i.text === `Shed ${tag}`));
  expect(feed.listItems.filter((i) => i.text?.endsWith(tag)).map((i) => [i.text, i.priority])).toEqual([
    [`Passport ${tag}`, "high"],
    [`Shed ${tag}`, "low"],
  ]);
  await assertReplicaClean(page);
  expect(
    (await readStore<{ text: string; priority?: string }>(page, "logger", "listItems")).find(
      (i) => i.text === `Shed ${tag}`,
    )?.priority,
  ).toBe("low");
});
