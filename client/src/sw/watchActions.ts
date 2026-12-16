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
export function watchNotificationOptions(_message: WatchPushMessage): NotificationOptions & Record<string, unknown> {
  throw new Error("not implemented");
}

/** Run a watch notification's button. */
export async function handleWatchAction(_action: string, _watchId: number, _deps: WatchActionDeps): Promise<void> {
  throw new Error("not implemented");
}
