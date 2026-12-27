# Jellyfin watch logging

The Jellyfin plugin (`jellyfin-hub-logger`, display name "Hub Logger") reports each film you finish to the hub. The hub holds it as a pending
watch, sends your phone a prompt ("Finished Dune: Part Two (2024). Rate it?"), and logs it when you
rate it, or when you tap "Log, no rating". This page is the setup guide and, below it, the wire
contract between the two. The hub owns the contract; changes are **additive only**, and a breaking
change gets a new path.

## Setting it up

1. In the hub, open **Settings → Devices**, name the token (for example "Jellyfin"), choose the
   **Jellyfin** scope and create it. The token (`hub_…`) is shown once; copy it.
2. In Jellyfin, open the Hub Logger plugin's page. Set the hub's address (on the home server,
   `http://192.168.1.3:8090`: the plugin talks to the hub directly, never through nginx or
   Authelia), paste the token, pick the Jellyfin user whose viewing is logged, and save.
3. Press **Test connection**. It reports the hub's version, or "token rejected" if the token is
   wrong or revoked.
4. Optionally press **Import history** to queue the films that user has already watched. They arrive
   under "From history" in the hub, with no phone prompt, to log or discard in bulk.

A Jellyfin token can report watches and nothing else: it can't read or resolve them, and the hub
refuses it everywhere outside `/api/watches`. Resolving a watch (logging or discarding it) is only
ever done from a signed-in browser. If the hub is down, the plugin keeps its events and sends them
in order when it's back.

## On the phone

- **The prompt.** When a film finishes, the phone gets a notification with the poster and two buttons.
  **Log, no rating** logs it straight away and **Don't log** discards it, neither opening the app. If the
  hub can't be reached, you're signed out, or the watch was already dealt with, the tap opens the
  rate screen instead, so it is never lost. Tapping the notification itself opens the rate screen.
  (iOS shows no buttons; the rate screen does the same job.)
- **Home** shows a card, "N to rate", when watches are waiting. It links to the inbox, and says nothing
  when there is nothing to do or you're offline.
- **The inbox (`/watches`)** lists the watches to rate, newest first, each with its poster, title, year
  and the day it was watched. "Already logged" marks a film you already have a log for. Imported history
  sits apart under **From history**, with **Log all unrated** and **Discard all**; each asks you to
  confirm, and logging skips the films that already have a log (they stay listed).
- **The rate screen (`/watches/<id>`)** shows where it will log ("Logs to: <film>" or "New: <title>").
  **Change…** picks another of your films by search, or a new film under a title you edit. Pick stars and
  press **Log**, or **Log without rating**, or **Don't log**. A watch already dealt with shows what
  became of it instead. A new film whose title clashes with an existing one is refused, with the hub's
  message, and nothing you picked is lost.
- **Settings → Devices** shows each Jellyfin token's last watch, the plugin's last report and its
  outbox ("No report yet" before the first Test connection or report).

All of this needs a connection to the hub: watches are never queued or kept offline.

What the hub records about all this is in its log under the `watches` source (see
[logs.md](logs.md)); it never contains the token. To check on the plugin from the PC:

```bash
npm run hub:logs -- --since 24h --source watches --level warn
```

Nothing there means nothing went wrong. The `warn`s to look for:

- **"Refused a watch …" / "Refused a progress report …"**: the hub turned down something the plugin
  sent, and the plugin won't send it again. The line names the fields that failed: a plugin and hub
  that disagree on the contract.
- **"Jellyfin plugin … gave up on N more events" / "… reports an error"**: from the plugin's own
  15-minute report. The error is the plugin's (the hub unreachable, the token refused, …).
- **"No report from Jellyfin plugin … since …"**: an hour with no report. Jellyfin is down, or can't
  reach the hub.

The plugin's own detail is in Jellyfin's log (Dashboard → Logs, lines from `Jellyfin.Plugin.HubLogger`).

---

# The contract

## Common to every plugin call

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

## `POST /api/watches`: one finished movie or season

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

A finished season (`kind: "tv_season"`) carries the **series'** title, year and provider ids,
`jellyfin.seriesId`, the `season` number and its `episodeCount` (non-virtual episodes);
`jellyfin.itemId` is the season's id:

```json
{
  "eventKey": "tv_season:5b1e…:c3d4…:2026-12-15T22:41:07Z",
  "kind": "tv_season",
  "watchedAt": "2026-12-15T22:41:07Z",
  "backfill": false,
  "title": "Severance",
  "year": 2022,
  "season": 2,
  "episodeCount": 10,
  "runtimeMinutes": null,
  "externalIds": { "tmdb": "95396", "imdb": "tt11280740", "tvdb": "371980" },
  "jellyfin": { "itemId": "c3d4…", "seriesId": "f0e1…", "userName": "aaron" }
}
```

| Field | Rule |
|---|---|
| `eventKey` | required, string, 1–200 chars. Opaque to the hub; unique forever. Built by one plugin function (below). |
| `kind` | required, `"movie"` or `"tv_season"`. A `tv_season` also needs its `season` and `jellyfin.seriesId` (below); without either it is a 400 and nothing is stored. |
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

## `POST /api/watches/ping`: health report and connection test

Request: `{ "outboxQueued": 0, "deadLetters": 0, "lastError": null }` (`outboxQueued`,
`deadLetters` integers ≥ 0; `lastError` string ≤ 2000 chars or null). Response **200**
`{ "version": "1.8.0" }` (the hub's `APP_VERSION`). The hub keeps the latest report per token. The
plugin calls it from Test connection and every 15 minutes. Auth, 400, 401/403 and 413 as above.

## `PUT /api/watches/progress`: mid-season progress

Request:
```json
{ "jellyfin": { "seriesId": "…" }, "seriesTitle": "Severance", "season": 2, "watched": 4,
  "total": 10, "externalIds": { "tmdb": "95396", "imdb": null, "tvdb": "371980" },
  "updatedAt": "2026-12-15T22:41:07Z" }
```
Response **204**. Upserted on `jellyfin.seriesId` + `season`, never on the title. `watched = 0` or
`watched >= total` deletes the row, and so does a `tv_season` intake for that series and season.
**(OP-6)** A report whose `updatedAt` is older than the stored row's is ignored (still 204). Same
status table as `POST /api/watches`. The inbox shows the rows as "In progress" (series, season, watched of total), newest report first.

## Contract tests

- **Hub side**: `hub/server/src/routes/watches.contract.test.ts`, "the Jellyfin plugin
  contract (docs/jellyfin.md)". Auth on, a real `jellyfin` token, the example body above. One test
  per status-table row and per endpoint, plus unknown-field tolerance. The `tv_season` and
  `PUT /progress` cases are `watches.contract.season.test.ts`.
- **Plugin side**: `jellyfin-hub-logger/tests/Jellyfin.Plugin.HubLogger.Tests/Contract/HubContractTests.cs`,
  run only by `e2e/contract.sh` (local-only, like hub's `companion:contract`). It drives the
  plugin's real `HubClient` and `Outbox` against a hub container built from `../hub`. **(OP-8)**
  The `tv_season` and progress cases are in the same file.
- Both sides use the same example body: hub inline in the contract test, plugin as the golden
  fixture `tests/Jellyfin.Plugin.HubLogger.Tests/Fixtures/watch-event.movie.json`. The season and
  progress examples are `server/src/testUtils/watchFixtures.ts` (`SEASON_CONTRACT_EXAMPLE`,
  `PROGRESS_CONTRACT_EXAMPLE`) on the hub and the fixtures `watch-event.tv_season.json` and
  `watch-progress.json` in the plugin.
