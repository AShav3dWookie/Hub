/**
 * General-purpose lists. Every kind (shopping, to-do) shares the same tables, sync and screens.
 * What differs between kinds is declared once in LIST_KIND_CONFIG, and the server, the app and
 * voice branch on those flags, never on a kind's name.
 *
 * Every kind has exactly one default ("main") list, which voice entry falls back to when no
 * list is named. List names are unique per kind and items unique per list, both compared via
 * `normalizeTitle`, so the offline client dedupes exactly as the server does.
 */
export const LIST_KINDS = ["shopping", "todo"] as const;

export type ListKind = (typeof LIST_KINDS)[number];

export interface ListKindConfig {
  /** The tab's and the screen's title. */
  label: string;
  /** Where the kind's screens live in the app. */
  path: string;
  /** The main list a migration seeds for the kind. */
  mainListName: string;
  /**
   * Whether more lists of this kind can be made. When false the kind has only its main list: the
   * server refuses a second one and the app hides list management.
   */
  multipleLists: boolean;
  /** Items carry a priority (LIST_ITEM_PRIORITIES), shown, editable and sorted by. */
  hasPriority: boolean;
  /** A list can be tagged to a shop's location from the companion app. */
  hasShops: boolean;
}

/** What each kind of list does. A new kind is an entry here plus a migration seeding its main list. */
export const LIST_KIND_CONFIG: Record<ListKind, ListKindConfig> = {
  shopping: {
    label: "Shopping",
    path: "/shopping",
    mainListName: "Shopping",
    multipleLists: true,
    hasPriority: false,
    hasShops: true,
  },
  todo: {
    label: "To-do",
    path: "/todo",
    mainListName: "To-do",
    multipleLists: false,
    hasPriority: true,
    hasShops: false,
  },
};

/** Most urgent first, which is also the order a priority-sorted list shows them in. */
export const LIST_ITEM_PRIORITIES = ["high", "medium", "low"] as const;

export type ListItemPriority = (typeof LIST_ITEM_PRIORITIES)[number];

/** What an item gets when nobody says otherwise, and what every kind without priority stores. */
export const DEFAULT_LIST_ITEM_PRIORITY: ListItemPriority = "medium";

export const LIST_NAME_MAX_LENGTH = 80;
export const LIST_ITEM_MAX_LENGTH = 200;

/**
 * Where a shop is: the companion app tags it ("Tag with where I am now") and watches a geofence of
 * radiusM metres around it. 75 m was the user's choice; Android recommends 100 m or more, and
 * indoor GPS drifts 20–50 m, so it is adjustable per shop within these bounds.
 */
export interface ListLocation {
  latitude: number;
  longitude: number;
  radiusM: number;
}

export const DEFAULT_SHOP_RADIUS_M = 75;
export const MIN_SHOP_RADIUS_M = 25;
export const MAX_SHOP_RADIUS_M = 1000;

export interface ListItemDTO {
  id: number;
  listId: number;
  text: string;
  /** Always present; meaningful only for a kind with `hasPriority`. */
  priority: ListItemPriority;
  createdAt: string;
}

/** A row on the lists screen. */
export interface ListSummaryDTO {
  id: number;
  kind: ListKind;
  name: string;
  isDefault: boolean;
  itemCount: number;
  /** Null until the shop is tagged from the companion app. */
  location: ListLocation | null;
  createdAt: string;
  updatedAt: string;
}

export interface ListDTO extends ListSummaryDTO {
  /** Oldest first, the order they were added; by priority first for a `hasPriority` kind. */
  items: ListItemDTO[];
}

export interface CreateListRequest {
  kind?: ListKind;
  name: string;
}

/**
 * Rename, make main, move or clear the location — any combination. A list can't be un-made main;
 * make another one main instead. `location: null` clears it.
 */
export interface UpdateListRequest {
  name?: string;
  isDefault?: true;
  location?: ListLocation | null;
}

export interface CreateListItemRequest {
  text: string;
  /** Defaults to DEFAULT_LIST_ITEM_PRIORITY. Ignored for a kind without `hasPriority`. */
  priority?: ListItemPriority;
}

/**
 * `GET /api/todo/today` and what Done / Skip answer with: the day's one thing to do (`pickTodo`).
 * `item` is null when there is nothing to do, or nothing left after skips; `done` when today's
 * pick has been ticked off, from the notification, the Today card or the list itself.
 */
export interface TodayTodoDTO {
  item: (ListItemDTO & { listName: string }) | null;
  done: boolean;
}

/** `POST /api/todo/today/done` and `/skip`: which item the button was on, so a stale one can't act. */
export interface TodayTodoActionRequest {
  itemId: number;
}

/** Change an item. Only its priority can change so far, and only on a `hasPriority` kind. */
export interface UpdateListItemRequest {
  priority: ListItemPriority;
}
