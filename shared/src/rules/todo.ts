import { LIST_ITEM_PRIORITIES, type ListItemPriority } from "../lists.js";

/**
 * The morning's "one thing to do today": which to-do the 8am notification, the To-do screen's
 * Today card and a Skip all agree on.
 *
 * It takes the most urgent priority that still has items, then one of those by a hash of the
 * date and how many have been skipped today. So it looks random from day to day, yet a retried
 * send, the app and the notification come up with the same item, and a Skip moves on to another.
 */

export interface PickableTodo {
  id: number;
  priority: ListItemPriority;
}

/** FNV-1a, 32-bit. Enough to spread a date over a handful of items; nothing depends on its quality. */
function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Today's pick from `items`, leaving out `skipped`; null when nothing is left. */
export function pickTodo<T extends PickableTodo>(
  items: readonly T[],
  dateISO: string,
  skipped: ReadonlySet<number> = new Set(),
): T | null {
  const open = items.filter((i) => !skipped.has(i.id));
  for (const priority of LIST_ITEM_PRIORITIES) {
    // By id, so the same items give the same order whichever side loaded them.
    const tier = open.filter((i) => i.priority === priority).sort((a, b) => a.id - b.id);
    if (tier.length > 0) return tier[hash(`${dateISO}#${skipped.size}`) % tier.length];
  }
  return null;
}
