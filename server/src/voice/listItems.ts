import type { AppDb } from "../db/client.js";
import { AppError } from "../lib/errors.js";
import { addListItem, getList, listLists } from "../services/listService.js";
import {
  LIST_ITEM_MAX_LENGTH,
  normalizeTitle,
  type ListItemDTO,
  type ListItemPriority,
  type ListKind,
  type ListSummaryDTO,
} from "@logger/shared";
import type { VoiceRun } from "./actions.js";
import { joinNames, tidy } from "./text.js";

/**
 * What every list action shares: tidying what was heard, choosing the list, writing what isn't
 * already there and recording it for Undo. Each action (add_to_list, add_todo) is only its own
 * input and reply around this.
 */

export interface SaidItem {
  text: string;
  /** Only for a kind with `hasPriority`; null or missing is the default. */
  priority?: ListItemPriority | null;
}

export interface ListAdd {
  list: ListSummaryDTO;
  added: ListItemDTO[];
  /** As said, for items the list already had. */
  alreadyOnList: string[];
}

/**
 * Add `said` to the list of `kind` the model chose. The server, not the model, decides what is
 * written: a list id it doesn't know becomes the kind's main list, and items already on the list
 * are reported rather than re-added. Nothing usable heard is a 422.
 */
export function addSaidItems(
  db: AppDb,
  kind: ListKind,
  listId: number | null,
  said: SaidItem[],
  { text, record }: Pick<VoiceRun, "text" | "record">,
): ListAdd {
  // One entry per distinct item, compared the way the list dedupes them.
  const seen = new Set<string>();
  const items = said
    .map((item) => ({ ...item, text: tidy(item.text, LIST_ITEM_MAX_LENGTH) }))
    .filter((item) => {
      const key = normalizeTitle(item.text);
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  if (items.length === 0) {
    throw new AppError(422, `Didn't catch anything to add in "${text}"`);
  }

  const lists = listLists(db, kind);
  const list = lists.find((l) => l.id === listId) ?? lists.find((l) => l.isDefault)!;
  const already = new Set(getList(db, list.id).items.map((i) => normalizeTitle(i.text)));
  const added: ListItemDTO[] = [];
  const alreadyOnList: string[] = [];
  db.transaction(() => {
    for (const item of items) {
      if (already.has(normalizeTitle(item.text))) {
        alreadyOnList.push(item.text);
      } else {
        const created = addListItem(db, list.id, { text: item.text, priority: item.priority ?? undefined });
        record({ kind: "listItem", listId: list.id, id: created.id });
        added.push(created);
      }
    }
  });
  return { list, added, alreadyOnList };
}

/** "Added Eggs and Milk to Tesco. Bread is already on Tesco" — `added` already worded. */
export function describeListAdd(added: string[], alreadyOnList: string[], listName: string): string {
  const parts: string[] = [];
  if (added.length > 0) parts.push(`Added ${joinNames(added)} to ${listName}`);
  if (alreadyOnList.length > 0) {
    parts.push(`${joinNames(alreadyOnList)} ${alreadyOnList.length === 1 ? "is" : "are"} already on ${listName}`);
  }
  return parts.join(". ");
}
