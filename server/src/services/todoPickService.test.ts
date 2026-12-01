import { describe, it, expect, afterEach } from "vitest";
import { createTestDb } from "../testUtils/testDb.js";
import { todoPicks } from "../db/schema.js";
import { ConflictError } from "../lib/errors.js";
import { addListItem, deleteListItem, getList, listLists } from "./listService.js";
import { TODO_PICK_RETENTION_DAYS, doneToday, skipToday, todayPick } from "./todoPickService.js";

const DAY = "2026-12-01";

describe("todoPickService", () => {
  let ctx: ReturnType<typeof createTestDb>;
  afterEach(() => ctx?.cleanup());

  function setup(...items: [string, "high" | "medium" | "low"][]) {
    ctx = createTestDb();
    const todo = listLists(ctx.db, "todo")[0];
    for (const [text, priority] of items) addListItem(ctx.db, todo.id, { text, priority });
    return todo;
  }
  const texts = (listId: number) => getList(ctx.db, listId).items.map((i) => i.text);

  it("picks a to-do of the most urgent priority, naming its list", () => {
    setup(["Sort the loft", "low"], ["Fix the bike", "high"], ["Tax return", "medium"]);
    expect(todayPick(ctx.db, DAY)).toEqual({
      item: expect.objectContaining({ text: "Fix the bike", priority: "high", listName: "To-do" }),
      done: false,
    });
  });

  it("sticks with the day's pick, even when something more urgent is added later", () => {
    const todo = setup(["Tax return", "medium"]);
    const first = todayPick(ctx.db, DAY).item!;
    addListItem(ctx.db, todo.id, { text: "Fix the bike", priority: "high" });
    expect(todayPick(ctx.db, DAY).item?.id).toBe(first.id);
    // A new day picks afresh.
    expect(todayPick(ctx.db, "2026-12-02").item?.text).toBe("Fix the bike");
  });

  it("never picks from a shopping list", () => {
    setup();
    const shopping = listLists(ctx.db).find((l) => l.isDefault)!;
    addListItem(ctx.db, shopping.id, { text: "Eggs" });
    expect(todayPick(ctx.db, DAY)).toEqual({ item: null, done: false });
  });

  it("is done once the pick is ticked off, by Done or on the list itself", () => {
    const todo = setup(["Fix the bike", "high"], ["Tax return", "medium"]);
    const pick = todayPick(ctx.db, DAY).item!;
    expect(doneToday(ctx.db, DAY, pick.id)).toEqual({ item: null, done: true });
    expect(texts(todo.id)).toEqual(["Tax return"]);
    expect(todayPick(ctx.db, DAY)).toEqual({ item: null, done: true });

    const next = todayPick(ctx.db, "2026-12-02").item!;
    deleteListItem(ctx.db, todo.id, next.id);
    expect(todayPick(ctx.db, "2026-12-02")).toEqual({ item: null, done: true });
  });

  it("skips to another to-do, keeping the skipped one on the list, until none are left", () => {
    const todo = setup(["Fix the bike", "high"], ["Book the MOT", "high"]);
    const first = todayPick(ctx.db, DAY).item!;
    const second = skipToday(ctx.db, DAY, first.id).item!;
    expect(second.id).not.toBe(first.id);
    expect(todayPick(ctx.db, DAY).item?.id).toBe(second.id);

    expect(skipToday(ctx.db, DAY, second.id)).toEqual({ item: null, done: false });
    expect(texts(todo.id)).toEqual(["Fix the bike", "Book the MOT"]);
  });

  it("refuses Done or Skip on anything but today's pick, so a stale notification can't act", () => {
    setup(["Fix the bike", "high"], ["Tax return", "medium"]);
    const pick = todayPick(ctx.db, DAY).item!;
    const other = getList(ctx.db, pick.listId).items.find((i) => i.id !== pick.id)!;

    expect(() => doneToday(ctx.db, DAY, other.id)).toThrow(ConflictError);
    expect(() => skipToday(ctx.db, DAY, other.id)).toThrow(ConflictError);
    doneToday(ctx.db, DAY, pick.id);
    expect(() => doneToday(ctx.db, DAY, pick.id)).toThrow(ConflictError);
  });

  it(`forgets picks older than ${TODO_PICK_RETENTION_DAYS} days`, () => {
    setup(["Fix the bike", "high"]);
    todayPick(ctx.db, "2026-10-01");
    todayPick(ctx.db, DAY);
    expect(ctx.db.select().from(todoPicks).all().map((p) => p.firedOn)).toEqual([DAY]);
  });
});
