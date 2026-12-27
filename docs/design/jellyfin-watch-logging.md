# Jellyfin → Hub watch logging (design spec)

## Context

The hub logs movies and TV by hand. A new Jellyfin plugin will report finished movies and TV
seasons to the hub. The hub holds each one as a **pending watch** and pushes a prompt to the
phone with three choices: rate it 1–5, log it without a rating, or don't log it. Only then is the
log written, with the title, year, date (and season), rating, and matched entity.

Decisions from planning, with the reason for each. The spec review
(`docs/specs/jellyfin-watch-logging/review.md`) revised several on 2026-12-16; those are marked
*(review)*.

| Question | Decision | Why |
|---|---|---|
| How the prompt reaches the phone | **PWA Web Push** (existing VAPID setup), not the companion app | The companion app has no channel from the hub (no FCM, no polling). The hub already sends action-button pushes (to-do Done/Skip). Chrome shows at most 2 action buttons, which is what this needs. |
| Plugin → hub auth | API key: a new **`jellyfin` device-token scope** | Reuses `device_tokens` (hashed, revocable). The plugin calls the hub over the LAN (`http://192.168.1.3:8090`), so no nginx or Authelia change. |
| TV seasons | New **`logs.season`** field (TV only) | A TV log is per show with a year-only date. Without the field, seasons can't be told apart. |
| Unanswered prompts | Wait in a **"To rate" inbox**, forever | Nothing is logged without the user's say-so. |
| Whose watches | **One tracked Jellyfin user, no people tagging** *(review Q2)* | Only one person's history goes into the hub, so two users finishing the same film can't double-prompt. Tag people later by editing the log. |
| Entity matching | **External IDs, then title + year; confirm on screen** | Today the hub matches on title only, so Dune (1984) and Dune (2021) merge, and Jellyfin's spellings differ from hand-typed ones. |
| Same-title films | **One entity per title; a clashing new film is titled "Dune (2021)"** *(review Q1)* | Fits the existing `(category, normalizedTitle)` model with no change to sync, the offline replica or parity. Duplicate titles can be its own feature later. |
| Trigger | **Real completed playback only**: `ISessionManager.PlaybackStopped` with `PlayedToCompletion` *(review F1)* | `UserDataSaveReason.PlaybackFinished` fires on *every* stop. A manual "Mark played" never raises `PlaybackStopped`, so library tidying can't flood the phone. A rewatch played to the end fires again and becomes a new log. |
| Extras | Poster, mid-season progress, one-off history import, plugin health (the plugin reports its outbox) *(review Q4)* | All in scope, each in the slice of the component that owns it. |
| Slicing | Four slices: hub server, plugin, hub web client, TV seasons + real run | Movies first through the whole pipeline; TV and the real run last. |

## The contract (owned by the hub, documented in `hub/docs/jellyfin.md`)

All plugin calls use `Authorization: Bearer hub_…` with a `jellyfin`-scope token, and send
`User-Agent: jellyfin-hub-logger/<version>`.

### `POST /api/watches`: one finished movie or season

```json
{
  "eventKey": "movie:<jfUserId>:<itemId>:2026-12-15T22:41:07Z",
  "kind": "movie",
  "watchedAt": "2026-12-15T22:41:07Z",
  "backfill": false,
  "title": "Dune: Part Two",
  "year": 2024,
  "season": null,
  "episodeCount": null,
  "runtimeMinutes": 166,
  "externalIds": { "tmdb": "693134", "imdb": "tt15239678", "tvdb": null },
  "jellyfin": { "itemId": "…", "seriesId": null, "userName": "aaron" },
  "poster": { "contentType": "image/jpeg", "base64": "…" }
}
```

- `kind` is `"movie"` or `"tv_season"`. A `tv_season` event carries the series title, the
  series' ids, `jellyfin.seriesId`, `season` and `episodeCount`. `externalIds` are the series'
  ids for a season, and the film's for a movie.
- **`eventKey`** *(review F6)* is built by one plugin function, used by both the live path and
  History import, so the same watch always gets the same key:
  - `movie:<jfUserId>:<itemId>:<LastPlayedDate>`
  - `tv_season:<jfUserId>:<seasonId>:<the finale episode's LastPlayedDate>`

  `LastPlayedDate` is UTC ISO 8601, truncated to whole seconds, with a `Z`.
- **`watchedAt`** must be ISO 8601 with a `Z` or an offset; zod's datetime check with offsets
  allowed *(review F12)*.
- **`poster`** is optional: a JPEG about 600 px on its long side, roughly 100 kB *(review F15)*.
  The whole request body is capped at **1 MB** *(review F3)*.
- The hub **ignores unknown fields** (no `.strict()`). Changes are additive only; a breaking
  change gets a new path *(review F7)*.

**Responses** *(review F7)*:

| Status | Meaning | The plugin's outbox |
|---|---|---|
| 201 `{ id, status }` | New watch stored | Done |
| 200 `{ id, status }` | That `eventKey` is already known, in any state: pending, logged or discarded | Done |
| 400 `{ error, details }` | Body invalid | Park the event as dead-letter and show it on the config page; carry on with the queue |
| 401 / 403 | Token revoked or wrong scope | Pause the whole queue and show "token rejected" |
| 413 | Body over 1 MB | Resend once without `poster` |
| 5xx, network error | Hub down or failing | Back off and retry; this event keeps its place |

### The other plugin calls

- `PUT /api/watches/progress` *(slice 4)*:
  `{ jellyfin: { seriesId }, seriesTitle, season, watched, total, externalIds, updatedAt }`.
  Upserted on `jellyfin.seriesId` + `season`, never on the title *(review F7)*. `watched = 0`, or
  the season completing, deletes the row.
- `POST /api/watches/ping`: `{ outboxQueued, deadLetters, lastError }` *(review Q4, F11)*. It
  returns `{ version }`. The plugin calls it from Test connection and every 15 minutes, and the
  hub stores the latest report per token for the health view.

## Hub (`hub/`, the existing repo)

**Data** (`server/src/db/schema.ts`, migrations via `npm run db:generate`):
- `pending_watches`, server-only and not synced (like `todo_picks`):
  - columns: id, `event_key` (unique), kind, title, year, season, external_ids (JSON), jellyfin
    item id, series id, poster_filename, watched_at, backfill, `already_logged` (bool, see
    receive), status (`pending` / `logged` / `discarded`), entity_id (`ON DELETE SET NULL`),
    log_id (`ON DELETE SET NULL`), created_at, resolved_at.
  - **Rows are never pruned**, so an `eventKey` stays known forever and a re-import or a late
    retry can't recreate an old watch *(review F5)*. Only the **poster** of a resolved watch is
    deleted, 30 days after `resolved_at`. That prune runs inside `receive`, so no new timer is
    needed.
- `watch_progress`, server-only *(slice 4)*: keyed on series id + season.
- `plugin_reports`, server-only: the latest ping per token (token_id cascade, outbox_queued,
  dead_letters, last_error, reported_at).
- `entity_external_ids`, server-only: (entity_id cascade, category, provider, external_id),
  **unique on (category, provider, external_id)**, because TMDB numbers movies and TV separately
  *(review F4)*. If the user resolves a watch to entity B while that id is mapped to entity A, the
  user wins: the mapping moves to B, and the move is written to `server_logs`. Only the server
  matches, so sync and parity don't change.
- `logs.season` *(slice 4)*, synced, plus `CATEGORY_FIELDS.hasSeason` (TV only). It copies the
  **`hasTime` pattern** exactly, and the `hasTime` commit (823b73e) is the checklist of places
  to touch *(review F16)*:
  - The server nulls it for other categories, and an update that omits it keeps it.
  - The sync DTO field is optional (`syncService`).
  - The offline replica (`local/queries.ts`, `localMutations.ts`), the parity suite, the TV
    add/edit form, and "S3" in history; `calendarService` / `upcomingEventsService` where they
    read logs; the e2e write helpers.
  - Voice: a `season` field in `create_log`'s zod input (`voice/createLog.ts`), a `rules.md`
    line, and phrase-table lines.

**Shared**: add `jellyfin` to `DEVICE_TOKEN_SCOPES` (`shared/src/devices.ts`) and `watches` to
`SERVER_LOG_SOURCES` (`shared/src/serverLogs.ts`). Add a new `shared/src/watches.ts` for the
DTOs, with its zod schemas in `server/src/lib/validation.ts`.

**Service**: `server/src/services/watchService.ts`
- **receive**:
  1. **Insert-or-ignore** on `event_key` first. If the key already exists, return 200 with that
     row and do nothing else. Only a new row goes on to the next steps, so two concurrent posts
     of one key can't both pass *(review F7)*.
  2. Convert the poster with sharp to a webp named `watch-<uuid>.webp` (never `_thumb.webp`,
     which the SW caches forever). It's served only through `GET /api/watches/:id/poster`,
     behind `requireAuth` *(review F15)*. A poster sharp can't decode is dropped, and the watch is
     still stored.
  3. Pick a suggested entity: an external id match (same category), otherwise title + year for
     movies or title for TV, otherwise none, which means "new".
  4. Set `already_logged` when the suggested entity already has a log: for a movie any log, for
     a season a log with that season. It's shown, not blocking *(review F13)*.
  5. Then, unless it's a backfill, send the push (below).
- **resolve** (log, optionally with a rating), against the suggested entity, another entity,
  "new", or an edited title. It goes through `createLog` with an `entityId` or
  `findOrCreateEntity`, never a hand-built `LogDTO`, and saves the external ids onto the chosen
  entity.
  - **A new film whose title clashes** with an existing entity of the same category is created as
    `"<title> (<year>)"`, so it never silently attaches to the old one. If that title also
    exists, it is the same film, so it's used *(review Q1, F2)*. An edited title follows the same
    rule.
  - Movie date: `localTime(new Date(watchedAt), config.notifyTimezone).dateISO`.
  - TV date: the local year of `watchedAt`, stored as `YYYY-01-01` like every year-granularity
    log *(review F12)*.
- **discard**.
- **The state machine** *(review F10)*: `pending` moves to `logged` or `discarded`, and nothing
  else. Resolving or discarding a watch that isn't pending is a **409**.
- **Bulk log-unrated and bulk discard** for backfill. Bulk log **skips rows with
  `already_logged`** unless they're chosen explicitly *(review Q3, F13)*.
- Every intake, resolve, discard, remap and push result goes to `server_logs` under the
  `watches` source. No token, ever.

**Push** *(review F10)*: an event-driven send reusing `sendToDevices` and the `PushSender`
passed into `createApp`.
- Store the watch, **respond to the plugin, then send** without awaiting it. Never re-send on a
  200 and don't retry; the inbox is the backstop. "No device accepted" is a `watches` log line.
- The title is "Finished Dune: Part Two (2024). Rate it?". The `tag` is `watch:<id>`, so one
  film's notification never replaces another's, and the TTL is 24 h.
- `image` is the poster URL, and two actions: **Log, no rating** and **Don't log**. The image is
  fetched with the hub's cookies; if that fails (e.g. Authelia away from home), Chrome shows the
  notification without it.
- Tapping the notification opens `/watches/:id`.
- Add `client/src/sw/watchActions.ts`, mirroring `todoActions.ts`, and wire it into `sw/sw.ts`.
  Any non-2xx, including a 409, opens `/watches/:id`.

**Routes**: `server/src/routes/watches.ts`, with **guards per route**, not one on the router
*(review F9)*.
- The intake routes (POST, progress, ping) take `requireDeviceOrSession(db, "jellyfin")`.
- The inbox, poster, resolve and discard routes take `requireAuth`, plus a check that refuses
  any bearer token. Otherwise, with auth off, the plugin's token could resolve watches.
- The 403 text in `deviceAuth.ts` comes from the scope, rather than only knowing `logs` and
  `device`.
- **Body size** *(review F3)*: mount `express.json({ limit: "1mb" })` for `/api/watches` in
  `app.ts` **before** the global `express.json()`. Teach `errorHandler` to pass through
  body-parser's own status (413, and 400 for malformed JSON) instead of a 500.
- Use the `idParam` helper and thin handlers. An async handler chains `.catch(next)`.

**Client** (online-only, because the tables are server-only):
- A `/watches` inbox, with an "In progress" strip *(slice 4)* and a backfill section with bulk
  actions. Rows with `already_logged` are marked.
- A `/watches/:id` rate screen:
  - the poster, title, year and season
  - the matched entity, with "Change…" to pick another, or "new"
  - 5 stars, then **Log** / **Log without rating** / **Don't log**
- A Home card: "N to rate".
- Settings → Devices: offer the "Jellyfin" scope. For a jellyfin token, show the last watch
  received (`max(pending_watches.created_at)`), the last ping, and the plugin's reported outbox
  (queued, dead letters, last error) *(review F11)*.
- The screens use the `ui.tsx` classes and are mobile-first.

**Git and tracking**:
- Work on the **integration branch `feat/jellyfin`**, with one sub-branch per slice. Only the user
  merges to main.
- Track the work in the GitHub epic (#33) and its sub-issues (#29–#32).

## Plugin: new repo `jellyfin-hub-logger`

The name is a proposal. It lives at `c:\Users\Aaron\git\jellyfin-hub-logger`, with a public
GitHub repo `AShav3dWookie/jellyfin-hub-logger` so the NAS can install from its release manifest.

**Scaffold**: copy `jellyfin-cast-overlay`'s structure:
- `.slnx`, `Directory.Build.props`, and `scripts/dotnet.sh` (the .NET SDK in Docker)
- `tests/` (xunit + Moq), `e2e/run.sh` (Jellyfin 12.3 and 12.4, pinned tags), and the release
  workflow and manifest
- No File Transformation dependency, because there's no client script.
- Target Jellyfin 12.3+ (.NET 10); the manifest's `targetAbi` is `12.3.0.0` *(review F17)*.
- Add a CLAUDE.md (with its build profile) and a README, a memory folder
  `c--Users-Aaron-git-jellyfin-hub-logger`, and a row in the root `c:\Users\Aaron\git\CLAUDE.md`
  table.

**Components**:
- `PlaybackWatcher` *(review F1)*: an `IHostedService` on **`ISessionManager.PlaybackStopped`**.
  It acts only when `PlayedToCompletion` is true and the tracked user is in `args.Users`. The
  handler only builds the event and enqueues it, then returns; it never waits on the hub, because
  it runs on Jellyfin's event path.
- `SeasonCompletion` *(slice 4)*: when an episode completes, the season counts as complete if
  every non-virtual episode in it is played for that user. Specials (season 0) are skipped.
  Rewatches work, because earlier episodes are still played. The phone's "Don't log" handles false
  positives, such as rewatching only the finale.
- `ProgressReporter` *(slice 4)*: after each completed episode, send watched/total for its season.
- `WatchEventBuilder`: provider ids, `ProductionYear`, runtime, the `eventKey` (the one function
  shared with History import), and the primary image resized through Jellyfin's own
  `IImageProcessor` to a ~600 px JPEG. If it can't (e.g. the image is remote), there's no poster.
  No image library is bundled.
- `HubClient` + `Outbox`: events are kept in a JSON file in the plugin data dir and handled per
  the contract's status table. The hub can be down for an update without losing a watch, and a
  bad event can't block the queue.
- `HistoryImport`: an admin endpoint that sends every played movie (and, in slice 4, every fully
  played season) as `backfill: true` events. There's **one event per item**, dated by its
  `LastPlayedDate`; a film watched three times imports once *(review F13)*.
- Config page:
  - Hub URL, token, and the tracked user (one dropdown)
  - **Test connection** (calls ping) and **Import history**
  - outbox status: queued count, dead letters (with a retry/drop action), last error

## Slices (agreed 2026-12-15, built through `/build-feature` in this order)

One spec review covers the whole plan. Each slice then goes through tests → implement → review on
its own. Slices 1–3 are **movies only** and done on automated tests alone. Slice 4 adds TV and
holds the only real run on the NAS *(review F14)*.

1. **Hub server** (hub). It owns the contract, so it comes first.
   - the `jellyfin` token scope, the `watches` log source, and `docs/jellyfin.md` (the contract)
   - `pending_watches`, `entity_external_ids`, `plugin_reports`; intake (POST, ping) with the
     body limit and error pass-through; matching and the title-clash rule
   - resolve, discard, the state machine, the backfill bulk actions
   - the event-driven push with its actions
   - poster storage and its route, and the health data
   - a hub-side contract test
2. **Plugin** (new repo `jellyfin-hub-logger`).
   - scaffold, `PlaybackWatcher` for movies, `WatchEventBuilder` with the poster and `eventKey`
   - `HubClient` + `Outbox` per the status table, `HistoryImport` for movies, the periodic ping
   - the config page with Test connection
   - unit tests, `e2e/run.sh` with a stub hub, and `e2e/contract.sh` against a hub container
     built from `../hub` (**local-only**, like `companion:contract`; the release workflow can't run
     it) *(review F17)*
3. **Hub web client** (hub).
   - the `/watches` inbox with its backfill section, the `/watches/:id` rate screen
   - `sw/watchActions.ts` and the notification image
   - the Home "to rate" card, and the Settings → Devices scope and health
   - a Playwright spec
4. **TV seasons + real run** (hub + plugin; an integration slice).
   - hub: `logs.season` / `hasSeason` all the way through (the 823b73e checklist), `tv_season`
     intake with the already-logged flag, `watch_progress` with the inbox strip
   - plugin: `SeasonCompletion`, `ProgressReporter`, seasons in `HistoryImport`
   - then the real run:
     1. check, read-only, that the Jellyfin container can reach `192.168.1.3:8090`
     2. release the hub to the NAS (asking first)
     3. pin the NAS Jellyfin image to a tested version and install the plugin (asking first, per
        `nas/CLAUDE.md`)
     4. the user watches a film and a season, **each episode longer than 5 minutes**, on the TV
        and rates both from the phone

## Verification

**Hub (slices 1, 3, 4)**: unit and route tests in each slice.
- `watchService`: matching order; the title-clash rule ("resolve as new with a clashing title
  never attaches to the existing entity"); idempotency, including a key whose watch was resolved
  31 days ago (200, nothing created); concurrent posts of one key; the external-id remap; local
  dates at midnight in BST and GMT and at New Year; resolve, discard, 409 on a second resolve;
  bulk log skipping `already_logged`.
- Body limits: an oversize body is a 413 and malformed JSON a 400, never a 500.
- Token scopes, **with auth on**: a jellyfin token is refused off intake (401/403), including on
  the inbox and resolve routes; a device or logs token is refused on intake.
- Push: the 201 doesn't wait on the push; the tag and TTL; no re-send on a 200.
- The SW actions, tested the way `todoActions` is (`client/src/sw/sw.test.ts`).
- Parity for `season` (slice 4).

The Playwright spec (slice 3): POST a watch with a jellyfin token, see it in the inbox, rate it,
and check that the log appears on the entity with the right date and rating. Each slice runs
hub's full check (see its build profile).

**Plugin (slices 2, 4)**: `scripts/dotnet.sh test` covers the completion filter, the `eventKey`
function (live and import give the same key), season completion (complete, incomplete, specials,
rewatch) and the outbox's handling of each status.

`e2e/run.sh` runs Jellyfin 12.3 and 12.4 with a generated library and a stub hub that records
requests. Its media are **at least 6 minutes long**, or `MinResumeDurationSeconds` is 0 in the
e2e `system.xml`; otherwise any stop of a short clip counts as complete *(review F8)*. It
simulates playback with `/Sessions/Playing` then `/Sessions/Playing/Stopped`, and asserts:
- a film stopped at 95% sends an event
- a film stopped at 50% sends nothing
- a rewatch of a played film stopped at 3% sends nothing
- a manual mark-played sends nothing
- the season finale sends `tv_season` (slice 4)

These runs also confirm, on 12.3 and 12.4, the `PlaybackStopped` behaviour the review read from
Jellyfin's master branch.

**Contract** (slice 2, local-only): `e2e/contract.sh` points the plugin at a hub container built
from `../hub` and asserts that a pending watch appears, that a repeat is a 200, and that an
oversize poster is resent without it after a 413.

**Real integration** (slice 4 only): the steps listed under slice 4.
