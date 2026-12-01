import { and, desc, eq, inArray, lt } from "drizzle-orm";
import {
  LIST_KIND_CONFIG,
  LIST_KINDS,
  pickTodo,
  toListItemDTO,
  type TodayTodoDTO,
} from "@logger/shared";
import type { AppDb } from "../db/client.js";
import { listItems, lists, todoPicks } from "../db/schema.js";
import { ConflictError } from "../lib/errors.js";
import { addDaysISO } from "../lib/localClock.js";
import { deleteListItem } from "./listService.js";

/**
 * The day's one thing to do: picked once a day from every list whose kind has priorities
 * (`pickTodo`), and the same answer for the 8am notification, the To-do screen's Today card and
 * a tap on Done or Skip. `dateISO` is the hub's local date (`NOTIFY_TIMEZONE`).
 *
 * - The first ask of the day picks one and records it, so later items or a different order
 *   can't change the day's answer.
 * - Done ticks the item off. The day is then done, however it was ticked off: the pick's item no
 *   longer existing is what "done" means, so ticking it off in the list counts too.
 * - Skip records the skip and picks again from what's left.
 */

export const TODO_PICK_RETENTION_DAYS = 30;

const PRIORITY_KINDS = LIST_KINDS.filter((k) => LIST_KIND_CONFIG[k].hasPriority);

/** Every item the pick can choose from, with its list's name. */
function candidates(db: AppDb) {
  return db
    .select({ item: listItems, listName: lists.name })
    .from(listItems)
    .innerJoin(lists, eq(listItems.listId, lists.id))
    .where(inArray(lists.kind, PRIORITY_KINDS))
    .all()
    .map(({ item, listName }) => ({ ...toListItemDTO(item), listName }));
}

function picksOn(db: AppDb, dateISO: string) {
  return db.select().from(todoPicks).where(eq(todoPicks.firedOn, dateISO)).orderBy(desc(todoPicks.id)).all();
}

/** Today's pick, making it if today has none yet. */
export function todayPick(db: AppDb, dateISO: string): TodayTodoDTO {
  return db.transaction(() => {
    db.delete(todoPicks)
      .where(lt(todoPicks.firedOn, addDaysISO(dateISO, -TODO_PICK_RETENTION_DAYS)))
      .run();
    const picks = picksOn(db, dateISO);
    const items = candidates(db);

    const current = picks.find((p) => p.outcome === "picked");
    if (current) {
      const item = items.find((i) => i.id === current.itemId);
      return item ? { item, done: false } : { item: null, done: true };
    }

    const skipped = new Set(picks.filter((p) => p.outcome === "skipped").map((p) => p.itemId));
    const item = pickTodo(items, dateISO, skipped);
    if (!item) return { item: null, done: false };
    db.insert(todoPicks)
      .values({ firedOn: dateISO, itemId: item.id, outcome: "picked", createdAt: new Date().toISOString() })
      .run();
    return { item, done: false };
  });
}

/** The pick a Done or Skip was tapped on must still be today's. */
function assertCurrent(today: TodayTodoDTO, itemId: number): asserts today is TodayTodoDTO & { item: object } {
  if (!today.item || today.item.id !== itemId) {
    throw new ConflictError("That isn't today's to-do any more");
  }
}

export function doneToday(db: AppDb, dateISO: string, itemId: number): TodayTodoDTO {
  const today = todayPick(db, dateISO);
  assertCurrent(today, itemId);
  deleteListItem(db, today.item.listId, itemId);
  return { item: null, done: true };
}

/** Skip today's pick and pick again from the rest; `item` null when nothing is left. */
export function skipToday(db: AppDb, dateISO: string, itemId: number): TodayTodoDTO {
  const today = todayPick(db, dateISO);
  assertCurrent(today, itemId);
  db.update(todoPicks)
    .set({ outcome: "skipped" })
    .where(and(eq(todoPicks.firedOn, dateISO), eq(todoPicks.itemId, itemId)))
    .run();
  return todayPick(db, dateISO);
}
