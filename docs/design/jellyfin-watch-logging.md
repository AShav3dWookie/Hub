# Jellyfin → Hub watch logging (design spec)

## Context

The hub logs movies and TV by hand. A new Jellyfin plugin will report finished movies and TV
seasons to the hub. The hub holds each one as a **pending watch** and pushes a prompt to the
phone with three choices: rate it 1–5, log it without a rating, or don't log it. Only then is the
log written, with the title, year, date (and season), rating, and matched entity.

Decisions from planning, with the reason for each:

| Question | Decision | Why |
|---|---|---|
| How the prompt reaches the phone | **PWA Web Push** (existing VAPID setup), not the companion app | The companion app has no channel from the hub (no FCM, no polling). The hub already sends action-button pushes (to-do Done/Skip). |
| Plugin → hub auth | API key: a new **`jellyfin` device-token scope** | Reuses `device_tokens` (hashed, revocable, `lastUsedAt`). The plugin calls the hub over the LAN (`http://192.168.1.3:8090`), so no nginx or Authelia change. |
| TV seasons | New **`logs.season`** field (TV only) | A TV log is per show with a year-only date. Without the field, seasons can't be told apart. |
| Unanswered prompts | Wait in a **"To rate" inbox**, forever | Nothing is logged without the user's say-so. |
| Co-watchers | **Tracked user(s) only, no people tagging** | Keep it minimal. Tag people later by editing the log. |
| Entity matching | **External IDs + confirm on screen** | Today the hub matches on title only, so Dune (1984) and Dune (2021) merge, and Jellyfin's spellings differ from hand-typed ones. |
| Trigger | **Real playback only** (`UserDataSaveReason.PlaybackFinished`) | A manual "Mark played" (library tidying) must not flood the phone. Rewatches fire again and become a new log. |
| Extras | Poster, mid-season progress, one-off history import, plugin health | All in scope, each as its own layer. |
| Slicing | **Movies first, then TV**, then the extras | Prove the pipeline end to end on the simpler case. |

## The contract (owned by the hub, documented in `hub/docs/jellyfin.md`)

All plugin calls use `Authorization: Bearer hub_…` with a `jellyfin`-scope token.

`POST /api/watches`: one finished movie or season.
```json
{
  "eventKey": "movie:<jfUserId>:<itemId>:<playedAtUtc>",
  "kind": "movie",
  "watchedAt": "2026-12-15T22:41:07Z",
  "backfill": false,
  "title": "Dune: Part Two",
  "year": 2024,
  "season": null,
  "episodeCount": null,
  "runtimeMinutes": 166,
  "externalIds": { "tmdb": "693134", "imdb": "tt15239678", "tvdb": null },
  "jellyfin": { "itemId": "…", "userName": "aaron" },
  "poster": { "contentType": "image/jpeg", "base64": "…" }
}
```
- `kind` is `"movie"` or `"tv_season"`. A `tv_season` event carries the series title, the series
  ids, `season` and `episodeCount`.
- 201 for a new watch, 200 for a repeated `eventKey`, so retries are safe.
- `poster` is optional and capped (~2 MB, raised JSON limit on this route only).

The other plugin calls:
- `PUT /api/watches/progress`: `{ seriesTitle, season, watched, total, externalIds, updatedAt }`,
  upserted per series and season.
- `GET /api/watches/ping`: the hub's version, for the plugin's "Test connection" button.

## Hub (`hub/`, the existing repo)

**Data** (`server/src/db/schema.ts`, migrations via `npm run db:generate`):
- `pending_watches`, server-only and not synced (like `todo_picks`):
  - columns: id, `event_key` (unique), kind, title, year, season, external_ids (JSON),
    poster_filename, watched_at, backfill, status (`pending` / `logged` / `discarded`), entity_id,
    log_id (`ON DELETE SET NULL`), created_at, resolved_at.
  - Resolved rows and their posters are pruned after 30 days.
- `watch_progress`, server-only: one row per series and season, deleted when the season completes.
- `entity_external_ids`, server-only: (entity_id cascade, provider, external_id), unique on
  (provider, external_id). Only the server matches, so sync and parity don't change.
- `logs.season`, synced, plus `CATEGORY_FIELDS.hasSeason` (TV only). It copies the **`hasTime`
  pattern** exactly:
  - The server nulls it for other categories, and an update that omits it keeps it.
  - The sync DTO field is optional.
  - It covers the offline replica, the parity suite, the TV add/edit form, and "S3" in history.
  - Add a `voice/rules.md` line so `create_log` takes "season 3".

**Shared**: add `jellyfin` to `DEVICE_TOKEN_SCOPES` (`shared/src/devices.ts`). Add a new
`shared/src/watches.ts` for the DTOs, with its zod schemas in `server/src/lib/validation.ts`.

**Service**: `server/src/services/watchService.ts`
- **receive**: store the watch idempotently on `eventKey`, then pick a suggested entity:
  1. an external id match
  2. otherwise title + year for movies, or title for TV
  3. otherwise none, which means "new".

  A TV season already logged on that entity is flagged ("you logged S3 in 2025") but not blocked.
  Then send the push, unless it's a backfill.
- **resolve**: log, optionally with a rating, against the suggested entity, another entity, or an
  edited title. It goes through `findOrCreateEntity` + `logService` (never a hand-built
  `LogDTO`) and saves the external ids onto the chosen entity.
  - Movie date: the local day of `watchedAt`, from `lib/localClock.ts`.
  - TV date: the year.
- **discard**, plus bulk log-unrated and bulk discard for backfill.
- Each event goes to `server_logs` under a new `watches` source.

**Push**: an event-driven send reusing the `PushSender` and subscriptions from
`notificationScheduler` (not a slot).
- The title: "Finished Dune: Part Two (2024). Rate it?"
- `image` is the poster, and two actions: **Log, no rating** and **Don't log**.
- Tapping the notification opens `/watches/:id`.
- Add `client/src/sw/watchActions.ts`, mirroring `todoActions.ts`, and wire it into `sw/sw.ts`.

**Routes**: `server/src/routes/watches.ts`.
- The intake calls (POST, progress, ping) use `requireDeviceOrSession` with the `jellyfin`
  scope. A `device` or `logs` token gets a 403, and a `jellyfin` token is refused everywhere else.
- The inbox and resolve calls are session-only.
- Use the `idParam` helper and thin handlers.

**Client** (online-only, because the tables are server-only):
- A `/watches` inbox, with an "In progress" strip and a backfill section with bulk actions.
- A `/watches/:id` rate screen:
  - the poster, title, year and season
  - the matched entity, with "Change…" to pick another
  - 5 stars, then **Log** / **Log without rating** / **Don't log**
- A Home card: "N to rate".
- Settings → Devices: offer the "Jellyfin" scope, and show the last report time and outbox health
  (from `lastUsedAt`).
- The screens use the `ui.tsx` classes and are mobile-first.

**Git and tracking**:
- Work on the **integration branch `feat/jellyfin`** in the main checkout (it's free again),
  with one sub-branch per layer. Only the user merges to main.
- Track the work in the GitHub epic and its sub-issues (see the tracker).

## Plugin: new repo `jellyfin-hub-logger`

The name is a proposal. It lives at `c:\Users\Aaron\git\jellyfin-hub-logger`, with a public
GitHub repo `AShav3dWookie/jellyfin-hub-logger` so the NAS can install from its release manifest.

**Scaffold**: copy `jellyfin-cast-overlay`'s structure:
- `.slnx`, `Directory.Build.props`, and `scripts/dotnet.sh` (the .NET SDK in Docker)
- `tests/`, `e2e/run.sh` (Jellyfin 12.3 and 12.4), and the release workflow and manifest
- No File Transformation dependency, because there's no client script.
- Target Jellyfin 12.3+ (.NET 10).
- Add a CLAUDE.md and a README, a memory folder `c--Users-Aaron-git-jellyfin-hub-logger`, and a
  row in the root `c:\Users\Aaron\git\CLAUDE.md` table.

**Components**:
- `PlaybackWatcher`: an `IHostedService` on `IUserDataManager.UserDataSaved`. It acts only when
  `Reason == PlaybackFinished` and the user is a tracked one.
- `SeasonCompletion`: when an episode finishes, the season counts as complete if every
  non-virtual episode in it is played for that user. Specials (season 0) are skipped. Rewatches
  work, because earlier episodes are still played. The phone's "Don't log" handles false
  positives, such as rewatching only the finale.
- `ProgressReporter`: after each finished episode, send watched/total for its season.
- `WatchEventBuilder`: provider ids, `ProductionYear`, runtime, and a downscaled primary image.
- `HubClient` + `Outbox`: events are kept in a JSON file in the plugin data dir and retried with
  backoff, so the hub can be down for an update without losing a watch.
- `HistoryImport`: an admin endpoint that sends every played movie and fully played season as
  `backfill: true` events, with the date taken from `LastPlayedDate`.
- Config page:
  - Hub URL, token, and tracked-user checkboxes
  - **Test connection** (calls ping) and **Import history**
  - outbox status (queued count and last error)

## Slices (agreed 2026-12-15, built through `/build-feature` in this order)

One spec review covers the whole plan. Each slice then goes through tests → implement → review on
its own. Slices 1–3 are **movies only**. The extras sit inside the component that owns them;
mid-season progress is TV-only, so it is in slice 4.

1. **Hub server** (hub). It owns the contract, so it comes first.
   - the `jellyfin` token scope and `docs/jellyfin.md` (the contract)
   - `pending_watches`, `entity_external_ids`, the intake (`POST`, ping) and matching
   - resolve, discard and the backfill bulk actions
   - the event-driven push with its actions
   - poster storage (sharp → webp) and the health data
   - a hub-side contract test
2. **Plugin** (new repo `jellyfin-hub-logger`).
   - scaffold, `PlaybackWatcher` for movies, `WatchEventBuilder` with the poster
   - `HubClient` + `Outbox`, `HistoryImport` for movies
   - the config page with Test connection
   - unit tests, `e2e/run.sh` with a stub hub, and `e2e/contract.sh` against a hub container
     built from `../hub`
3. **Hub web client** (hub).
   - the `/watches` inbox with its backfill section, the `/watches/:id` rate screen
   - `sw/watchActions.ts` and the notification image
   - the Home "to rate" card, and the Settings → Devices scope and health
   - a Playwright spec
4. **TV seasons + real run** (hub + plugin; an integration slice).
   - hub: `logs.season` / `hasSeason` all the way through (sync, offline, parity, forms, voice),
     `tv_season` intake with the already-logged flag, `watch_progress` with the inbox strip
   - plugin: `SeasonCompletion`, `ProgressReporter`, seasons in `HistoryImport`
   - then the real run:
     1. release the hub to the NAS
     2. install the plugin on the NAS Jellyfin (asking first)
     3. the user watches a film and a short season on the TV and rates both from the phone

## Verification

**Hub, per layer**: unit and route tests in each layer.
- `watchService`: matching order, idempotency, local-date conversion around midnight, resolve,
  discard and bulk actions.
- Token scopes: a jellyfin token is refused off `/api/watches`, and other scopes are refused on
  intake.
- The SW actions, tested the way `todoActions` is.
- Parity for `season`.

The Playwright spec: POST a watch with a jellyfin token, see it in the inbox, rate it, and check
that the log appears on the entity with the right date and rating. Also run `npm test`, lint and
typecheck, and `npm run typecheck:parity`.

**Plugin, per layer**: `scripts/dotnet.sh test` covers the reason filter, season completion
(complete, incomplete, specials, rewatch) and outbox retry.

`e2e/run.sh` runs Jellyfin 12.3 and 12.4 with a generated library and a stub hub that records
requests. It simulates playback with `/Sessions/Playing` then `/Sessions/Playing/Stopped` at
about 95%, and asserts:
- a finished movie sends an event
- a manual mark-played sends nothing
- the season finale sends `tv_season`

**Contract**: `e2e/contract.sh` (plugin repo) points the plugin at a hub container built from
`../hub`, like `companion:contract`, and asserts that a pending watch appears.

**Real integration** (a layer isn't done without it):
1. Release the hub to the NAS, then install the plugin from its manifest on the NAS Jellyfin.
2. Run Test connection.
3. Play a short film to the end, then rate it from the phone notification and check the log.
4. Repeat with a short season for layer 2.

**Risks to confirm early in layer 1**:
- How many notification action buttons Chrome on Android shows.
- Whether the notification `image` loads behind the hub session cookie and Authelia away from
  home. If not, fall back to no image.
- Whether the Jellyfin container can reach `192.168.1.3:8090` (check from the NAS read-only;
  ask before changing anything there).
