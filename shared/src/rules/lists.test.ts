import { describe, it, expect } from "vitest";
import { LIST_KIND_CONFIG, LIST_KINDS } from "../lists.js";
import { assembleList, locationOf, summariseLists, type ListRow } from "./lists.js";

const list = (id: number, name: string, isDefault = false): ListRow => ({
  id,
  kind: "shopping",
  name,
  isDefault,
  latitude: null,
  longitude: null,
  radiusM: null,
  createdAt: "2026-10-01T00:00:00.000Z",
  updatedAt: "2026-10-01T00:00:00.000Z",
});

const item = (id: number, listId: number, text: string, createdAt: string) => ({
  id,
  listId,
  text,
  createdAt,
});

describe("summariseLists", () => {
  it("puts the main list first, then sorts by name ignoring case, then by id", () => {
    const rows = [list(1, "tesco"), list(2, "Shopping", true), list(3, "Aldi"), list(4, "Tesco")];
    expect(summariseLists(rows, [], "shopping").map((l) => l.id)).toEqual([2, 3, 1, 4]);
  });

  it("counts each list's items", () => {
    const rows = [list(1, "Shopping", true), list(2, "Tesco")];
    const items = [{ listId: 2 }, { listId: 2 }, { listId: 1 }];
    expect(summariseLists(rows, items, "shopping").map((l) => l.itemCount)).toEqual([1, 2]);
  });
});

describe("assembleList", () => {
  it("keeps only this list's items, oldest first, ties broken by id", () => {
    const items = [
      item(3, 1, "Bread", "2026-10-02T00:00:00.000Z"),
      item(9, 2, "Other list", "2026-10-01T00:00:00.000Z"),
      item(2, 1, "Milk", "2026-10-01T00:00:00.000Z"),
      item(1, 1, "Eggs", "2026-10-01T00:00:00.000Z"),
    ];
    const result = assembleList(list(1, "Shopping", true), items);
    expect(result.items.map((i) => i.text)).toEqual(["Eggs", "Milk", "Bread"]);
    expect(result.itemCount).toBe(3);
  });

  it("strips sync bookkeeping from the items it returns", () => {
    const synced = { ...item(1, 1, "Eggs", "2026-10-01T00:00:00.000Z"), priority: "low" as const, rowSeq: 5, version: 2 };
    expect(assembleList(list(1, "Shopping", true), [synced]).items[0]).toEqual({
      id: 1,
      listId: 1,
      text: "Eggs",
      priority: "low",
      createdAt: "2026-10-01T00:00:00.000Z",
    });
  });

  it("reads an item synced before priorities existed as medium", () => {
    expect(assembleList(list(1, "Shopping", true), [item(1, 1, "Eggs", "2026-10-01T00:00:00.000Z")]).items[0]
      .priority).toBe("medium");
  });

  it("ignores priority when ordering a shopping list", () => {
    const items = [
      { ...item(2, 1, "Milk", "2026-10-02T00:00:00.000Z"), priority: "high" as const },
      { ...item(1, 1, "Eggs", "2026-10-01T00:00:00.000Z"), priority: "low" as const },
    ];
    expect(assembleList(list(1, "Shopping", true), items).items.map((i) => i.text)).toEqual(["Eggs", "Milk"]);
  });

  it("orders a to-do list by priority, then oldest first, then id", () => {
    const todo: ListRow = { ...list(1, "To-do", true), kind: "todo" };
    const items = [
      { ...item(1, 1, "Old low", "2026-10-01T00:00:00.000Z"), priority: "low" as const },
      { ...item(5, 1, "New high", "2026-10-05T00:00:00.000Z"), priority: "high" as const },
      { ...item(4, 1, "Tied medium", "2026-10-02T00:00:00.000Z"), priority: "medium" as const },
      { ...item(3, 1, "Tied medium first", "2026-10-02T00:00:00.000Z"), priority: "medium" as const },
      { ...item(2, 1, "Old high", "2026-10-01T00:00:00.000Z"), priority: "high" as const },
    ];
    expect(assembleList(todo, items).items.map((i) => i.text)).toEqual([
      "Old high",
      "New high",
      "Tied medium first",
      "Tied medium",
      "Old low",
    ]);
  });
});

describe("LIST_KIND_CONFIG", () => {
  it("configures every kind, each with its own path", () => {
    for (const kind of LIST_KINDS) {
      expect(LIST_KIND_CONFIG[kind], `missing LIST_KIND_CONFIG for ${kind}`).toBeDefined();
      expect(LIST_KIND_CONFIG[kind].label).not.toBe("");
      expect(LIST_KIND_CONFIG[kind].mainListName).not.toBe("");
    }
    const paths = LIST_KINDS.map((k) => LIST_KIND_CONFIG[k].path);
    expect(new Set(paths).size).toBe(paths.length);
  });

  it("gives the to-do list priorities and a single list, and shopping neither", () => {
    expect(LIST_KIND_CONFIG.todo).toMatchObject({ hasPriority: true, multipleLists: false, hasShops: false });
    expect(LIST_KIND_CONFIG.shopping).toMatchObject({ hasPriority: false, multipleLists: true, hasShops: true });
  });
});

describe("locationOf", () => {
  it("is the shop's location when all three columns are set", () => {
    expect(locationOf({ latitude: 53.2274, longitude: -4.1293, radiusM: 75 })).toEqual({
      latitude: 53.2274,
      longitude: -4.1293,
      radiusM: 75,
    });
  });

  it("is null for an untagged list, or a half-set one", () => {
    expect(locationOf({ latitude: null, longitude: null, radiusM: null })).toBeNull();
    expect(locationOf({ latitude: 53.2, longitude: null, radiusM: 75 })).toBeNull();
  });

  it("puts it on the lists screen's rows", () => {
    const tagged = { ...list(1, "Tesco", true), latitude: 53.2, longitude: -4.1, radiusM: 100 };
    expect(summariseLists([tagged, list(2, "Aldi")], [], "shopping").map((l) => l.location)).toEqual([
      { latitude: 53.2, longitude: -4.1, radiusM: 100 },
      null,
    ]);
  });
});
