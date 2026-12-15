import { test, expect, type APIRequestContext } from "@playwright/test";
import type { ListDTO, ListSummaryDTO, SyncMutationsResponse } from "@logger/shared";
import { readStore, syncFromSettings } from "./helpers/app";
import { bootstrap, feedWhere } from "./helpers/writes";

/**
 * The to-do list's data layer (#24) on the real built hub: the migration seeds it, priorities
 * ride the REST API, an offline device's replay and the change feed, and land in the browser's
 * replica. The To-do screen itself comes with #25.
 *
 * Every spec shares one server, so items are named after the test's own tag.
 */

const tagged = () => Date.now().toString(36);

async function todoListId(request: APIRequestContext): Promise<number> {
  const res = await request.get("/api/lists?kind=todo");
  expect(res.status()).toBe(200);
  const lists = (await res.json()) as ListSummaryDTO[];
  expect(lists).toEqual([expect.objectContaining({ name: "To-do", kind: "todo", isDefault: true })]);
  return lists[0].id;
}

test("the hub has one to-do list, whose items take a priority and sort by it", async ({ request }) => {
  const tag = tagged();
  const id = await todoListId(request);

  expect((await request.post("/api/lists", { data: { kind: "todo", name: `Chores ${tag}` } })).status()).toBe(400);

  const add = async (text: string, priority?: string) => {
    const res = await request.post(`/api/lists/${id}/items`, { data: { text, priority } });
    expect(res.status()).toBe(201);
    return (await res.json()) as { id: number; priority: string };
  };
  const loft = await add(`Loft ${tag}`);
  expect(loft.priority).toBe("medium");
  await add(`Bike ${tag}`, "high");
  await add(`Shed ${tag}`, "low");

  const changed = await request.patch(`/api/lists/${id}/items/${loft.id}`, { data: { priority: "low" } });
  expect(changed.status()).toBe(200);

  const list = (await (await request.get(`/api/lists/${id}`)).json()) as ListDTO;
  const mine = list.items.filter((i) => i.text.endsWith(tag));
  expect(mine.map((i) => [i.text, i.priority])).toEqual([
    [`Bike ${tag}`, "high"],
    [`Loft ${tag}`, "low"],
    [`Shed ${tag}`, "low"],
  ]);
});

test("a device's offline replay creates a to-do and changes its priority in one batch", async ({ request }) => {
  const tag = tagged();
  const id = await todoListId(request);

  const res = await request.post("/api/sync/mutations", {
    data: {
      mutations: [
        { mutationId: `c-${tag}`, type: "listItem.create", tempId: -1, payload: { listId: id, text: `Gutters ${tag}` } },
        { mutationId: `u-${tag}`, type: "listItem.update", payload: { listId: id, itemId: -1, priority: "high" } },
      ],
    },
  });
  expect(res.status()).toBe(200);
  const { results } = (await res.json()) as SyncMutationsResponse;
  expect(results.map((r) => r.status)).toEqual(["applied", "applied"]);

  const feed = await feedWhere(request, (f) => f.listItems.some((i) => i.text === `Gutters ${tag}`));
  expect(feed.listItems.find((i) => i.text === `Gutters ${tag}`)).toMatchObject({ listId: id, priority: "high" });
});

test("the app's offline replica holds the to-do list and each item's priority", async ({ page }) => {
  await bootstrap(page);
  const tag = tagged();
  const id = await todoListId(page.request);
  const created = await page.request.post(`/api/lists/${id}/items`, { data: { text: `MOT ${tag}`, priority: "high" } });
  expect(created.status()).toBe(201);

  await syncFromSettings(page);

  await expect
    .poll(async () => (await readStore<{ text: string; priority?: string }>(page, "logger", "listItems"))
      .find((i) => i.text === `MOT ${tag}`)?.priority)
    .toBe("high");
  const lists = await readStore<{ id: number; kind: string; isDefault: boolean }>(page, "logger", "lists");
  expect(lists.filter((l) => l.kind === "todo")).toEqual([expect.objectContaining({ id, isDefault: true })]);
});
