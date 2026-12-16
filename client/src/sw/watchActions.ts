import { WATCH_NOTIFICATION_ACTIONS } from "@logger/shared";

/**
 * "Log, no rating" and "Don't log" on a watch notification, run by the service worker with the app
 * most likely closed (mirrors `todoActions.ts`). `log-unrated` resolves the watch with no rating,
 * `discard` discards it; success opens nothing. Anything that goes wrong (offline, signed out, a
 * 409 because it was already handled, any non-2xx) opens `/watches/<id>`, so a tap is never lost.
 */

export interface WatchActionDeps {
  fetch: typeof fetch;
  open: (url: string) => Promise<void>;
}

/** The push the hub sends for a watch (`sendWatchPrompt`). */
export interface WatchPushMessage {
  title: string;
  body: string;
  url: string;
  tag: string;
  actions?: { action: string; title: string }[];
  /** `/api/watches/<id>/poster`, when the watch has one. */
  image?: string;
  watchId: number;
}

/** The URL of a watch's rate screen. */
export const watchUrl = (watchId: number) => `/watches/${watchId}`;

/** The options a watch notification is shown with: body, tag, poster as `image`, both buttons, and `data.watchId`. */
export function watchNotificationOptions(message: WatchPushMessage): NotificationOptions & Record<string, unknown> {
  return {
    body: message.body,
    tag: message.tag,
    icon: "/pwa-192x192.png",
    badge: "/pwa-192x192.png",
    ...(message.image ? { image: message.image } : {}),
    actions: WATCH_NOTIFICATION_ACTIONS.map((a) => ({ ...a })),
    data: { url: watchUrl(message.watchId), watchId: message.watchId },
  };
}

/** Run a watch notification's button. */
export async function handleWatchAction(action: string, watchId: number, { fetch, open }: WatchActionDeps): Promise<void> {
  const target = watchUrl(watchId);
  if (action !== "log-unrated" && action !== "discard") return open(target);
  try {
    const res = await fetch(`/api/watches/${watchId}/${action === "discard" ? "discard" : "resolve"}`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(action === "discard" ? {} : { rating: null }),
    });
    if (!res.ok) return open(target);
  } catch {
    await open(target);
  }
}
