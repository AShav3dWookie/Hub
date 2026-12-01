import { TODO_NOTIFICATION_ACTIONS, TODO_SLOT, type TodayTodoDTO } from "@logger/shared";

/**
 * Done and Skip on the morning to-do notification, run by the service worker with the app most
 * likely closed. Each posts to the hub with the item the button was on; Skip then shows the next
 * pick in the same notification's place. Anything that goes wrong (offline, signed out, the pick
 * moved on: a 409) opens the To-do screen instead, so a tap is never silently lost.
 */

export interface TodoActionDeps {
  fetch: typeof fetch;
  show: (title: string, options: NotificationOptions & { actions?: unknown }) => Promise<void>;
  open: (url: string) => Promise<void>;
}

export const TODO_URL = "/todo";

/** The options a morning to-do notification is shown with, from the push or after a Skip. */
export function todoNotificationOptions(itemText: string, itemId: number, tag: string) {
  return {
    body: itemText,
    tag,
    icon: "/pwa-192x192.png",
    badge: "/pwa-192x192.png",
    actions: TODO_NOTIFICATION_ACTIONS.map((a) => ({ ...a })),
    data: { url: TODO_URL, todoItemId: itemId },
  };
}

export async function handleTodoAction(
  action: string,
  itemId: number,
  tag: string,
  { fetch, show, open }: TodoActionDeps,
): Promise<void> {
  if (action !== "done" && action !== "skip") return open(TODO_URL);
  try {
    const res = await fetch(`/api/todo/today/${action}`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ itemId }),
    });
    if (!res.ok) return open(TODO_URL);
    if (action === "done") return;

    const next = (await res.json()) as TodayTodoDTO;
    if (next.item) {
      await show(TODO_SLOT.heading, todoNotificationOptions(next.item.text, next.item.id, tag));
    } else {
      await show("Nothing else on your to-do list", { tag, icon: "/pwa-192x192.png", data: { url: TODO_URL } });
    }
  } catch {
    await open(TODO_URL);
  }
}
