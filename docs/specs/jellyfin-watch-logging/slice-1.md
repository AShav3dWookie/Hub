# Jellyfin watch logging slice 1: Hub server

**Repo:** hub  **Branch:** feat/jellyfin-1 (off feat/jellyfin)  **B:** 46b4e58

## Goal

The hub side of the Jellyfin pipeline, movies only, with no screens. The plugin can post a
finished movie with a `jellyfin` token and gets the contract's responses. The hub stores the watch
with a suggested entity and its poster, and sends the phone a prompt without making the plugin
wait. A signed-in browser can list the inbox, resolve, discard and bulk-handle watches, and see the
plugin's health. The contract is written down in `docs/jellyfin.md`.

## Acceptance criteria

AC1.1–AC1.25, exactly as in `docs/specs/jellyfin-watch-logging/plan.md` § 3, "Slice 1". In short:

| AC | What | Tests |
|---|---|---|
| 1.1 | `jellyfin` scope can be minted and listed | 1 |
| 1.2 | movie intake 201, in the inbox, newest first, `GET /:id` | 2 |
| 1.3 | known key → 200 with id and current status; nothing created, no re-push | 2 |
| 1.4 | key resolved/discarded 31 days ago still known | 2 |
| 1.5 | concurrent posts of one key: one 201, one 200, one watch | 1 |
| 1.6 | invalid bodies 400 `{error, details}`; offset accepted; unknown fields ignored | 10 |
| 1.7 | >1 MB → 413, ~900 kB accepted, malformed JSON → 400 everywhere, no 500 | 5 |
| 1.8 | auth on: scopes on intake, 403 text from scope, 401 unknown, jellyfin token refused off intake, session works | 7 |
| 1.9 | auth off: any bearer token on inbox routes → 403 | 1 |
| 1.10 | matching order: external id, `"<title> (<year>)"`, `"<title>"` same/no year, none | 7 |
| 1.11 | `alreadyLogged` flag | 2 |
| 1.12 | resolve with rating / without, another entity; bad input refused, nothing changed | 3 |
| 1.13 | local date at BST/GMT midnights and New Year | 4 |
| 1.14 | resolve as new: title clash → `"<title> (<year>)"`, reuse, edited title, TV not a clash, no-year clash 400 | 7 |
| 1.15 | external ids saved; remap moves the mapping and is logged | 2 |
| 1.16 | discard; 409 on non-pending; 404 unknown | 3 |
| 1.17 | bulk log/discard, skipping flagged, ids, skipped count | 5 |
| 1.18 | push payload: title, url, tag, actions, image, TTL; distinct tags | 3 |
| 1.19 | 201 doesn't wait; backfill no push; no device accepts → warn line, no retry | 4 |
| 1.20 | poster stored and served as webp; undecodable dropped | 2 |
| 1.21 | poster prune after 30 days on intake; rows stay | 2 |
| 1.22 | ping `{version}`, health view, replace, revoke, invalid 400 | 7 |
| 1.23 | `watches` log lines per operation, never the token | 1 |
| 1.24 | contract test (auth on) per status row + `docs/jellyfin.md` | 12 |
| 1.25 | Playwright against the built app | 1 |

96 tests: 95 Vitest plus 1 Playwright. When frozen, 93 Vitest tests fail on missing behaviour,
and so does the Playwright spec (404 on intake). Two pass already:
- **AC1.1** passes, because the stub's `jellyfin` entry in `DEVICE_TOKEN_SCOPES` is that
  criterion's whole behaviour.
- **AC1.8 "a Jellyfin token is refused off /api/watches"** passes, because `requireAuth` already
  ignores bearer tokens. It's a regression guard.

## Frozen tests

The implementer may not edit these:

- `server/src/services/watchService.test.ts`
- `server/src/routes/watches.test.ts`
- `server/src/routes/watches.auth.test.ts`
- `server/src/routes/watches.contract.test.ts`
- `server/src/middleware/errorHandler.bodyParser.test.ts`
- `server/src/testUtils/watchFixtures.ts` (the shared test data: `CONTRACT_EXAMPLE`, `movieEvent`,
  `jpegPoster`, `garbagePoster`, `tempPhotosDir`)
- `tests/e2e/watches-api.spec.ts`

## Stubs

Typed stubs, not wired into the app. Replace each body; keep the signatures (they're plan § 2.1).

- `shared/src/watches.ts` (new, exported from `shared/src/index.ts`): every DTO and constant in
  the plan. `watchPromptTitle()` throws "not implemented".
- `shared/src/devices.ts`: `DEVICE_TOKEN_SCOPES` gains `"jellyfin"`; new
  `DEVICE_TOKEN_SCOPE_LABELS` (complete, not a stub).
- `shared/src/serverLogs.ts`: `SERVER_LOG_SOURCES` gains `"watches"` (complete).
- `server/src/services/watchService.ts` (new): `receiveWatch`, `getInbox`, `getWatch`,
  `resolveWatch`, `discardWatch`, `bulkWatches`, `watchPosterPath`, `recordPluginReport`,
  `getWatchHealth`, `sendWatchPrompt` throw; `WatchClock`, `POSTER_RETENTION_DAYS`,
  `WATCH_PUSH_TTL_SECONDS` are real.
- `server/src/routes/watches.ts` (new): `createWatchesRouter(db, photosDir, getPush)` throws. It
  isn't mounted in `app.ts`.
- `server/src/middleware/auth.ts`: `refuseDeviceTokens` throws.
- `server/src/lib/webPush.ts`: `PushPayload` gains `image?` and `watchId?` (types only).
- **Schema and migration are part of the stubs:** `pendingWatches`, `entityExternalIds`,
  `pluginReports` in `server/src/db/schema.ts`, and `server/drizzle/0020_curious_mandrill.sql` +
  `meta/0020_snapshot.json` + `_journal.json`, generated with `npm run db:generate`. You may change
  the tables, but only by editing `schema.ts` and regenerating: delete 0020 and its snapshot/journal
  entry and run `npm run db:generate` again. Never hand-edit the SQL.

## Read first

- `docs/specs/jellyfin-watch-logging/plan.md`:
  - § 1: the contract. It goes into `docs/jellyfin.md` verbatim, plus a short setup guide.
  - § 2.1: the hub interfaces and the rules the service owns.
  - § 3: slice 1.
  - § 4 and "Open points settled": OP-1, OP-2, OP-4, OP-12, OP-14.
- `docs/design/jellyfin-watch-logging.md`, "Hub".
- `CLAUDE.md`: "Server layering", "Auth" (Express 4 async: `.then().catch(next)`), "Voice commands &
  device tokens", "Push notifications", "The hub's log", "DTO construction", "Migrations",
  "Tests".
- Code to reuse:
  - `server/src/middleware/deviceAuth.ts` (`requireDeviceOrSession(db, scope)`; `res.locals.device`
    is the token for ping).
  - `server/src/routes/notifications.ts` (the lazy `getPush` to share).
  - `server/src/services/pushSubscriptionsService.ts` (`sendToDevices`, `listSubscriptions`).
  - `server/src/services/entityService.ts` (`findEntity`, `findOrCreateEntity`).
  - `server/src/services/logService.ts` (`createLog`, the only way to write the log).
  - `server/src/lib/localClock.ts` (`localTime`).
  - `server/src/lib/errors.ts` (`ConflictError` already exists).
  - `server/src/lib/params.ts` (`idParam`).
  - `server/src/services/logPhotosService.ts` (the sharp → webp recipe).
  - `server/src/routes/todo.ts` (a thin router) and `server/src/routes/logPhotos.ts` (async
    handlers).

## Done steps

1. Hub's check, from Git Bash: `npm run build && npm run lint && npm run typecheck:parity && npm run
   test:coverage && npm run test:parity`. Coverage thresholds must hold, so the new code needs its
   own internal tests where the frozen ones don't reach.
2. `npm run test:e2e` (port 3100), including `watches-api.spec.ts`. Kill any `serve.mjs` or
   Playwright process afterwards.
3. No parity change (no synced field). No real run in this slice.

## Notes for the implementer

- **Mounting.**
  - In `app.ts`, `app.use("/api/watches", express.json({ limit: "1mb" }))` must come before the
    global `app.use(express.json())`. Otherwise the 100 kB parser answers first and the ~900 kB
    test gets a 413 turned into a 500.
  - Mount the router with no router-level guard; each route carries its own.
  - With auth off, `refuseDeviceTokens` must still 403 any `Authorization` header (AC1.9).
- **Errors.** `createErrorHandler` should map body-parser errors (`type` `entity.too.large` /
  `entity.parse.failed`, or their `status`) to 413 / 400 with `{ error }`, and not log them as
  500s. This applies to every route; the malformed-JSON test also posts to `/api/entities`.
- **Respond, then push.**
  - The intake answers 201/200 first and then calls `sendWatchPrompt` without awaiting it. A
    sender that never settles must not hold the response.
  - On a 200, never send.
  - With `backfill: true`, never send.
- **Concurrency.** Insert-or-ignore on `event_key` before any `await`. Two posts of one key race in
  the test with a real poster.
- **The `watches` log lines the tests read:**
  - Intake (new and repeat), resolve, discard and the push result each add at least one line.
  - When the push reaches a device, every line is `info`. When no device accepts, at least one
    line is `warn`.
  - The remap line must contain the external id and both entities' titles, e.g.
    `Moved tmdb 670 from "Old Boy" to "Oldboy"`.
  - Never log the token. The test also checks the token without its `hub_` prefix.
- **The push payload the tests match:**
  - `title` from `watchPromptTitle`: "Finished Heat (1995). Rate it?".
  - `url` `/watches/<id>`, `tag` `watch:<id>`, `actions` = `WATCH_NOTIFICATION_ACTIONS`.
  - `image` `/api/watches/<id>/poster` only with a poster.
  - `{ ttlSeconds: 86400 }`.
  - Add `watchId` for slice 3's service worker.
- **Matching (OP-1)**, first hit wins:
  1. External id, same category, any provider.
  2. Entity titled `"<title> (<year>)"`.
  3. Entity titled `"<title>"` with `releaseYear` equal to `year` or null.
  4. Otherwise none.
- **Resolve as new (OP-2).** A clash with no year is a `BadRequestError` (400), not a 409.
- **Bulk counts.** With `action: "log"` and no `ids`, flagged rows count as `skipped`. Non-pending
  `ids` count as `skipped` too.
- **`getInbox().inProgress`** is always `[]` in this slice.
- **Posters.**
  - Stored at `<photosDir>/watches/watch-<uuid>.webp` (OP-12).
  - `watchPosterPath` returns the absolute path, or null.
  - The prune runs inside `receiveWatch`: it deletes the files of watches resolved more than 30
    days before `clock.now`, and nulls their `poster_filename`.
- **Health.** `GET /api/watches/health` and the other inbox routes must be declared before
  `/:id`. `idParam` already turns non-numeric ids into 400s.
- **`docs/jellyfin.md`.**
  - § 1 of the plan, verbatim, as markdown tables. The contract test checks that it contains
    `POST /api/watches`, `POST /api/watches/ping`, `eventKey`, `jellyfin-hub-logger/`, and a table
    row starting with each of 201, 200, 400, 401, 403, 413 and 5xx.
  - Add a setup guide: make a Jellyfin token in Settings → Devices, then configure the plugin.
  - Also update `docs/logs.md` (the `watches` source), `docs/README.md`, and `CLAUDE.md`: a
    "Jellyfin watches" section, and `jellyfin` added to the scopes paragraph.
- **Deferred to slice 4:** "an external id on a TV entity never matches a movie" (AC1.10's last
  clause) has no slice 1 test, because only `tv_season` intake can create a TV mapping. Key the
  matching on category anyway.

## Implementation notes
