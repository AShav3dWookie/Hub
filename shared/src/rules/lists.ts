/**
 * List ordering and assembly, shared by the server's `listService` and the offline client's
 * query layer. Both load the raw list and item rows their own way, then hand them here, so the
 * lists screen and a list's page can't come out in a different order on either side.
 */
import {
  DEFAULT_LIST_ITEM_PRIORITY,
  LIST_ITEM_PRIORITIES,
  LIST_KIND_CONFIG,
  type ListDTO,
  type ListItemDTO,
  type ListItemPriority,
  type ListKind,
  type ListLocation,
  type ListSummaryDTO,
} from "../lists.js";

/**
 * An item as either side stores it. `priority` is optional because a device's replica can hold
 * items synced before the column existed; those read as the default.
 */
export type ListItemRow = Omit<ListItemDTO, "priority"> & { priority?: ListItemPriority | null };

/** The stored fields of a list, as both the server row and the synced replica carry them. */
export interface ListRow {
  id: number;
  kind: ListKind;
  name: string;
  isDefault: boolean;
  latitude: number | null;
  longitude: number | null;
  radiusM: number | null;
  createdAt: string;
  updatedAt: string;
}

/** The stored columns as a location, or null unless all three are set. */
export function locationOf(row: Pick<ListRow, "latitude" | "longitude" | "radiusM">): ListLocation | null {
  if (row.latitude == null || row.longitude == null || row.radiusM == null) return null;
  return { latitude: row.latitude, longitude: row.longitude, radiusM: row.radiusM };
}

/** The main list first, then by name (case-insensitive), then id. */
export function compareLists(a: ListRow, b: ListRow): number {
  if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1;
  const an = a.name.toLowerCase();
  const bn = b.name.toLowerCase();
  if (an !== bn) return an < bn ? -1 : 1;
  return a.id - b.id;
}

/**
 * Oldest first — the order items were added, so a new one lands at the bottom. Creation times
 * are ISO strings stamped by application code on both sides, so they compare as text.
 */
export function compareListItems(a: ListItemDTO, b: ListItemDTO): number {
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
  return a.id - b.id;
}

/** Most urgent first, then oldest first within a priority, for a `hasPriority` kind. */
export function compareListItemsByPriority(a: ListItemDTO, b: ListItemDTO): number {
  const rank = LIST_ITEM_PRIORITIES.indexOf(a.priority) - LIST_ITEM_PRIORITIES.indexOf(b.priority);
  return rank !== 0 ? rank : compareListItems(a, b);
}

/** The order a kind's list shows its items in. */
export function listItemOrder(kind: ListKind): (a: ListItemDTO, b: ListItemDTO) => number {
  return LIST_KIND_CONFIG[kind].hasPriority ? compareListItemsByPriority : compareListItems;
}

/** A stored item as the DTO both sides return, with the default filled in for an old row. */
export function toListItemDTO(i: ListItemRow): ListItemDTO {
  return {
    id: i.id,
    listId: i.listId,
    text: i.text,
    priority: i.priority ?? DEFAULT_LIST_ITEM_PRIORITY,
    createdAt: i.createdAt,
  };
}

function toSummary(list: ListRow, itemCount: number): ListSummaryDTO {
  return {
    id: list.id,
    kind: list.kind,
    name: list.name,
    isDefault: list.isDefault,
    itemCount,
    location: locationOf(list),
    createdAt: list.createdAt,
    updatedAt: list.updatedAt,
  };
}

/** The lists screen: every list of `kind`, ordered, each with its item count. */
export function summariseLists(
  lists: readonly ListRow[],
  items: readonly Pick<ListItemDTO, "listId">[],
  kind: ListKind,
): ListSummaryDTO[] {
  const counts = new Map<number, number>();
  for (const item of items) counts.set(item.listId, (counts.get(item.listId) ?? 0) + 1);
  return lists
    .filter((l) => l.kind === kind)
    .sort(compareLists)
    .map((l) => toSummary(l, counts.get(l.id) ?? 0));
}

/** One list's page. `items` may hold other lists' items; only this list's are kept. */
export function assembleList(list: ListRow, items: readonly ListItemRow[]): ListDTO {
  const own = items
    .filter((i) => i.listId === list.id)
    .map(toListItemDTO)
    .sort(listItemOrder(list.kind));
  return { ...toSummary(list, own.length), items: own };
}
