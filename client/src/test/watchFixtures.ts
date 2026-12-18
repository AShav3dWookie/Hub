import { vi } from "vitest";
import type {
  BulkWatchRequest,
  PendingWatchDTO,
  ResolveWatchRequest,
  WatchEntityRef,
  WatchHealthDTO,
  WatchInboxDTO,
  WatchProgressDTO,
} from "@logger/shared";

/**
 * Test data and a small in-memory hub for the Jellyfin watch screens (slice 3). The fake plays the
 * server's `/api/watches` routes as docs/jellyfin.md and slice 1 define them; assertions are about
 * what the screens show and what the fake hub ends up holding.
 */

let nextWatchId = 1;

export function resetWatchIds(): void {
  nextWatchId = 1;
}

export function makeWatch(over: Partial<PendingWatchDTO> = {}): PendingWatchDTO {
  const id = over.id ?? nextWatchId++;
  return {
    id,
    kind: "movie",
    title: `Film ${id}`,
    year: 2024,
    season: null,
    episodeCount: null,
    watchedAt: "2026-12-15T20:00:00.000Z",
    backfill: false,
    alreadyLogged: false,
    status: "pending",
    posterUrl: `/api/watches/${id}/poster`,
    entity: null,
    logId: null,
    createdAt: "2026-12-15T20:00:05.000Z",
    resolvedAt: null,
    ...over,
  };
}

/** The local date of 2026-12-15T20:00Z in any format the screens might choose. */
export const WATCHED_DATE = /15 Dec|Dec 15|15\/12\/2026|2026-12-15/;

export interface FakeWatchHub {
  watches: PendingWatchDTO[];
  /** Resolve bodies received, by watch id (target filled in as "suggested" when omitted). */
  resolved: Map<number, ResolveWatchRequest>;
  discarded: number[];
  bulk: BulkWatchRequest[];
  health: WatchHealthDTO;
  /** Slice 4: what the inbox lists as `inProgress`, in the hub's order (newest first). */
  progress: WatchProgressDTO[];
  fetch: ReturnType<typeof vi.fn>;
  /** Answer the next resolve of `id` with this status and error instead of resolving. */
  failResolve(id: number, status: number, error: string): void;
}

const json = (body: unknown, status = 200) =>
  Promise.resolve(
    new Response(body === undefined ? null : JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    }),
  );

/**
 * Stubs the global fetch with a hub holding `watches`. Other paths answer 404 `{ error }`, so a
 * screen that leans on some other endpoint shows its error path rather than hanging.
 */
export function fakeWatchHub(
  watches: PendingWatchDTO[],
  health?: Partial<WatchHealthDTO>,
  progress: WatchProgressDTO[] = [],
): FakeWatchHub {
  let newEntityId = 900;
  let newLogId = 500;
  const failures = new Map<number, { status: number; error: string }>();
  const hub: FakeWatchHub = {
    watches,
    resolved: new Map(),
    discarded: [],
    bulk: [],
    health: { lastWatchAt: null, reports: [], ...health },
    progress,
    fetch: vi.fn(),
    failResolve(id, status, error) {
      failures.set(id, { status, error });
    },
  };

  const find = (id: number) => hub.watches.find((w) => w.id === id);
  const log = (watch: PendingWatchDTO, entity: WatchEntityRef) => {
    watch.status = "logged";
    watch.entity = entity;
    watch.logId = newLogId++;
    watch.resolvedAt = "2026-12-16T09:00:00.000Z";
  };

  hub.fetch.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://hub.test");
    const method = init?.method ?? "GET";
    const path = url.pathname;

    if (method === "GET" && path === "/api/watches") {
      const pending = hub.watches.filter((w) => w.status === "pending");
      const inbox: WatchInboxDTO = {
        toRate: pending.filter((w) => !w.backfill),
        backfill: pending.filter((w) => w.backfill),
        inProgress: hub.progress,
      };
      return json(inbox);
    }
    if (method === "GET" && path === "/api/watches/health") return json(hub.health);
    if (method === "POST" && path === "/api/watches/bulk") {
      const body = JSON.parse(String(init?.body)) as BulkWatchRequest;
      hub.bulk.push(body);
      const result = { logged: 0, discarded: 0, skipped: 0 };
      for (const w of hub.watches.filter((x) => x.status === "pending" && (body.ids ? body.ids.includes(x.id) : x.backfill))) {
        if (body.action === "discard") {
          w.status = "discarded";
          result.discarded++;
        } else if (!body.ids && w.alreadyLogged) {
          result.skipped++;
        } else {
          log(w, w.entity ?? { id: newEntityId++, title: w.title, releaseYear: w.year });
          result.logged++;
        }
      }
      return json(result);
    }

    const match = /^\/api\/watches\/(\d+)(?:\/(resolve|discard))?$/.exec(path);
    if (match) {
      const id = Number(match[1]);
      const watch = find(id);
      if (!watch) return json({ error: "Watch not found" }, 404);
      const action = match[2];
      if (!action && method === "GET") return json(watch);
      if (action && method === "POST") {
        const failure = failures.get(id);
        if (failure) {
          failures.delete(id);
          return json({ error: failure.error }, failure.status);
        }
        if (watch.status !== "pending") return json({ error: `This watch is already ${watch.status}` }, 409);
        if (action === "discard") {
          watch.status = "discarded";
          watch.resolvedAt = "2026-12-16T09:00:00.000Z";
          hub.discarded.push(id);
          return json(watch);
        }
        const body = JSON.parse(String(init?.body ?? "{}")) as ResolveWatchRequest;
        const target = body.target ?? { type: "suggested" as const };
        hub.resolved.set(id, { rating: body.rating, target });
        if (target.type === "entity") {
          log(watch, { id: target.entityId, title: `Entity ${target.entityId}`, releaseYear: null });
        } else if (target.type === "new" || !watch.entity) {
          const title = target.type === "new" ? (target.title ?? watch.title) : watch.title;
          log(watch, { id: newEntityId++, title, releaseYear: watch.year });
        } else {
          log(watch, watch.entity);
        }
        return json(watch);
      }
    }
    return json({ error: "not faked" }, 404);
  });

  vi.stubGlobal("fetch", hub.fetch);
  return hub;
}

/** navigator.onLine as the screens read it. */
export function setOnline(online: boolean): void {
  vi.stubGlobal("navigator", { ...navigator, onLine: online });
}
