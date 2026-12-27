# Jellyfin watch logging: build plan

Spec: `docs/design/jellyfin-watch-logging.md` (approved, with the review's decisions in
`review.md`). Repos: **hub** (home repo, `c:\Users\Aaron\git\hub`) and **jellyfin-hub-logger**
(new, `c:\Users\Aaron\git\jellyfin-hub-logger`, created in slice 2).

The slice breakdown is the user's, agreed 2026-12-15: four slices, in this order. Each runs tests →
implement → review on its own. Slices 1–3 are movies only and done on automated tests alone;
slice 4 adds TV and holds the only real run.

| # | Slice | Repo(s) | Branch | ACs |
|---|---|---|---|---|
| 1 | Hub server | hub | `feat/jellyfin-1` off `feat/jellyfin` | 25 |
| 2 | Plugin | jellyfin-hub-logger | `feat/jellyfin-2` off `feat/jellyfin` (plugin repo) | 13 |
| 3 | Hub web client | hub | `feat/jellyfin-3` off `feat/jellyfin` | 10 |
| 4 | TV seasons + real run | hub + jellyfin-hub-logger | `feat/jellyfin-4` in each repo | 15 |

Open points that change an acceptance criterion are marked **(OP-n)** where they bite. Settle them
before that slice's tests are written; OP-1, OP-2 and OP-4 must be settled before slice 1.

---

## 1. The contract

This section is the single statement of the wire contract. Slice 1 writes it into
`hub/docs/jellyfin.md` word for word (plus a setup guide); nothing else restates it. Changes are
**additive only**; a breaking change gets a new path.

### Common to every plugin call

- Base URL: the hub's LAN address, `http://192.168.1.3:8090` in production. No nginx or Authelia in
  the path.
- `Authorization: Bearer hub_…`: a device token of scope **`jellyfin`**, minted in Settings →
  Devices.
- `User-Agent: jellyfin-hub-logger/<plugin version>` (e.g. `jellyfin-hub-logger/1.0.0.0`).
- `Content-Type: application/json`. The hub **ignores unknown fields** (no `.strict()`).
- The whole request body is capped at **1 MB** (1,048,576 bytes) on every `/api/watches` path.

| Auth outcome | Status | Body |
|---|---|---|
| valid `jellyfin` token | passes | |
| a real token of another scope (`device`, `logs`) | 403 | `{ "error": "This token is for <scope label> only" }` |
| unknown or revoked token | 401 | `{ "error": "Invalid device token" }` |
| no `Authorization` header | falls through to the session check: 401 with auth on, passes with auth off | |

### `POST /api/watches`: one finished movie or season

```json
{
  "eventKey": "movie:5b1e…:a91c…:2026-12-15T22:41:07Z",
  "kind": "movie",
  "watchedAt": "2026-12-15T22:41:07Z",
  "backfill": false,
  "title": "Dune: Part Two",
  "year": 2024,
  "season": null,
  "episodeCount": null,
  "runtimeMinutes": 166,
  "externalIds": { "tmdb": "693134", "imdb": "tt15239678", "tvdb": null },
  "jellyfin": { "itemId": "a91c…", "seriesId": null, "userName": "aaron" },
  "poster": { "contentType": "image/jpeg", "base64": "…" }
}
```

| Field | Rule |
|---|---|
| `eventKey` | required, string, 1–200 chars. Opaque to the hub; unique forever. Built by one plugin function (below). |
| `kind` | required, `"movie"` or `"tv_season"`. Until slice 4 the hub accepts `"movie"` only (a `tv_season` is a 400). |
| `watchedAt` | required, ISO 8601 date-time **with `Z` or an offset** (zod `datetime({ offset: true })`). |
| `backfill` | optional boolean, default `false`. `true` = from History import: no push. |
| `title` | required, trimmed, 1–300 chars. For a season, the **series** title. |
| `year` | optional integer 1850–2200 or null. For a season, the series' year (not shown in the push). |
| `season` | integer ≥ 1, **required** when `kind` is `tv_season`; ignored (stored null) for a movie. |
| `episodeCount` | optional integer ≥ 1 or null (`tv_season` only). |
| `runtimeMinutes` | optional integer ≥ 0 or null. Informational. |
| `externalIds` | optional object; each of `tmdb`, `imdb`, `tvdb` optional string or null. Other keys ignored. For a season these are the **series'** ids. |
| `jellyfin` | optional object: `itemId` string, `seriesId` string or null (`tv_season`: required), `userName` string. |
| `poster` | optional: `{ contentType: "image/jpeg" \| "image/png" \| "image/webp", base64: string }`. Meant to be a JPEG about 600 px on its long side (~100 kB). A poster the hub can't decode is dropped and the watch is still stored. |

**`eventKey`**, built by the plugin's one `EventKeys` function, used by the live path and History
import alike, so one watch always has one key:

- `movie:<jfUserId>:<itemId>:<LastPlayedDate>`
- `tv_season:<jfUserId>:<seasonId>:<LastPlayedDate of the season's finale>` **(OP-4: "finale" is the
  latest `LastPlayedDate` among the season's non-virtual episodes)**

Ids are Jellyfin GUIDs in `N` format (32 lowercase hex digits, no dashes). `LastPlayedDate` is UTC
ISO 8601 truncated to whole seconds with a `Z`: `yyyy-MM-ddTHH:mm:ssZ`. `watchedAt` carries the
same instant.

**Responses**, and what the plugin's outbox does with each:

| Status | Body | Meaning | Outbox |
|---|---|---|---|
| 201 | `{ "id": 12, "status": "pending" }` | New watch stored | Done |
| 200 | `{ "id": 12, "status": "pending" \| "logged" \| "discarded" }` | That `eventKey` is already known, in any state | Done |
| 400 | `{ "error": "…", "details": … }` | Body invalid, or malformed JSON | Park as dead-letter, show it on the config page, carry on with the queue |
| 401 / 403 | `{ "error": "…" }` | Token revoked or wrong scope | Pause the whole queue, show "token rejected" |
| 413 | `{ "error": "…" }` | Body over 1 MB | Resend once without `poster`; a second 413 is a dead-letter |
| 5xx, network error | | Hub down or failing | Back off and retry; this event keeps its place |

The hub stores the watch and **responds before** it sends the phone prompt; a 200 never re-sends.

### `POST /api/watches/ping`: health report and connection test

Request: `{ "outboxQueued": 0, "deadLetters": 0, "lastError": null }` (`outboxQueued`,
`deadLetters` integers ≥ 0; `lastError` string ≤ 2000 chars or null). Response **200**
`{ "version": "1.8.0" }` (the hub's `APP_VERSION`). The hub keeps the latest report per token. The
plugin calls it from Test connection and every 15 minutes. Auth, 400, 401/403 and 413 as above.

### `PUT /api/watches/progress`: mid-season progress *(slice 4)*

Request:
```json
{ "jellyfin": { "seriesId": "…" }, "seriesTitle": "Severance", "season": 2, "watched": 4,
  "total": 10, "externalIds": { "tmdb": "95396", "imdb": null, "tvdb": "371980" },
  "updatedAt": "2026-12-15T22:41:07Z" }
```
Response **204**. Upserted on `jellyfin.seriesId` + `season`, never on the title. `watched = 0` or
`watched >= total` deletes the row, and so does a `tv_season` intake for that series and season.
**(OP-6)** A report whose `updatedAt` is older than the stored row's is ignored (still 204). Same
status table as `POST /api/watches`.

### Contract tests

- **Hub side** (slice 1): `hub/server/src/routes/watches.contract.test.ts`, "the Jellyfin plugin
  contract (docs/jellyfin.md)". Auth on, a real `jellyfin` token, the example body above. One test
  per status-table row and per endpoint, plus unknown-field tolerance. Slice 4 adds `tv_season`
  and `PUT /progress` cases.
- **Plugin side** (slice 2): `jellyfin-hub-logger/tests/Jellyfin.Plugin.HubLogger.Tests/Contract/HubContractTests.cs`,
  run only by `e2e/contract.sh` (local-only, like hub's `companion:contract`). It drives the
  plugin's real `HubClient` and `Outbox` against a hub container built from `../hub`. **(OP-8)**
  Slice 4 adds `tv_season` and progress cases.
- Both sides use the same example body: hub inline in the contract test, plugin as the golden
  fixture `tests/Jellyfin.Plugin.HubLogger.Tests/Fixtures/watch-event.movie.json`.

---

## 2. Interfaces

### 2.1 Hub (`hub/`)

Binding rules: CLAUDE.md "Category configuration is the single source of truth", "Shared business
rules", "DTO construction / the N+1 rule" (never hand-build a `LogDTO`: resolve goes through
`createLog`), "Server layering" (thin routes, zod in `lib/validation.ts`, `idParam`, services take
`db` first, `photosDir` passed explicitly), "Voice commands & device tokens" (scopes), "Push
notifications" (`PushSender` passed in, never import `web-push`), "The hub's log" (never log a
token), "Client" (mobile-first, `ui.tsx` classes), "Tests" (outcomes, not transport).

**Shared** (`shared/src/`)

- `devices.ts`: `DEVICE_TOKEN_SCOPES = ["device", "logs", "jellyfin"]`, plus
  `DEVICE_TOKEN_SCOPE_LABELS: Record<DeviceTokenScope, string>` (`device` "a device", `logs`
  "reading logs", `jellyfin` "the Jellyfin plugin"), used by the 403 text and Settings.
- `serverLogs.ts`: add `"watches"` to `SERVER_LOG_SOURCES`.
- `watches.ts` (new, exported from `index.ts`):

```ts
export const WATCH_KINDS = ["movie", "tv_season"] as const;
export type WatchKind = (typeof WATCH_KINDS)[number];
export const WATCH_STATUSES = ["pending", "logged", "discarded"] as const;
export type WatchStatus = (typeof WATCH_STATUSES)[number];

/** The plugin's POST /api/watches body (docs/jellyfin.md). */
export interface WatchEventRequest {
  eventKey: string; kind: WatchKind; watchedAt: string; backfill?: boolean;
  title: string; year?: number | null; season?: number | null; episodeCount?: number | null;
  runtimeMinutes?: number | null;
  externalIds?: { tmdb?: string | null; imdb?: string | null; tvdb?: string | null };
  jellyfin?: { itemId?: string; seriesId?: string | null; userName?: string };
  poster?: { contentType: "image/jpeg" | "image/png" | "image/webp"; base64: string };
}
export interface WatchIntakeResponse { id: number; status: WatchStatus }

export interface WatchEntityRef { id: number; title: string; releaseYear: number | null }
export interface PendingWatchDTO {
  id: number; kind: WatchKind; title: string; year: number | null; season: number | null;
  episodeCount: number | null; watchedAt: string; backfill: boolean; alreadyLogged: boolean;
  status: WatchStatus;
  /** `/api/watches/<id>/poster`, or null when there is none (never sent, undecodable, or pruned). */
  posterUrl: string | null;
  /** Pending: the suggested entity (null = "new"). Logged: the entity it was logged against. */
  entity: WatchEntityRef | null;
  logId: number | null; createdAt: string; resolvedAt: string | null;
}
/** Where a resolve logs. Omitted = "suggested": the suggested entity, or new if there is none. */
export type ResolveWatchTarget =
  | { type: "suggested" }
  | { type: "entity"; entityId: number }
  | { type: "new"; title?: string };
export interface ResolveWatchRequest { rating: number | null; target?: ResolveWatchTarget }
export interface BulkWatchRequest { action: "log" | "discard"; ids?: number[] }
export interface BulkWatchResult { logged: number; discarded: number; skipped: number }
export interface WatchInboxDTO {
  /** Pending, not backfill; newest watchedAt first, id tie-break. */
  toRate: PendingWatchDTO[];
  /** Pending backfill; same order. */
  backfill: PendingWatchDTO[];
  /** Slice 4; always [] before it. */
  inProgress: WatchProgressDTO[];
}
export interface PluginPingRequest { outboxQueued: number; deadLetters: number; lastError: string | null }
export interface PluginPingResponse { version: string }
export interface PluginReportDTO {
  tokenId: number; outboxQueued: number; deadLetters: number; lastError: string | null; reportedAt: string;
}
export interface WatchHealthDTO { lastWatchAt: string | null; reports: PluginReportDTO[] }
export const WATCH_NOTIFICATION_ACTIONS = [
  { action: "log-unrated", title: "Log, no rating" },
  { action: "discard", title: "Don't log" },
] as const;
export type WatchNotificationAction = (typeof WATCH_NOTIFICATION_ACTIONS)[number]["action"];
/** "Finished Dune: Part Two (2024). Rate it?" / slice 4: "Finished Severance S2. Rate it?" (OP-5) */
export function watchPromptTitle(w: { kind: WatchKind; title: string; year: number | null; season: number | null }): string;

// slice 4
export interface WatchProgressRequest {
  jellyfin: { seriesId: string }; seriesTitle: string; season: number; watched: number; total: number;
  externalIds?: { tmdb?: string | null; imdb?: string | null; tvdb?: string | null }; updatedAt: string;
}
export interface WatchProgressDTO { seriesTitle: string; season: number; watched: number; total: number; updatedAt: string }
```

**Schema** (`server/src/db/schema.ts`, migration via root `npm run db:generate`; all server-only,
never in the sync feed, the replica or parity):

- `pending_watches`: `id` pk; `event_key` text not null **unique**; `kind`; `title`; `year`;
  `season`; `episode_count`; `external_ids` json; `jellyfin_item_id`; `jellyfin_series_id`;
  `poster_filename` (nullable); `watched_at`; `backfill` bool; `already_logged` bool; `status`
  (`pending`/`logged`/`discarded`); `entity_id` → entities **ON DELETE SET NULL** (suggested while
  pending, chosen once logged); `log_id` → logs **ON DELETE SET NULL**; `created_at`;
  `resolved_at`. Index on (`status`, `backfill`). **Rows are never pruned.**
- `entity_external_ids`: `id` pk; `entity_id` → entities **cascade**; `category`; `provider`
  (`tmdb`/`imdb`/`tvdb`); `external_id`; **unique (`category`, `provider`, `external_id`)**.
- `plugin_reports`: `token_id` pk → device_tokens **cascade**; `outbox_queued`; `dead_letters`;
  `last_error`; `reported_at`.
- Slice 4: `watch_progress` (`series_id`, `season` unique together; `series_title`, `watched`,
  `total`, `external_ids` json, `updated_at`) and `logs.season` (integer, nullable, synced).

**Service** `server/src/services/watchService.ts` (the implementer may split helpers into
`watchMatching.ts` / `watchPosters.ts` / `watchPush.ts`; the exported surface is this):

```ts
export interface WatchClock { now?: Date; timeZone?: string } // defaults: new Date(), config.notifyTimezone
export const POSTER_RETENTION_DAYS = 30;
export const WATCH_PUSH_TTL_SECONDS = 86_400;

/** Insert-or-ignore on eventKey; only a new row gets a poster, a suggestion, already_logged and (unless backfill) a push. Also prunes posters of watches resolved > 30 days ago. */
export async function receiveWatch(db: AppDb, photosDir: string, input: WatchEventRequest, clock?: WatchClock):
  Promise<{ created: boolean; watch: PendingWatchDTO }>;
export function getInbox(db: AppDb): WatchInboxDTO;
export function getWatch(db: AppDb, id: number): PendingWatchDTO;                    // 404
export function resolveWatch(db: AppDb, id: number, input: ResolveWatchRequest, clock?: WatchClock):
  { watch: PendingWatchDTO; log: LogDTO };                                          // 404 / 409 / 400
export function discardWatch(db: AppDb, id: number, clock?: WatchClock): PendingWatchDTO; // 404 / 409
export function bulkWatches(db: AppDb, input: BulkWatchRequest, clock?: WatchClock): BulkWatchResult;
/** Absolute path of the stored poster, or null (none / pruned). */
export function watchPosterPath(db: AppDb, photosDir: string, id: number): string | null;
export function recordPluginReport(db: AppDb, tokenId: number, report: PluginPingRequest, clock?: WatchClock): void;
export function getWatchHealth(db: AppDb): WatchHealthDTO;
/** The phone prompt for a new watch. Never throws; logs the outcome under `watches`; returns devices that accepted. */
export async function sendWatchPrompt(db: AppDb, watch: PendingWatchDTO, send: PushSender): Promise<number>;
// slice 4
export function recordProgress(db: AppDb, input: WatchProgressRequest): void;
```

Rules the service owns (each traced to the spec):
- **Matching** (receive step 3), first hit wins: (1) an `entity_external_ids` row with the same
  category and any of the event's provider ids; (2) movies: an entity titled `"<title> (<year>)"`,
  then an entity titled `"<title>"` whose `releaseYear` equals `year` or is null **(OP-1)**; TV:
  an entity titled `"<title>"`; (3) none = "new". Category: `movie` for `kind: movie`, `tv` for
  `tv_season`.
- **Resolve as new / edited title** (Q1, F2): with no clash, `findOrCreateEntity` with
  `releaseYear: year` (movies). If an entity of the same category already has that title, create
  `"<title> (<year>)"`; if that title exists too it is the same film and is used. A clash with no
  `year` is a **400** "pick it or change the title" **(OP-2)**. Never attaches silently to the
  clashing entity. Then `createLog({ entityId, rating, date, notes: null, people: [] })`.
- **Dates** (F12): movie `localTime(new Date(watchedAt), timeZone).dateISO`; TV (slice 4) that
  local date's year + `-01-01`.
- **External ids** (F4): on resolve, every provider id of the watch is upserted onto the chosen
  entity; an id mapped to another entity is moved (the user wins) and a `watches` log line says so.
- **State machine** (F10): only `pending` → `logged` | `discarded`; anything else is
  `ConflictError` (409).
- **Bulk** (Q3, F13): without `ids`, applies to every pending **backfill** watch, and `log`
  skips `already_logged`; with `ids`, applies to exactly those pending watches (including flagged
  ones); non-pending ids count as `skipped`. Bulk log is unrated, against the suggested entity
  (or new).
- **Push** (F10): payload `{ title: watchPromptTitle(w), body: "Tap to rate it", url:
  "/watches/<id>", tag: "watch:<id>", actions: WATCH_NOTIFICATION_ACTIONS, image:
  "/api/watches/<id>/poster" (only with a poster), watchId: <id> }`, TTL 86 400 s, via
  `sendToDevices`. No retry. No device accepting is a `watches` warn line.
- **Posters** (F15, F5): sharp → webp at `<photosDir>/watches/watch-<uuid>.webp` **(OP-12)**,
  never `_thumb.webp`. Receive deletes the files of watches resolved more than 30 days ago and
  nulls `poster_filename`; rows stay.
- **Log lines** under `watches` for intake (new and repeat), resolve, discard, bulk, remap and push
  result. Never the token or the poster bytes.

**Errors**: add `ConflictError` (409) to `lib/errors.ts`. `middleware/errorHandler.ts` passes
through body-parser errors: an error with `type === "entity.too.large"` (or `status` 413) is a 413
`{ error: "Request body too large" }`; `type === "entity.parse.failed"` is a 400
`{ error: "Malformed JSON" }`; neither is logged as a 500. This applies to every route.

**Middleware**:
- `deviceAuth.ts`: the 403 text comes from `DEVICE_TOKEN_SCOPE_LABELS[device.scope]`.
- `auth.ts`: new `refuseDeviceTokens` (any `Authorization` header → 403
  `{ error: "This needs a signed-in browser" }`), used with `requireAuth` on the session-only
  watches routes, so the plugin's token can't resolve watches even with auth off (F9).

**Routes** `server/src/routes/watches.ts`, `createWatchesRouter(db, photosDir, getPush: () =>
PushOptions)`, **guards per route, none on the router** (F9). Thin handlers; async ones chain
`.then(...).catch(next)`; ids through `idParam`.

| Method + path | Guard | Body / result |
|---|---|---|
| `POST /api/watches` | `requireDeviceOrSession(db, "jellyfin")` | `WatchEventRequest` → 201/200 `WatchIntakeResponse`; then the push, not awaited |
| `POST /api/watches/ping` | same | `PluginPingRequest` → 200 `PluginPingResponse`; stored when the caller is a token |
| `PUT /api/watches/progress` *(slice 4)* | same | `WatchProgressRequest` → 204 |
| `GET /api/watches` | `requireAuth` + `refuseDeviceTokens` | `WatchInboxDTO` |
| `GET /api/watches/health` | same | `WatchHealthDTO` |
| `POST /api/watches/bulk` | same | `BulkWatchRequest` → 200 `BulkWatchResult` |
| `GET /api/watches/:id` | same | `PendingWatchDTO` (any status) / 404 |
| `GET /api/watches/:id/poster` | same | `image/webp`, `Cache-Control: private, no-store` / 404 |
| `POST /api/watches/:id/resolve` | same | `ResolveWatchRequest` → 200 `{ watch, log }` / 400 / 404 / 409 |
| `POST /api/watches/:id/discard` | same | → 200 `PendingWatchDTO` / 404 / 409 |

**`app.ts`**: `app.use("/api/watches", express.json({ limit: "1mb" }))` **before** the global
`express.json()`; mount `createWatchesRouter` (not behind a router-level guard) sharing the lazily
resolved push options with the notifications router (extract the `getPush` resolver). `index.ts`
already passes the production sender.

**`lib/webPush.ts`**: `PushPayload` gains `image?: string` and `watchId?: number`.

**Validation** (`lib/validation.ts`): `watchEventSchema`, `pluginPingSchema`,
`resolveWatchSchema` (rating integer 1–5 or null), `bulkWatchSchema`, and in slice 4
`watchProgressSchema`. No `.strict()`.

**Client** (slice 3; online-only, because the tables are server-only):
- `client/src/api/watches.ts`: `useWatchInbox()`, `useWatch(id)`, `useResolveWatch()`,
  `useDiscardWatch()`, `useBulkWatches()`, `useWatchHealth(enabled)`. Query key `["watches"]`
  (+ `["watch", id]`, `["watches-health"]`). Writes follow `api/todo.ts`: `useMutation` +
  `refreshAfterMutation` (they can't be queued offline, so not `useRefreshingMutation`), so the
  new log reaches the replica by sync.
- `client/src/routes/Watches.tsx` (`/watches`): "To rate" list, "From history" section with
  "Log all unrated" / "Discard all" (confirm first), "Already logged" badge, slice 4's "In
  progress" strip. Offline: a "needs a connection" note, like the To-do Today card hides.
- `client/src/routes/WatchRate.tsx` (`/watches/:id`): poster, title, year (season), watched date;
  "Logs to: <entity>" or "New: <title>" with **Change…** (entity autocomplete for the category,
  or "New" with an editable title); `StarRating`; **Log** (needs a rating), **Log without
  rating**, **Don't log**. A non-pending watch shows its outcome instead of the buttons. Uses
  `useUnsavedChanges` while a rating or title is picked but not sent.
- `client/src/components/WatchesCard.tsx` on Home: "N to rate" **(OP-3)** linking `/watches`.
- `routes/Settings.tsx` Devices: the scope select offers "Jellyfin"; a `jellyfin` token's row
  shows "Last watch <time>", "Last report <time>", and the reported outbox ("3 queued · 1 dead
  letter · <last error>").
- `client/src/sw/watchActions.ts` (mirrors `todoActions.ts`): `watchNotificationOptions(message)`
  and `handleWatchAction(action, watchId, deps)`; `sw.ts` routes a push with `watchId` and a click
  with `data.watchId` to it. `log-unrated` → `POST /api/watches/:id/resolve { rating: null }`,
  `discard` → `POST /api/watches/:id/discard`; success opens nothing; any non-2xx or a throw opens
  `/watches/:id`; a tap on the body opens `/watches/:id`.
- `App.tsx`: routes `/watches` and `/watches/:id` inside `ProtectedRoute` + `Layout`.

### 2.2 Plugin (`jellyfin-hub-logger/`, new)

Name `jellyfin-hub-logger`; display name **Hub Logger**; namespace `Jellyfin.Plugin.HubLogger`;
plugin GUID **`fe8c606d-8039-4da9-90b5-d82260f9a94a`** (OP-15). Targets Jellyfin 12.3+ (.NET 10,
`JellyfinVersion` 12.3.0), manifest `targetAbi` `12.3.0.0`. No File Transformation, no client
script, no bundled image library.

Layout (modelled on `jellyfin-cast-overlay`):

```
.editorconfig  .gitattributes (* text=auto eol=lf)  .gitignore  LICENSE (GPLv3)  README.md  CLAUDE.md
Directory.Build.props            Jellyfin.Plugin.HubLogger.slnx
scripts/dotnet.sh                # SDK 10 in Docker; volume hublogger-nuget; extra docker args from DOTNET_DOCKER_ARGS
scripts/jprm.Dockerfile  scripts/release.sh
.github/workflows/test.yaml      # unit + e2e matrix 12.3/12.4 (not contract)
.github/workflows/release.yaml   # on v* tag: test, then scripts/release.sh
src/Jellyfin.Plugin.HubLogger/
  Jellyfin.Plugin.HubLogger.csproj  build.yaml  Plugin.cs  PluginServiceRegistrator.cs
  Configuration/PluginConfiguration.cs  Configuration/configPage.html
  Watching/EventKeys.cs  WatchEvent.cs  WatchEventBuilder.cs  IPosterSource.cs  PosterSource.cs  PlaybackWatcher.cs
  Watching/SeasonCompletion.cs  ProgressReporter.cs            # slice 4
  Hub/IHubClient.cs  HubClient.cs  HubResponse.cs
  Outbox/IOutbox.cs  Outbox.cs  OutboxStatus.cs  OutboxWorker.cs
  Import/HistoryImport.cs
  Api/HubLoggerController.cs
tests/Jellyfin.Plugin.HubLogger.Tests/   # xunit + Moq (+ Microsoft.Extensions.TimeProvider.Testing)
  Fixtures/watch-event.movie.json  Contract/HubContractTests.cs  Contract/ContractFactAttribute.cs  …
e2e/run.sh  e2e/docker-compose.yml  e2e/stub-hub/server.mjs  e2e/fixtures/…  e2e/tests/*.spec.ts
e2e/package.json  e2e/playwright.config.ts
e2e/contract.sh
```

Public surface (signatures the tests bind to; private shape is the implementer's):

```csharp
public class PluginConfiguration : BasePluginConfiguration {
    public string HubUrl { get; set; } = "http://192.168.1.3:8090";
    public string HubToken { get; set; } = "";
    public Guid TrackedUserId { get; set; } = Guid.Empty;   // Empty = not configured: nothing is watched
}

public static class EventKeys {
    public static string ToIsoSeconds(DateTime utcOrLocal);            // "yyyy-MM-ddTHH:mm:ssZ", UTC, truncated
    public static string Movie(Guid userId, Guid itemId, DateTime lastPlayed);
    public static string Season(Guid userId, Guid seasonId, DateTime finaleLastPlayed);   // slice 4
}

// System.Text.Json, camelCase, nulls written (matches the contract fixture)
public sealed record WatchEvent(string EventKey, string Kind, string WatchedAt, bool Backfill, string Title,
    int? Year, int? Season, int? EpisodeCount, int? RuntimeMinutes, ExternalIds ExternalIds,
    JellyfinRef Jellyfin, Poster? Poster);
public sealed record ExternalIds(string? Tmdb, string? Imdb, string? Tvdb);
public sealed record JellyfinRef(string ItemId, string? SeriesId, string UserName);
public sealed record Poster(string ContentType, string Base64);

public interface IPosterSource { Poster? GetPoster(BaseItem item); }        // PosterSource: IImageProcessor, ~600 px JPEG; null on any failure
public class WatchEventBuilder {
    public WatchEventBuilder(IPosterSource posters);
    public WatchEvent ForMovie(Movie movie, User user, DateTime lastPlayed, bool backfill);
    public WatchEvent ForSeason(Season season, Series series, User user, DateTime finaleLastPlayed, int episodeCount, bool backfill); // slice 4
}

public class PlaybackWatcher : IHostedService {   // subscribes to ISessionManager.PlaybackStopped
    public PlaybackWatcher(ISessionManager sessions, IUserDataManager userData, WatchEventBuilder builder,
        IOutbox outbox, ILogger<PlaybackWatcher> logger);   // slice 4 adds SeasonCompletion, ProgressReporter
}

public enum HubOutcome { Done, Invalid, TokenRejected, TooLarge, Transient }
public sealed record HubResponse(HubOutcome Outcome, int? StatusCode, string? Error);
public sealed record PluginReport(int OutboxQueued, int DeadLetters, string? LastError);
public sealed record PingResult(HubOutcome Outcome, string? HubVersion, string? Error);
public interface IHubClient {
    Task<HubResponse> PostWatchAsync(WatchEvent watch, CancellationToken ct);
    Task<PingResult> PingAsync(PluginReport report, CancellationToken ct);
    Task<HubResponse> PutProgressAsync(ProgressUpdate update, CancellationToken ct);   // slice 4
}
public class HubClient : IHubClient {
    public HubClient(HttpClient http, Func<PluginConfiguration> config);   // registered via IHttpClientFactory
}

public sealed record DeadLetter(string EventKey, string Title, int? StatusCode, string Error, DateTimeOffset At);
public sealed record OutboxStatus(int Queued, IReadOnlyList<DeadLetter> DeadLetters, string? LastError,
    bool TokenRejected, DateTimeOffset? NextAttemptAt);
public interface IOutbox {
    bool Enqueue(WatchEvent watch);                 // false when that eventKey is already queued or dead-lettered
    Task DrainAsync(CancellationToken ct);          // sends in order until empty, paused or backing off
    OutboxStatus GetStatus();
    bool RetryDeadLetter(string eventKey);
    bool DropDeadLetter(string eventKey);
    void Resume();                                  // clears "token rejected" and the backoff
}
public class Outbox : IOutbox {
    public Outbox(string filePath, IHubClient hub, TimeProvider time, ILogger<Outbox> logger);
}
public class OutboxWorker : BackgroundService { }   // drains on enqueue and on backoff expiry; pings every 15 min; resumes on config save

public sealed record ImportResult(int Queued, int AlreadyQueued);
public class HistoryImport {
    public HistoryImport(ILibraryManager library, IUserManager users, IUserDataManager userData,
        WatchEventBuilder builder, IOutbox outbox);
    public ImportResult Run();                      // tracked user's played movies (slice 4: + fully played seasons)
}

[ApiController, Route("HubLogger"), Authorize(Policy = "RequiresElevation")]
public class HubLoggerController : ControllerBase {
    [HttpGet("Status")]                          public ActionResult<OutboxStatus> GetStatus();
    [HttpPost("TestConnection")]                 public Task<ActionResult<PingResult>> TestConnection();
    [HttpPost("ImportHistory")]                  public ActionResult<ImportResult> ImportHistory();
    [HttpPost("DeadLetters/{eventKey}/Retry")]   public ActionResult RetryDeadLetter(string eventKey);   // 204 / 404
    [HttpDelete("DeadLetters/{eventKey}")]       public ActionResult DropDeadLetter(string eventKey);    // 204 / 404
}
```

`PluginServiceRegistrator`: `AddHttpClient<IHubClient, HubClient>()`, singletons for
`WatchEventBuilder`, `IPosterSource`, `IOutbox` (file `outbox.json` in the plugin's data folder),
`HistoryImport`; `AddHostedService<PlaybackWatcher>()` and `<OutboxWorker>()`.

Behaviour notes the tests pin: the `PlaybackStopped` handler only builds and enqueues, then
returns; it never awaits the hub (F1). `TrackedUserId == Guid.Empty` or an empty `HubUrl`/`HubToken`
means nothing is watched and nothing is sent. Backoff after a 5xx/network error: 30 s, doubling,
capped at 15 min, reset by a success **(OP-7)**. "Token rejected" clears on a configuration save or
a successful Test connection (OP-7). `lastError` sent in a ping is at most 500 chars.

### 2.3 Build profile for `jellyfin-hub-logger/CLAUDE.md` (written in slice 2)

```markdown
## Build profile

Used by the build-feature pipeline (`~/.claude/skills/build-feature`).

- **Shell:** Git Bash on the host. Only Docker is needed: there is no local .NET SDK. Never install
  one; everything goes through `scripts/dotnet.sh` (the .NET 10 SDK image) and `e2e/*.sh`.
- **Build/typecheck:** `scripts/dotnet.sh build Jellyfin.Plugin.HubLogger.slnx -c Release`
  (warnings are errors; StyleCop and the analyzers run in the build).
- **Check (must be green before any commit):** `scripts/dotnet.sh build Jellyfin.Plugin.HubLogger.slnx -c Release && scripts/dotnet.sh test Jellyfin.Plugin.HubLogger.slnx`.
- **One test class:** `scripts/dotnet.sh test Jellyfin.Plugin.HubLogger.slnx --filter FullyQualifiedName~<Class>`.
- **Coverage:** none enforced.
- **Done steps per slice:** the check, then `e2e/run.sh` (Jellyfin 12.3) **and**
  `JELLYFIN=12.4 e2e/run.sh`: Jellyfin with the plugin and a stub hub, Playwright for the config
  page. Any change to what the plugin sends: `e2e/contract.sh` (local-only, needs `../hub`; builds
  the hub image and runs `HubContractTests` against it). A change that only the NAS can prove needs
  the real run (the user's to approve).
- **Costs money or touches shared infra (ask first):** creating or pushing the GitHub repo, pushing
  a `v*` tag (publishes a release the NAS installs from), anything on the NAS (see `../nas/CLAUDE.md`).
- **Architecture rules reviewers check:** CLAUDE.md "Contract" (the hub owns it:
  `../hub/docs/jellyfin.md`; additive only), "Event path" (the `PlaybackStopped` handler never
  waits on the network), "Outbox" (the status table; a bad event never blocks the queue), "One
  eventKey function", "No bundled image library".
- **Git:** a multi-slice feature has an integration branch `feat/<name>` off `main`; each slice is
  `feat/<name>-<n>` off it, merged back `--no-ff`. Only the user merges to `main`. No remote until
  the user approves creating `AShav3dWookie/jellyfin-hub-logger` (public, so the NAS can fetch the
  manifest).
- **Tracking:** the hub's epic (`AShav3dWookie/Hub` #33) and its sub-issues; this repo has none.
- **Processes to clean up:** `docker compose -p hublogger-e2e down -v` and the contract containers
  (`hublogger-contract-*`) if a run is interrupted; `KEEP=1` runs are left up on purpose.
```

---

## 3. Slices

### Slice 1: Hub server (hub)

**Scope:** the `jellyfin` scope and its 403 text; the `watches` log source; `shared/src/watches.ts`;
`pending_watches`, `entity_external_ids`, `plugin_reports` and their migration; intake (POST,
ping) with the 1 MB body limit and body-parser error pass-through; matching; resolve with the
title-clash rule and external-id remap; discard; the state machine; bulk; the event-driven push;
poster storage, its route and prune; health data; `docs/jellyfin.md`; the hub-side contract test.
Movies only. No client UI.

**Acceptance criteria**

- **AC1.1** *(Shared; F9)* A `jellyfin`-scope token can be created through
  `POST /api/device-tokens` and is listed with that scope.
- **AC1.2** *(Contract; receive)* A valid movie event with a `jellyfin` token is a 201
  `{ id, status: "pending" }`, and the watch appears in `GET /api/watches` `toRate` with its
  title, year, season null, `watchedAt`, `backfill: false`. `GET /api/watches/:id` returns it.
- **AC1.3** *(Contract; F7)* Re-sending a known `eventKey` is a 200 with the same `id` and its
  current status, whether the watch is pending, logged or discarded; nothing new is created (no
  second watch, no log, no push).
- **AC1.4** *(F5)* A key whose watch was resolved 31 days ago is still a 200 and creates nothing:
  rows are never pruned.
- **AC1.5** *(F7)* Two concurrent posts of one key give exactly one 201 and one 200, one watch,
  and never a 500.
- **AC1.6** *(Contract; F7, F12)* An invalid body (missing `eventKey`/`title`, unknown `kind`,
  `watchedAt` without `Z` or offset, non-integer `year`) is a 400 `{ error, details }` and stores
  nothing. A `watchedAt` with an offset is accepted, and unknown fields are ignored (201).
- **AC1.7** *(F3)* A request body over 1 MB to `/api/watches` is a 413, and a body of about
  900 kB is accepted (the global 100 kB parser doesn't intercept it). Malformed JSON is a 400, on
  `/api/watches` and on any other route; neither is a 500 or a `http` error log entry.
- **AC1.8** *(F9; with auth on)* Intake accepts a `jellyfin` token. A `device` or `logs` token on
  `POST /api/watches` or `/ping` is a 403 whose message names that token's scope; an unknown
  token is a 401. A `jellyfin` token is refused (401/403) on every inbox route (list, get, poster,
  resolve, discard, bulk, health) and changes nothing, and is refused off `/api/watches` (e.g.
  `GET /api/entities`). A signed-in session uses the inbox routes.
- **AC1.9** *(F9; auth off)* A request carrying any bearer token to an inbox route is a 403 and
  changes nothing; the same request without one works.
- **AC1.10** *(receive step 3; F4; OP-1)* The suggestion is, in order: an entity whose stored
  external id (same category) matches, even when its title differs; then an entity titled
  `"<title> (<year>)"`; then one titled `"<title>"` with the same or no release year; otherwise
  none ("new"). An external id stored on a TV entity never matches a movie.
- **AC1.11** *(F13)* A movie whose suggested entity already has any log has
  `alreadyLogged: true`; it can still be resolved normally.
- **AC1.12** *(resolve)* Resolving with a rating 1–5 or null against the suggested entity or
  another movie entity creates one log on it with that rating, visible on
  `GET /api/entities/:id`; the watch becomes `logged` with `entity` and `logId` set, and leaves
  the inbox. A rating outside 1–5 is a 400; a target entity of another category is a 400; an
  unknown entity is a 404; none of them change the watch.
- **AC1.13** *(F12)* The log's date is the local date of `watchedAt` in `NOTIFY_TIMEZONE`
  (Europe/London): `2026-07-14T23:30:00Z` → `2026-07-15` (BST), `2026-12-14T23:30:00Z` →
  `2026-12-14` (GMT), `2026-12-31T23:59:59Z` → `2026-12-31`, `2027-01-01T00:30:00+01:00` →
  `2026-12-31`.
- **AC1.14** *(Q1, F2; OP-2)* Resolving as new creates a movie entity with the watch's title and
  release year. When a movie with that title exists, the new entity is `"<title> (<year>)"` and the
  existing one gets no log; when `"<title> (<year>)"` also exists, the log goes on it. An edited
  title follows the same rule. A TV entity with the same title is not a clash. A clash when the
  watch has no year is a 400 and changes nothing.
- **AC1.15** *(F4)* After a resolve, a new watch carrying any of the same external ids suggests the
  chosen entity. Resolving a watch to entity B while its id is mapped to A moves the mapping to B
  (the next watch suggests B), writes a `watches` log line about the move, and is never a 500.
- **AC1.16** *(F10)* Discarding a pending watch makes it `discarded`, removes it from the inbox and
  creates no log. Resolving or discarding a watch that isn't pending is a 409 and creates nothing.
  An unknown id is a 404 on get, poster, resolve and discard.
- **AC1.17** *(Q3, F13)* Bulk `log` without ids logs every pending backfill watch unrated and
  skips `alreadyLogged` ones; with `ids` it logs exactly those, flagged ones included; bulk
  `discard` discards. Pending non-backfill watches are untouched by the no-ids form; the result
  counts logged, discarded and skipped.
- **AC1.18** *(Push)* A new non-backfill watch sends one notification to each subscribed device:
  title `Finished Dune: Part Two (2024). Rate it?`, url `/watches/<id>`, tag `watch:<id>`, TTL
  86 400 s, the actions "Log, no rating" and "Don't log", and the poster URL as image when there is
  a poster (no image otherwise).
- **AC1.19** *(F10)* The 201 doesn't wait on the push (a sender that never settles still gets a
  201). A 200 repeat never re-sends. A backfill watch sends nothing. A send no device accepts
  writes a `watches` log line and isn't retried.
- **AC1.20** *(F15)* A decodable poster is stored and `GET /api/watches/:id/poster` serves it as
  `image/webp` to a session, and `posterUrl` points to it. An undecodable poster is dropped: the
  watch is still a 201, `posterUrl` is null, the poster route is a 404.
- **AC1.21** *(F5)* On intake, the posters of watches resolved more than 30 days ago are deleted
  (their poster route becomes a 404 and `posterUrl` null) while one resolved 29 days ago keeps its
  poster; the rows themselves stay.
- **AC1.22** *(Q4, F11)* `POST /api/watches/ping` with a `jellyfin` token and a valid report is a
  200 `{ version }`; `GET /api/watches/health` then shows that token's report (queued, dead
  letters, last error, `reportedAt`) and `lastWatchAt` = the latest watch received. A later ping
  replaces the report; revoking the token removes it; an invalid report is a 400.
- **AC1.23** *(Service, last bullet)* Intake, repeat, resolve, discard and push outcomes appear in
  `GET /api/device/logs?source=watches`, and no entry contains the token.
- **AC1.24** *(Contract)* `docs/jellyfin.md` holds §1 of this plan verbatim plus a setup guide, and
  `server/src/routes/watches.contract.test.ts` asserts every row of its status table and both
  endpoints' responses against the documented example body, with auth on.
- **AC1.25** *(profile done steps)* Against the built app (`npm run test:e2e`), a watch posted with
  a `jellyfin` token is a 201, its repeat a 200, and its poster is served.

**Planned tests**
- `server/src/services/watchService.test.ts`: AC1.4, 1.10, 1.11, 1.13, 1.14, 1.15, 1.17, 1.21
  (service entry points with an explicit `clock`).
- `server/src/routes/watches.test.ts` (auth off, supertest against `createApp` with a temp
  `photosDir` and a fake `PushSender`): AC1.1, 1.2, 1.3, 1.5, 1.6, 1.7, 1.9, 1.12, 1.16, 1.18,
  1.19, 1.20, 1.22, 1.23.
- `server/src/routes/watches.auth.test.ts` (auth on: `vi.resetModules` + dynamic `import`, as
  `app.test.ts`/`device.test.ts`): AC1.8.
- `server/src/routes/watches.contract.test.ts` (auth on): AC1.24.
- `server/src/middleware/errorHandler.test.ts` additions: AC1.7's non-watches route.
- `tests/e2e/watches-api.spec.ts` (Playwright `request` against the built app): AC1.25.
- Posters in tests are made with `sharp({ create })` (a real JPEG) and random bytes (undecodable).

**Done steps:** hub's check (`npm run build && npm run lint && npm run typecheck:parity && npm run
test:coverage && npm run test:parity`) from Git Bash, then `npm run test:e2e`, orchestrator.
Parity isn't affected (no synced field). No real run.

**Files expected:** `shared/src/{devices,serverLogs,watches,index}.ts`;
`server/src/db/schema.ts`; `server/drizzle/0020_*.sql` + `meta/`; `server/src/lib/{validation,
errors,webPush}.ts`; `server/src/middleware/{auth,deviceAuth,errorHandler}.ts`;
`server/src/services/watchService.ts` (+ helpers); `server/src/routes/{watches,notifications}.ts`;
`server/src/app.ts`; `server/src/db/migrate.test.ts` if a regression check is wanted; tests above;
`docs/jellyfin.md` (new), `docs/logs.md` (source), `docs/README.md` (index), `CLAUDE.md` (a
"Jellyfin watches" architecture section; the scopes paragraph gains `jellyfin`).

### Slice 2: Plugin (jellyfin-hub-logger)

**Scope:** the new repo and its scaffold (§2.2, §2.3); `PlaybackWatcher` for movies;
`WatchEventBuilder` with the poster and `eventKey`; `HubClient` + `Outbox` per the status table;
`OutboxWorker` with the 15-minute ping; `HistoryImport` for movies; the config page with Test
connection, Import history and the outbox status; unit tests; `e2e/run.sh` with a stub hub;
`e2e/contract.sh` against a hub container built from `../hub` (local-only); README, CLAUDE.md with
the build profile; the release workflow and manifest (planned and committed, **not run or pushed**:
nothing below depends on GitHub). Outside the repo: a row in `c:\Users\Aaron\git\CLAUDE.md` and the
memory folder `C:\Users\Aaron\.claude\projects\c--Users-Aaron-git-jellyfin-hub-logger\memory\`
(the orchestrator writes these; neither is in a git repo).

**Precondition:** slice 1 merged into hub's `feat/jellyfin` (the contract script builds `../hub`).

**Acceptance criteria**

- **AC2.1** *(Scaffold; F17)* The solution builds with warnings as errors and its tests run, all
  through `scripts/dotnet.sh`; `build.yaml` has `targetAbi: "12.3.0.0"`, `framework: "net10.0"`
  and the plugin GUID, and its version matches `Directory.Build.props`. Jellyfin 12.3 and 12.4
  load the plugin as Active (e2e). No File Transformation reference.
- **AC2.2** *(F6)* `EventKeys.Movie` gives `movie:<userId N>:<itemId N>:<yyyy-MM-ddTHH:mm:ssZ>`:
  UTC, truncated (never rounded) to whole seconds; a local-kind time is converted to UTC first.
  The live path and `HistoryImport` give the same key for the same watch.
- **AC2.3** *(Contract)* `WatchEventBuilder.ForMovie` gives `kind: "movie"`, the movie's name,
  `ProductionYear`, `runtimeMinutes` from `RunTimeTicks` (null without one), `externalIds` from
  the Tmdb/Imdb provider ids (null when missing, `tvdb` null), `jellyfin.itemId` (N format),
  `seriesId: null`, `userName`, `watchedAt` = the same instant as the key, `season` and
  `episodeCount` null, and the given `backfill`. Serialised, it matches the golden fixture
  `Fixtures/watch-event.movie.json` (the contract's example) field for field.
- **AC2.4** *(F15)* With a local primary image, the event carries `poster.contentType
  "image/jpeg"` and base64 of a JPEG at most 600 px on its long side, made through Jellyfin's image
  processor. No primary image, a remote one, or any failure gives no `poster`, and the event is
  still built and queued.
- **AC2.5** *(F1, Q2)* On `PlaybackStopped`, an event is queued only when `PlayedToCompletion` is
  true, the item is a movie, and the tracked user is in `Users`; another user, an incomplete stop,
  an episode (until slice 4), or an unconfigured plugin queue nothing. The handler returns without
  waiting on the hub (a hub that never answers doesn't block it).
- **AC2.6** *(F7)* The outbox handles each status: 201/200 removes the event; 400 parks it as a
  dead letter and the next event is sent; 401/403 pauses the queue, sets "token rejected" and sends
  nothing more until `Resume`; 413 resends the same event once without `poster` (a second 413
  dead-letters it); 5xx or a network error keeps it first in line, sets the last error, and backs
  off before retrying; events go in the order queued.
- **AC2.7** *(HubClient + Outbox)* Queued events and dead letters survive a restart (a new
  `Outbox` on the same file sees them). Queueing a key already queued or dead-lettered is a no-op.
  The status reports the queued count, dead letters and last error. A dead letter can be retried
  (back in the queue) or dropped.
- **AC2.8** *(Contract)* Every request carries `Authorization: Bearer <token>`, `User-Agent:
  jellyfin-hub-logger/<version>` and a JSON body, and goes to `<HubUrl>/api/watches…` with or
  without a trailing slash on `HubUrl`.
- **AC2.9** *(Q4)* Test connection pings the hub with the outbox status and reports the hub's
  version, or "token rejected" (401/403), or the failure; a successful one clears "token rejected".
  `OutboxWorker` pings every 15 minutes.
- **AC2.10** *(F13)* `POST /HubLogger/ImportHistory` (admins only) queues one `backfill: true`
  event per movie the tracked user has played, dated by its `LastPlayedDate`, with the live path's
  key; it returns how many were queued, and running it again queues nothing new while those are
  still queued. A non-admin is refused.
- **AC2.11** *(Config page)* The config page saves the hub URL, token and the tracked user (a
  dropdown of Jellyfin's users), runs Test connection and Import history and shows their results,
  and shows the outbox status with Retry and Drop on each dead letter.
- **AC2.12** *(Verification; F8)* `e2e/run.sh` on 12.3 and on 12.4, media at least 6 minutes long,
  with a stub hub: a film stopped at 95% sends exactly one event (with a JPEG poster ≤ 600 px);
  a film stopped at 50% sends nothing; a rewatch of the played film stopped at 3% sends nothing; a
  manual mark-played sends nothing; Test connection on the config page shows the stub's version.
- **AC2.13** *(Contract; F17)* `e2e/contract.sh` (local-only) builds the hub from `../hub`, and
  `HubContractTests` shows, against it: a sent event appears as a pending watch; sending it again
  is a 200 (outbox done) and there is still one watch; an event whose poster pushes the body over
  1 MB is a 413, is resent without the poster and is stored without one; a ping appears in the
  hub's health.

**Planned tests** (`tests/Jellyfin.Plugin.HubLogger.Tests/`): `EventKeysTests` (AC2.2),
`WatchEventBuilderTests` (AC2.3, 2.4, with a mocked `IImageProcessor` and the golden fixture),
`PlaybackWatcherTests` (AC2.5: raise `PlaybackStopped` on a `Mock<ISessionManager>`),
`HubClientTests` (AC2.8, 2.9: a fake `HttpMessageHandler`), `OutboxTests` (AC2.6, 2.7: a fake
`IHubClient`, `FakeTimeProvider`, a temp file), `HistoryImportTests` (AC2.2 equality, AC2.10),
`Contract/HubContractTests.cs` (AC2.13, skipped unless `HUB_URL` is set). e2e:
`e2e/tests/playback.spec.ts` (AC2.12 triggers, poster), `e2e/tests/settings.spec.ts` (AC2.1 Active,
AC2.11, AC2.12 Test connection), `e2e/tests/import.spec.ts` (AC2.10 through the API). Playback is
simulated with `POST /Sessions/Playing` then `/Sessions/Playing/Stopped` at a `PositionTicks`
fraction; mark-played with Jellyfin's played-items endpoint. The stub hub (`e2e/stub-hub/server.mjs`,
a `node` container) records requests and answers 201 / `{ version: "stub-1" }`, with
`GET /__requests` and `POST /__reset` for the tests.

**Done steps:** the plugin's check; `e2e/run.sh` and `JELLYFIN=12.4 e2e/run.sh`; `e2e/contract.sh`
(local, needs Docker downloads: the SDK, Jellyfin 12.3/12.4, Node, the hub's base image). All by the
orchestrator. No GitHub repo, push or release (the user approves those in slice 4).

**Files expected:** everything in §2.2's layout except slice 4's files; `README.md`, `CLAUDE.md`
(project notes + §2.3), `LICENSE`.

### Slice 3: Hub web client (hub)

**Scope:** `/watches` inbox with its backfill section; `/watches/:id` rate screen;
`sw/watchActions.ts` and the notification image; the Home "to rate" card; Settings → Devices'
Jellyfin scope and health; a Playwright spec; the layout net for the new screens. Movies only.

**Acceptance criteria**

- **AC3.1** *(Client)* `/watches` lists the pending watches to rate, newest first, each with its
  poster (or a placeholder), title, year and watched date, linking to its rate screen; rows with
  `alreadyLogged` say "Already logged"; with none it says there's nothing to rate; offline it says
  it needs a connection instead of showing a stale or empty list.
- **AC3.2** *(Q3, F13)* Backfill watches are in their own "From history" section with "Log all
  unrated" and "Discard all", each confirmed first; after "Log all unrated" the screen says how
  many were logged and how many already-logged ones were skipped (those stay listed to rate one by
  one).
- **AC3.3** *(Client)* The rate screen shows the poster, title, year and watched date, and where it
  will log ("Logs to: <entity>" or "New: <title>"). **Change…** picks another movie entity by
  search or "New" with an editable title. Five stars then **Log** logs with that rating, **Log
  without rating** with none, **Don't log** discards; each returns to the inbox, and a logged watch
  shows up on its entity's page with that rating and date.
- **AC3.4** *(F10)* A watch that is no longer pending (logged or discarded, e.g. from the
  notification) shows its outcome ("Logged to <entity>" linking to it, or "Not logged") and no
  action buttons; a 409 on submit shows that outcome rather than an error.
- **AC3.5** *(OP-2)* Resolving as new with a clashing title and no year shows the hub's message on
  the rate screen and keeps the picked rating and title.
- **AC3.6** *(Client; OP-3)* Home shows "N to rate" linking to `/watches` when there are pending
  watches, and nothing when there are none or the app is offline.
- **AC3.7** *(F11)* Settings → Devices offers the "Jellyfin" scope when adding a device; a
  `jellyfin` token's row shows the last watch received, the last report time, and the reported
  outbox (queued, dead letters, last error), or "No report yet".
- **AC3.8** *(Push)* A watch push shows a notification with its title, the poster as `image`, the
  two buttons "Log, no rating" and "Don't log", tag `watch:<id>`, and tapping it opens
  `/watches/<id>`.
- **AC3.9** *(F10)* "Log, no rating" logs the watch unrated on the hub and "Don't log" discards it,
  both without opening the app; when the hub can't take the tap (offline, signed out, 409, any
  non-2xx) the app opens at `/watches/<id>`.
- **AC3.10** *(Verification; profile)* Playwright (`tests/e2e/watches.spec.ts`): create a Jellyfin
  token in Settings, POST a watch with it, see it on Home and in the inbox, rate it 4 stars, and find
  the log on the entity page with the right date and rating; a second watch discarded with "Don't
  log" leaves no log. `mobile-layout.spec.ts` covers `/watches` and `/watches/:id` (the seed gains
  one pending watch).

**Planned tests:** `client/src/routes/Watches.test.tsx` (AC3.1, 3.2), `client/src/routes/WatchRate.test.tsx`
(AC3.3, 3.4, 3.5), `client/src/routes/Home.test.tsx` additions or `components/WatchesCard.test.tsx`
(AC3.6), `client/src/routes/Settings.devices.test.tsx` additions (AC3.7), `client/src/sw/sw.test.ts`
new describe "the watch notification" (AC3.8, 3.9, mirroring the to-do block), `tests/e2e/watches.spec.ts`
and `tests/e2e/mobile-layout.spec.ts` (AC3.10). Client tests stub `fetch` (`renderWithProviders`).

**Done steps:** hub's check; `npm run test:e2e` (orchestrator). Push on a real phone waits for
slice 4's real run.

**Files expected:** `client/src/api/watches.ts`; `client/src/routes/{Watches,WatchRate,Home,
Settings}.tsx`; `client/src/components/WatchesCard.tsx`; `client/src/App.tsx`;
`client/src/sw/{watchActions,sw}.ts`; `server/src/scripts/seedTestData.ts` (one pending watch);
tests above; `docs/jellyfin.md` (the user guide part); `CLAUDE.md` (client notes).

### Slice 4: TV seasons + real run (hub + jellyfin-hub-logger, integration)

**Scope.** Hub: `logs.season` / `CATEGORY_FIELDS.hasSeason` through the 823b73e checklist (server
create/update, validation, `syncService` DTO, `syncMutationsService`/`syncValidation`, the offline
replica `local/queries.ts` and `local/localMutations.ts`, parity, the TV add/edit form, "S3" in
history, `calendarService` / `upcomingEventsService` where they map logs, `tests/e2e/helpers/writes.ts`,
voice `create_log` + `rules.md` + phrase-table lines); `tv_season` intake with its
already-logged rule, the season push title and the year date; `watch_progress` with
`PUT /api/watches/progress` and the inbox "In progress" strip; the client's season display and TV
"Change…". Plugin: `SeasonCompletion`, `ProgressReporter`, seasons in `HistoryImport`, the finale
e2e and the contract cases. Then the real run.

**Acceptance criteria**

- **AC4.1** *(Data; F16)* `CATEGORY_FIELDS.tv.hasSeason` is true and false for every other
  category. A TV log stores a season (integer ≥ 1 or null) on create and update and returns it in
  `LogDTO.season`; the server nulls it for other categories; an update that omits it keeps it.
- **AC4.2** *(F16)* The season survives sync both ways: it's in the change feed (optional on the
  wire, a replica row without it reads as null), an offline create or edit keeps it (an edit that
  omits it keeps it), and the parity suite shows a TV log with a season read identically by the
  server and the replica.
- **AC4.3** *(F16)* The TV add and edit forms have a Season field, and the entity's history shows
  "S3" on a log with season 3 (nothing without one).
- **AC4.4** *(F16)* Voice: `create_log` for TV accepts a `season` ("I watched season 3 of
  Severance" logs TV with season 3), a season on another category isn't stored, and `rules.md` and
  the phrase table gain lines for it. (`npm run voice:check` costs money: ask the user first.)
- **AC4.5** *(Contract; spec receive)* A `tv_season` event (series title and ids, `seriesId`,
  `season`, `episodeCount`) is a 201; without `season` or `jellyfin.seriesId` it's a 400. Its
  suggestion uses TV external ids then the title; `alreadyLogged` is set only when the entity has a
  log **with that season**. Its push title is `Finished Severance S2. Rate it?` (OP-5).
- **AC4.6** *(F12)* Resolving a season logs a TV entry with that season, dated the local year of
  `watchedAt` as `YYYY-01-01`: `2026-12-31T23:30:00Z` → `2026-01-01`;
  `2026-12-31T23:30:00-01:00` → `2027-01-01`. Resolve-as-new for a season uses the series title
  (no year suffix rule: TV has no release year).
- **AC4.7** *(F7; OP-6)* `PUT /api/watches/progress` (jellyfin scope, same auth as intake) is a 204
  and the inbox `inProgress` shows the series, season, watched and total, newest first. A second
  report for the same series id and season replaces it even if the title differs; `watched = 0`,
  `watched >= total`, or a `tv_season` intake for that series and season removes it; an older
  `updatedAt` is ignored; an invalid body is a 400.
- **AC4.8** *(Client)* The inbox shows an "In progress" strip ("Severance S2 · 4 of 10"); TV
  watches show their season on the inbox and rate screen, and TV "Change…" searches TV entities.
- **AC4.9** *(Plugin; spec SeasonCompletion)* When an episode completes, the season counts as
  complete only if every non-virtual episode in it is played for the tracked user; a missing
  (virtual) episode doesn't count; season 0 (specials) never completes; a rewatch completes again
  because earlier episodes are still played.
- **AC4.10** *(F6; OP-4)* A completed season queues a `tv_season` event: series title, the
  series' provider ids, `jellyfin.seriesId`, `season` (the season's index), `episodeCount`
  (non-virtual episodes), key `tv_season:<user>:<seasonId>:<latest LastPlayedDate in the
  season>` and `watchedAt` the same instant; the live path and `HistoryImport` give the same key.
  A completed episode that doesn't complete its season queues no `tv_season` event.
- **AC4.11** *(spec ProgressReporter; OP-6)* After each completed episode of a non-special season
  the plugin sends that season's watched/total through the outbox, latest wins per series and
  season, with the same status handling as watches.
- **AC4.12** *(F13)* `HistoryImport` also queues one backfill `tv_season` event per fully played
  non-special season of the tracked user.
- **AC4.13** *(Verification)* `e2e/run.sh` (12.3 and 12.4) with a two-episode season of ≥ 6-minute
  episodes: episode 1 stopped at 95% sends progress 1 of 2 and no `tv_season`; the finale stopped
  at 95% sends one `tv_season`. `e2e/contract.sh` adds: a `tv_season` appears as a pending season
  watch, and a progress report shows in the hub's inbox.
- **AC4.14** *(Verification; profile)* Hub Playwright: a TV log added with a season shows "S2" on
  its entity (online and offline write), and a posted `tv_season` watch rated in the inbox logs a
  TV entry with that season and year.
- **AC4.15** *(F14, F17)* The real run below is done and the user confirms both prompts arrived
  and both logs are right.

**Real run** (after the automated checks are green in both repos; each step names who does it):

1. **Claude, read-only (standing permission):** over SSH, check the NAS Jellyfin container reaches
   the hub: `sudo -n docker exec <jellyfin container> curl -fsS http://192.168.1.3:8090/api/health`.
   Also read its Jellyfin version (`/System/Info/Public`).
2. **User:** test the integration branch locally (docker compose), then merge `feat/jellyfin` to
   `main` in hub (only the user merges to main; `npm run release` refuses off main) **(OP-10)**.
3. **Claude, after asking:** `npm run release -- minor` in hub, then update the NAS `hub` stack per
   `nas/CLAUDE.md` (asking first).
4. **Claude, after asking:** create the public GitHub repo `AShav3dWookie/jellyfin-hub-logger`,
   push `main` (after the user merges the plugin's `feat/jellyfin`), tag `v1.0`; the release
   workflow publishes the zip and `manifest.json`.
5. **Claude, after asking:** pin the NAS Jellyfin image in `nas/stacks/tunarr/docker-compose.yml`
   (stack 22) to the tested tag matching the NAS's current version (12.3 or 12.4; if the NAS is
   already newer than both, stop and run the e2e on that version first), and deploy it per
   `nas/CLAUDE.md`.
6. **User:** in Jellyfin, add the repository
   `https://github.com/AShav3dWookie/jellyfin-hub-logger/releases/latest/download/manifest.json`,
   install Hub Logger, restart. In the hub, Settings → Devices → add a "Jellyfin" device and copy
   the token. In the plugin's settings: hub URL `http://192.168.1.3:8090`, the token, your Jellyfin
   user; **Test connection** shows the hub's version.
7. **User:** make sure the installed PWA on the phone has notifications on (Settings →
   Notifications → Send test notification).
8. **User:** on the TV, watch a film (longer than 5 minutes) to the end. Within a minute the phone
   shows "Finished <film> (<year>). Rate it?" with its poster and two buttons. Tap it and rate it.
9. **User:** on the TV, finish a season whose episodes are each longer than 5 minutes (earlier
   episodes may already be played; the finale must really be played to the end). Tap **Log, no
   rating** on the prompt.
10. **Claude:** check `npm run hub:logs -- --since 2h --source watches`, and that Settings → Devices
    shows the plugin's last report with 0 queued. **User:** confirm the film's log (date, rating)
    and the season's log (S<n>, year) on their entity pages, and that the inbox is empty.
11. **User, optional:** Import history from the plugin's settings and review the "From history"
    section.

The slice waits on the user's result for steps 2 and 6–10.

**Planned tests.** Hub: `shared/src/categories.test.ts` (AC4.1), `server/src/services/logService.test.ts`
and `server/src/routes/logs.test.ts` (AC4.1), `server/src/services/syncService.test.ts`,
`server/src/services/syncMutationsService.test.ts`, `client/src/local/{queries,localMutations}.test.ts`,
`tests/parity/reads.test.ts` + `helpers/fixture.ts` (AC4.2), `client/src/routes/{LogAddForm,EntityDetail}.test.tsx`
(AC4.3), `server/src/voice/createLog.test.ts` (AC4.4), `watchService.test.ts` / `watches.test.ts` /
`watches.contract.test.ts` additions (AC4.5–4.7), `client/src/routes/{Watches,WatchRate}.test.tsx`
additions (AC4.8), `tests/e2e/tv-season.spec.ts` (AC4.14). Plugin: `SeasonCompletionTests`
(AC4.9), `WatchEventBuilderTests` / `EventKeysTests` / `PlaybackWatcherTests` additions (AC4.10),
`ProgressReporterTests` + `OutboxTests` additions (AC4.11), `HistoryImportTests` additions (AC4.12),
`e2e/tests/playback.spec.ts` + `HubContractTests` additions (AC4.13).

**Done steps:** hub's check incl. parity, `npm run test:e2e`; the plugin's check, `e2e/run.sh` on
12.3 and 12.4, `e2e/contract.sh` (orchestrator); then the real run (above), steps approved and
partly performed by the user.

**Files expected.** Hub: `shared/src/{categories,types,sync,watches}.ts`; `server/src/db/schema.ts`
+ migration `0021_*`; `server/src/lib/{validation,syncValidation}.ts`;
`server/src/services/{logService,syncService,syncMutationsService,calendarService,upcomingEventsService,watchService}.ts`;
`server/src/routes/watches.ts`; `server/src/voice/{createLog.ts,rules.md}`;
`server/src/scripts/voiceCheck.ts` (phrase lines); `client/src/local/{queries,localMutations}.ts`;
`client/src/routes/{LogAddForm,EntityDetail,Watches,WatchRate}.tsx`; `tests/parity/*`;
`tests/e2e/helpers/writes.ts`, `tests/e2e/tv-season.spec.ts`; docs (`jellyfin.md`, `voice.md`),
`CLAUDE.md` ("Category configuration": `hasSeason`). Plugin: `Watching/{SeasonCompletion,
ProgressReporter,EventKeys,WatchEventBuilder,PlaybackWatcher}.cs`, `Hub/*` (progress),
`Outbox/*` (progress entries), `Import/HistoryImport.cs`, tests, `e2e/*` (season fixtures).

---

## 4. Open points

Each with the recommended answer. **OP-1, OP-2, OP-4 must be settled before slice 1's tests**
(they shape AC1.10, AC1.14 and `docs/jellyfin.md`).

- **OP-1 Matching when the hub entity has no year.** Hand-typed movie entities often have
  `releaseYear` null, so "title + year" would never match them and every first Jellyfin watch of a
  film logged by hand would be "new" (then renamed "Dune (2021)" by the clash rule).
  **Recommend:** movies match `"<title> (<year>)"` first, then `"<title>"` whose `releaseYear`
  equals `year` **or is null**; a `"<title>"` with a different year isn't suggested. The user
  confirms on screen anyway.
- **OP-2 Resolve as new with a clashing title and no year.** "<title> (<year>)" can't be built.
  **Recommend:** 400 with "A film called X already exists: pick it or change the title"; the rate
  screen shows it (AC3.5). Not 409, which the SW and rate screen read as "already resolved".
- **OP-3 What the Home card counts.** A history import can queue hundreds. **Recommend:** "N to
  rate" counts pending non-backfill watches; when only backfill is pending the card reads "M from
  history to review"; hidden when both are 0.
- **OP-4 The season key's "finale" date.** If episodes were watched out of order, "the finale's
  LastPlayedDate" (by index) differs from the date of the episode that completed the season, and
  live and import keys would disagree. **Recommend:** the latest `LastPlayedDate` among the
  season's non-virtual episodes (on the live path, the episode just finished). Written into
  `docs/jellyfin.md` in slice 1.
- **OP-5 Season prompt title.** The spec only gives the movie form. **Recommend:**
  `Finished Severance S2. Rate it?` (no year: a series' year is its first air date).
- **OP-6 Progress delivery and ordering.** **Recommend:** progress goes through the outbox with
  the same status handling, coalesced to the latest per series + season; the hub ignores a report
  older than the stored `updatedAt`, and `watched >= total` deletes like `watched = 0`.
- **OP-7 Outbox backoff and un-pausing.** **Recommend:** 30 s doubling to a 15 min cap, reset on
  success; "token rejected" clears on a configuration save or a successful Test connection.
- **OP-8 Shape of the plugin-side contract test.** The spec says `contract.sh` "points the plugin
  at a hub container". **Recommend:** like `companion:contract`, run the plugin's real `HubClient`
  + `Outbox` (`HubContractTests`, xunit) in the SDK container on a private Docker network with the
  hub container, not a full Jellyfin + hub stack. It's faster, and the oversize-poster case needs a
  >1 MB poster that the real resize never produces. Jellyfin's own events are already covered by
  `e2e/run.sh`.
- **OP-9 Plugin repo git.** **Recommend:** `git init` with `main` holding one initial commit
  (`.gitignore`, `.gitattributes`, LICENSE), then `feat/jellyfin` and `feat/jellyfin-2` /
  `feat/jellyfin-4` sub-branches as in hub; no remote until the user approves (real run step 4).
- **OP-10 Releasing for the real run.** `npm run release` refuses off `main`, and only the user
  merges `feat/jellyfin` to main. **Recommend:** the user tests the branch locally and merges
  before the real run (step 2). The alternative, a hand-built image pushed to the NAS, has no
  script and would put an unreleased build on production.
- **OP-11 Slice 1 is large.** 25 ACs: scope, three tables, intake, matching, resolve with
  clash/remap, bulk, push, posters, health, docs and the contract test, likely 1,500–2,500 lines
  with tests. It's cohesive and the breakdown is fixed, so keep it, but give its review stage the
  most time, and the test-writer will commit its tests grouped by file to keep the diff readable.
- **OP-12 Where posters live.** **Recommend:** `<photosDir>/watches/watch-<uuid>.webp`. The
  documented route is `GET /api/watches/:id/poster`; the file is also reachable through
  `/api/photos/watches/…` behind the same `requireAuth`, but never SW-cached (not `_thumb.webp`).
  Keeping it out of `photosDir` would mean a new configured directory for no gain.
- **OP-13 Slice 1's Playwright.** Slice 1 has no visible change, but the user's checklist asks for
  a functional e2e per layer. **Recommend:** the small API-level `tests/e2e/watches-api.spec.ts`
  (AC1.25), which also proves `index.ts` wiring and sharp in the built app.
- **OP-14 Ping from a session.** Without a token, `POST /api/watches/ping` (auth off, or a signed-in
  browser) returns `{ version }` and stores nothing. **Recommend:** accept as written.
- **OP-15 Plugin identity.** **Recommend:** repo `jellyfin-hub-logger`, display name "Hub Logger",
  namespace `Jellyfin.Plugin.HubLogger`, GUID `fe8c606d-8039-4da9-90b5-d82260f9a94a`, first
  version `1.0.0.0`, GPLv3 like the cast overlay.

## Open points settled (2026-12-16, provisional)

The orchestrator settled these while the user was away, taking every recommended answer above. The
user can overturn any of them.

- **OP-1 to OP-9 and OP-11 to OP-15:** as recommended.
- **OP-12:** checked against `client/src/sw/sw.ts`. The SW's CacheFirst rule only matches paths
  ending `_thumb.webp`, so `watch-<uuid>.webp` is never cached.
- **OP-10:** the slice 4 real run waits until the user has tested `feat/jellyfin` and merged it to
  `main`, because `npm run release` refuses to run off `main`. Slice 4's code is built and tested
  first; its real run is the last step, gated on the user.

## Follow-ups carried forward

- **Slice 4** (from the slice 1 review, round 2): when `tv_season` intake is turned on, the schema
  must require `season` (an integer ≥ 1) and `jellyfin.seriesId` for that kind. The slice 1
  schema enforces `season ≥ 1` for no kind, because a movie's season is accepted and ignored.
- **Cosmetic** (from the slice 3 review, round 2; not a finding): opening an already-handled watch
  from cache while offline shows "What you've picked is kept." above its outcome, where there's
  nothing to pick. Worth hiding that note when the watch isn't pending, if slice 4 touches
  `WatchRate.tsx`.
