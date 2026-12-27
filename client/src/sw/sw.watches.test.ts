import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";

/**
 * The watch notification (AC3.8, AC3.9), through the service worker's own `push` and
 * `notificationclick` listeners, as `sw.test.ts` does for the morning to-do. The hub's push is
 * `sendWatchPrompt`'s payload (server/src/services/watchService.ts).
 */

class FakeStrategy {
  constructor(public readonly options: unknown) {}
}

vi.mock("workbox-core", () => ({ clientsClaim: vi.fn() }));
vi.mock("workbox-precaching", () => ({
  precacheAndRoute: vi.fn(),
  cleanupOutdatedCaches: vi.fn(),
  createHandlerBoundToURL: vi.fn(() => vi.fn()),
}));
vi.mock("workbox-routing", () => ({
  registerRoute: vi.fn(),
  NavigationRoute: class {
    constructor(public handler: unknown) {}
  },
}));
vi.mock("workbox-strategies", () => ({
  NetworkOnly: class extends FakeStrategy {},
  CacheFirst: class extends FakeStrategy {},
  NetworkFirst: class extends FakeStrategy {},
}));
vi.mock("../sync/pull.js", () => ({ pullChanges: vi.fn().mockResolvedValue(undefined) }));

type Listener = (event: unknown) => void;
const listeners = new Map<string, Listener>();
const showNotification = vi.fn(async (_title: string, _options?: unknown) => undefined);
const openWindow = vi.fn(async (_url: string) => null);

beforeAll(async () => {
  vi.stubGlobal("self", {
    skipWaiting: vi.fn(),
    addEventListener: (type: string, fn: Listener) => listeners.set(type, fn),
    registration: { showNotification },
    clients: { matchAll: vi.fn().mockResolvedValue([]), openWindow },
    location: { origin: "https://hub.example" },
    __WB_MANIFEST: [],
  });
  vi.stubGlobal("caches", { delete: vi.fn(async () => true) });
  await import("./sw.js");
});

/** Run a listener and wait for everything it handed to waitUntil. */
async function fire(type: string, event: Record<string, unknown>) {
  const waited: Promise<unknown>[] = [];
  listeners.get(type)!({ ...event, waitUntil: (p: Promise<unknown>) => waited.push(p) });
  await Promise.all(waited);
}

const BUTTONS = [
  { action: "log-unrated", title: "Log, no rating" },
  { action: "discard", title: "Don't log" },
];

const pushed = (over: Record<string, unknown> = {}) => ({
  title: "Finished Dune: Part Two (2024). Rate it?",
  body: "Tap to rate it",
  url: "/watches/12",
  tag: "watch:12",
  actions: BUTTONS,
  image: "/api/watches/12/poster",
  watchId: 12,
  ...over,
});

const click = (action: string, watchId = 12) => ({
  action,
  notification: { close: vi.fn(), tag: `watch:${watchId}`, data: { url: `/watches/${watchId}`, watchId } },
});

const hub = (status: number, body: unknown = {}) =>
  vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify(body), { status }));

describe("the watch notification", () => {
  const realFetch = globalThis.fetch;
  const answerWith = (fetch: unknown) => {
    globalThis.fetch = fetch as typeof globalThis.fetch;
  };

  beforeEach(() => {
    showNotification.mockClear();
    openWindow.mockClear();
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it("AC3.8: shows the title, the poster as image, both buttons and tag watch:<id>", async () => {
    await fire("push", { data: { json: () => pushed() } });

    expect(showNotification).toHaveBeenCalledWith(
      "Finished Dune: Part Two (2024). Rate it?",
      expect.objectContaining({
        body: "Tap to rate it",
        tag: "watch:12",
        image: "/api/watches/12/poster",
        actions: BUTTONS,
        data: expect.objectContaining({ url: "/watches/12", watchId: 12 }),
      }),
    );
  });

  it("AC3.8: a watch without a poster is shown without an image", async () => {
    const { image: _image, ...noPoster } = pushed();
    await fire("push", { data: { json: () => noPoster } });

    const [, options] = showNotification.mock.calls[0] as [string, Record<string, unknown>];
    expect(options.image).toBeUndefined();
    expect(options).toMatchObject({ tag: "watch:12", actions: BUTTONS, data: expect.objectContaining({ watchId: 12 }) });
  });

  it("AC3.8: tapping the notification itself opens /watches/<id> and asks the hub nothing", async () => {
    const fetch = vi.fn();
    answerWith(fetch);

    await fire("notificationclick", click(""));

    expect(openWindow).toHaveBeenCalledWith("https://hub.example/watches/12");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("AC3.9: \"Log, no rating\" logs the watch unrated on the hub, without opening the app", async () => {
    const fetch = hub(200, { id: 12, status: "logged" });
    answerWith(fetch);

    await fire("notificationclick", click("log-unrated"));

    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe("/api/watches/12/resolve");
    expect(init).toMatchObject({ method: "POST", credentials: "include" });
    expect(JSON.parse(String(init?.body))).toEqual({ rating: null });
    expect(openWindow).not.toHaveBeenCalled();
  });

  it("AC3.9: \"Don't log\" discards the watch on the hub, without opening the app", async () => {
    const fetch = hub(200, { id: 12, status: "discarded" });
    answerWith(fetch);

    await fire("notificationclick", click("discard"));

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][0]).toBe("/api/watches/12/discard");
    expect(fetch.mock.calls[0][1]).toMatchObject({ method: "POST", credentials: "include" });
    expect(openWindow).not.toHaveBeenCalled();
  });

  it("AC3.9: when the hub can't take the tap (offline, signed out, already handled, failing) the app opens at /watches/<id>", async () => {
    const failures = [vi.fn().mockRejectedValue(new TypeError("offline")), hub(401), hub(409), hub(500), hub(404)];
    for (const action of ["log-unrated", "discard"]) {
      for (const fetch of failures) {
        openWindow.mockClear();
        answerWith(fetch);
        await fire("notificationclick", click(action, 31));
        expect(fetch).toHaveBeenCalled();
        expect(openWindow).toHaveBeenCalledWith("https://hub.example/watches/31");
      }
    }
  });

  it("AC3.9: an unknown button opens /watches/<id> rather than doing nothing", async () => {
    const fetch = vi.fn();
    answerWith(fetch);

    await fire("notificationclick", click("something-new"));

    expect(openWindow).toHaveBeenCalledWith("https://hub.example/watches/12");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("AC3.8: the morning to-do and plain reminders are unchanged", async () => {
    await fire("push", { data: { json: () => ({ title: "Tomorrow", body: "Dentist", url: "/calendar", tag: "slot" }) } });

    const [, options] = showNotification.mock.calls[0] as [string, Record<string, unknown>];
    expect(options).toMatchObject({ body: "Dentist", tag: "slot", data: { url: "/calendar" } });
    expect(options.actions).toBeUndefined();
  });
});
