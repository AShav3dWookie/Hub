# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

"Logger" — a personal home-server webapp for manually logging movies, TV, restaurants, books and
games, with tagged people (co-watchers, dining companions) as first-class linkable entities. npm
workspaces monorepo: `shared` (types), `server` (Express API + SPA host), `client` (React SPA).

## Environment

- **Development happens inside the dev container** (`.devcontainer/`) — Node 22, `ffmpeg`,
  `sqlite3`, and a Playwright Chromium are baked in, so nothing is "not installed" and the host
  Node version is irrelevant. Open the repo in VS Code → "Reopen in Container". `node_modules`
  is a named volume; `npm ci` runs on create.
- **`docker compose` / `npm run docker:*` / `npm run pwa:*` run from a HOST terminal**, not
  inside the container — the compose files bind-mount `./test-env` and each rig's `nginx.conf`, which a
  host daemon can't resolve to a container path.
- `.mcp.json` pins `@playwright/mcp` (a root devDependency); the browser is baked into the
  image, so there's no per-machine `install-browser` step.

### Native (no container) fallback

- **Node.js 22 exactly.** `better-sqlite3` / `sharp` native modules don't build on newer
  majors, and `OpenJS.NodeJS.LTS` is currently 24 — install `OpenJS.NodeJS.22` (winget) or the
  22.x MSI. For video poster frames, also `winget install Gyan.FFmpeg` (else uploads get a
  placeholder poster).
- `npm install` at the repo root installs all workspaces (prebuilt better-sqlite3 binary).
- `npm run db:migrate --workspace server` is **broken on Windows** (its
  `import.meta.url === process.argv[1]` self-run guard never matches backslash paths). It works
  fine in the dev container. Tests and Docker apply migrations regardless — they call
  `runMigrations()` directly.

## Commands

```bash
npm run build --workspace shared   # MUST run before server/client will typecheck (they import @logger/shared/dist)
npm run build                      # shared -> server -> client
npm test                           # shared + server + client + parity (builds shared first)
npm run test:coverage              # all three workspaces, v8, with enforced thresholds
npm run lint                       # eslint (flat config at repo root) per workspace
npm run typecheck:parity           # the parity suite is not in a workspace, so tsc it separately

npm run db:generate                # regenerate migrations after editing server/src/db/schema.ts (ROOT script only)
npm run seed:test-data             # writes a realistic sample DB to test-env/logger.db

npm run dev:server                 # API on :3000
npm run dev:client                 # Vite on :5173, proxies /api -> :3000
docker compose up --build          # full app on :3000 (dev: builds, bind-mounts ./test-env)

npm run release -- patch           # bump + tag + push -> CI publishes the image to GHCR
```

Run a single test file: `cd server && npx vitest run <path-substring>` (or `cd client && ...`, or
`npx vitest run --root parity`).

- `eslint` and its plugins live only in the **root** `package.json`; each workspace's `lint` script is
  `eslint src` and resolves the config upward.
- `npm run db:migrate` — see the "Native (no container) fallback" note above.
- `npm test` builds `shared` first via a `pretest` hook. Without it a stale `shared/dist` makes the
  server suite fail at runtime with something unhelpful like "mediaKindForMime is not a function".

## Architecture

### Data model (`server/src/db/schema.ts`)

- **`entities`** — one row per unique `(category, normalizedTitle)`. Categories: movie, tv, eating_out,
  book, game, hang_out, appointment, **person**. People are just entities; they have no logs of their
  own and are tagged onto other logs. Dedup is by `normalizeTitle()` (`shared/src/normalize.ts`:
  lowercase + collapse whitespace).
- **`logs`** — a dated entry against an entity (`rating`, `date`, `notes`). `entityId` cascades.
- **`log_people`** — join table; which person-entities are tagged on a log.
- **`entity_notes`** — freeform notes on any entity. The `important_date` category (with `tag` +
  `eventDate`) powers the home-screen "upcoming dates" widget (`importantDatesService`, annual
  month/day recurrence).
- **`push_subscriptions`** / **`notification_deliveries`** — server-only, non-syncable (like
  `app_settings`). See *Push notifications*.
- **`log_photos`** — photo attachments. `logId` is **nullable with `ON DELETE SET NULL`**: deleting a
  log keeps its photos as "gallery orphans" by default (`?deletePhotos=true` on the delete removes
  them + files).

### Category configuration is the single source of truth

`shared/src/categories.ts` → `CATEGORY_FIELDS` declares, per loggable category, which fields apply
(`hasPeople`, `hasReleaseYear`, `hasAuthor`, `hasRating`, `hasAutoDelete`, `hasTime`, `hasSeason`,
`dateGranularity`, `dateLabel`). `hasTime` (appointments only) allows an optional `logs.time`,
local `HH:MM`; the server nulls it for other categories, an update that omits it keeps it (so an
older client can't wipe one), and same-day items order untimed-first via `compareTimeOfDay`
(`shared/src/rules/timeOfDay.ts`). `hasSeason` (TV only) allows an optional `logs.season`, an integer of 1 or more (a TV log is per show
with a year-only date, so the season tells them apart; the add and edit forms have a Season field and
the history shows "S3"). It follows `time`'s rules: the server nulls it for other categories, an update
that omits it keeps it, `null` clears it, and a season of 0, 1.5 or `"3"` is a 400. Both the client add
forms and server services branch on this. `hasPeople` is true for
**movie**, **eating_out** and **hang_out**, and also gates photo support via
`categorySupportsPhotos()` — enforced server-side in `logPhotosService.assertLogSupportsPhotos`, not
just hidden in the UI. `categories.test.ts` asserts every category has a config and metadata entry,
so adding one without wiring it up fails the suite.

### Lists: one model, several kinds

Shopping and the to-do list share `lists` / `list_items`, sync, the offline replica and the screens.
`LIST_KINDS` and `LIST_KIND_CONFIG` (`shared/src/lists.ts`) declare what differs per kind:
- `multipleLists`: the to-do kind has only its main list; the server and the local mutations refuse
  a second one.
- `hasPriority`: items carry `list_items.priority` (high / medium / low, default medium) and sort
  most urgent first (`listItemOrder`).
- `hasShops`: lists can be tagged to a shop's location.
- `path`, `label`, `mainListName`.

Branch on those flags, never on `kind === "todo"`; letting the to-do kind have several lists is meant
to be a flag flip plus its UI. Every kind has exactly one main list, seeded by a migration (0012
shopping, 0018 to-do), so a new kind needs a seed too. `ListItemSyncDTO.priority` is optional on
the wire because replicas hold items synced before it existed; `toListItemDTO` reads a missing one
as medium.

On the client, `App.tsx` mounts `ListsScreen` / `ListPage` (`routes/Lists.tsx`, `routes/ListPage.tsx`)
at every kind's `path`, and each kind gets a tab in `MORE_TABS`. A single-list kind's path renders
its main list directly. A list opened under another kind's path redirects to its own page. Migration
0018 made the to-do list id 2, so the seed's Sainsbury's list is id 3.

### Shared business rules

`shared/src/rules/*` holds every filtering, ordering, windowing and paging decision the app makes:
search, calendar placement, the home-screen today/next-7-days split, gallery cursor paging and
person stats. `shared/src/dates.ts` holds the UTC date maths.

This exists because the app has **two implementations of every read** — the server over SQL and the
offline client over its snapshot. They cannot share data access, so they share the rules instead.
Neither side should re-implement a comparator, a filter or a date calculation locally; if one is
missing, add it here so both get it.

Two deliberate asymmetries, both covered by tests: `nextAnnualOccurrence` rolls a Feb 29 date to
Mar 1 in a non-leap year, while calendar range placement *skips* a day that does not exist. And every
sort ends with an id tie-break, because tied rows otherwise come back in whatever order the storage
produced, which differs between the two sides.

### `shared` is a build dependency

`@logger/shared` resolves to `shared/dist`, not `shared/src`. After editing `shared/src/*`, rebuild it
(`npm run build --workspace shared`) or server/client typechecks will use stale types. Server tsconfig
has a project reference to it.

### DTO construction / the N+1 rule

`logService.toLogDTO(row, people, photos, albumRefs)` and `toLogWithEntity` are the **only** places a
`LogDTO` is built. Both default `photos` and `albumRefs` to `[]`, so a list or summary view calls them
with just `(row, people)` and never triggers a per-log photo lookup. Only the entity-detail log list
and the dedicated `/api/gallery` endpoint pass real photos.

Do not hand-build a `LogDTO`. `searchService` and `entityDetailService.getPersonProfile` used to, and
it meant every new field had to be added in three places.

### Server layering

`routes/*` are thin: `schema.parse(req.body)` (Zod, in `lib/validation.ts`) → call a service → set a
status code. Path params go through `idParam(req, name, label)` from `lib/params.ts` — don't write the
`Number()` + `Number.isInteger` guard inline, which used to appear thirteen times in three different
forms. `services/*` hold all logic and take `db: AppDb` as the first argument (plus `photosDir` for
photo/gallery services — passed explicitly for testability, never imported from config).
`middleware/errorHandler` maps `ZodError` → 400 `{error, details}`, `AppError` subclasses
(`NotFoundError` 404 / `BadRequestError` 400) → their status, anything else → 500. The upload pipeline
(multer config, the `Content-Length` pre-check, multer error translation) is `middleware/upload.ts`.

`app.ts` `createApp(db, photosDir?)` mounts: `/api/health` + `/api/auth` (open) → the rest of `/api/*`
behind `requireAuth` → `express.static` for `/api/photos/<file>` → the built SPA from `public/` with a
catch-all that excludes `/api`. `errorHandler` is last.

### Auth

`cookie-session` + `AUTH_ENABLED` env toggle (default off, LAN use). `requireAuth` is a pass-through
when disabled. **`config.ts` reads `process.env` at module load**, so tests that flip `AUTH_ENABLED`
must `vi.resetModules()` and dynamically `import` `app.js` (see `app.test.ts`).

`assertSecureConfig()` runs from the entrypoint (not at module load, so tests can build the app
freely) and, when auth is on, refuses to start on a `SESSION_SECRET` that is a known placeholder
(the committed dev value, `change-me-in-production`, …) or shorter than 32 chars — signing real
sessions with a guessable secret lets anyone forge a logged-in cookie — or with no
`AUTH_PASSWORD_HASH` (which previously 500'd every login at request time instead of at boot).
`warnInsecureConfig()` (entrypoint only) additionally warns, without blocking, on `TRUST_PROXY`
off or `COOKIE_SECURE=false` while auth is on. Generate a hash with `npm run auth:hash -- '<pw>'`.

**The password is DB-backed and mutable.** `authCredentialsService` stores it in `app_settings`
under `auth.password_hash`; `createAuthRouter`'s `resolvePasswordHash()` reads the row per request
and falls back to `config.authPasswordHash` only while no row exists. So `AUTH_PASSWORD_HASH` is a
first-run value, never a second valid password — but it stays required at boot, because
`assertSecureConfig` runs before `runMigrations` and cannot consult the DB. Changed via Settings
(`POST /api/auth/password`, guarded by `requireAuth` on the route because this router mounts ahead
of the global one) or `npm run auth:set-password -- '<pw>'` /
`docker compose exec app node dist/scripts/setPassword.js '<pw>'` for forgotten-password recovery;
both take effect on the next login with no restart. Changing it does not sign other devices out —
cookie-session is stateless, so there is no session store to clear. `lib/passwordHash.ts` owns the
cost factor and the 8–72 char bounds (72 is bcrypt's truncation point) for every caller.

Both `/login` and `/password` await bcrypt, and **Express 4 does not forward a rejected promise to
`errorHandler`** — an uncaught throw hangs the request. Those two handlers therefore take `next`
and wrap their bodies in `try/catch`; elsewhere the repo keeps handlers synchronous and chains
`.then(...).catch(next)` (see `routes/logPhotos.ts`).

**Reverse-proxy / WAN.** `TRUST_PROXY` (defaults to `1` when `AUTH_ENABLED=true`) drives
`app.set("trust proxy", …)` so `X-Forwarded-Proto` is honoured. `COOKIE_SECURE` is
`boolean | undefined` — leave it unset so `cookie-session` derives the `Secure` flag per request
from `req.protocol`; forcing `true` on a request seen as plain HTTP makes cookie-session silently
drop the cookie. The session cookie is persistent and its expiry **slides** forward — a tiny
middleware in `app.ts` stamps `req.session.t` once/day on authenticated `/api` hits so
cookie-session re-emits `Set-Cookie` with a fresh `Expires` (`SESSION_MAX_AGE_DAYS`, default 90).
The app is deliberately **Authelia-unaware**: Authelia gates at nginx, the app keeps its own
separate password. `docs/wan-security.md` is the full guide; `npm run docker:auth` is a
production-shaped rig (nginx in front, auth on, `X-Forwarded-Proto: https`) on `:3300` with
password `test-password` for testing the login flow locally.

### Push notifications

Web Push (VAPID, `web-push`) reminders for what Home's "What's on" lists. `docs/notifications.md`
is the user guide. `NOTIFICATION_SLOTS` in `shared/src/rules/notifications.ts` decides what fires
and when, and it reuses the widget's own qualification rules (`nextAnnualOccurrence`,
`isPlannedAhead`) so the two cannot disagree:
- 9pm "Tomorrow" (a timed appointment is named with its time: "Dentist at 15:00").
- 9am "Today", without timed appointments (`untimedOnly`).
- 9am "In a week", for birthday-tagged important dates only.
- "In an hour" (`HOUR_BEFORE`, `appointmentsStartingSoon`): a timed appointment, from 60 minutes
  before its start until the start. Not a fixed slot: its delivery is recorded under the
  **appointment's** date, not the tick's, so a window spanning midnight still sends once.
  `isPlannedAhead` counts a timed log as a plan if created before its start (UTC `createdAt` vs
  local time, so up to the zone's offset out near the start).
- 8am "Today's one thing" (`TODO_SLOT`, `remindTodo`): **one** to-do a day, with Done / Skip
  buttons. Its dedup is "any `todo` delivery today", not per item, or the rest of the list would
  follow as unannounced. The pick is `pickTodo` (`shared/src/rules/todo.ts`: most urgent tier,
  then a hash of date + skip count) via `todoPickService`, which records it in the server-only
  `todo_picks` table so the notification, the To-do screen's Today card and a retry all agree.
  Today's pick whose item no longer exists means done. `/api/todo/today` (+ `/done`, `/skip`,
  409 on a stale item) serves the card and the service worker's buttons
  (`client/src/sw/todoActions.ts`), which open `/todo` on any failure.

`server/src/services/notificationScheduler.ts` `runNotificationTick(db, now, { timeZone, send })`
has no timetable of its own.
- Each tick sends whatever the currently open slots cover that `notification_deliveries` (dedup is
  per item) hasn't recorded. That one rule handles the on-time send, a restart catch-up and a late
  addition alike.
- Slots close at midday and at midnight.
- Deliveries are recorded only when at least one device accepted, and nothing is recorded when no
  device is subscribed.
- `startNotificationScheduler` runs a `setInterval` and is called **only from `index.ts`**, never
  `createApp`, so no test ever starts a timer.

A push service's 404/410 deletes a device, **except within `NEW_SUBSCRIPTION_GRACE_MS` of it
subscribing**: FCM was seen, live, answering 410 to the first send to a seconds-old subscription
and 201 to the next. The grace check uses wall-clock time, not the tick's `now`. For the same
reason `sendTestNotification` retries a new device once after `TEST_RETRY_DELAY_MS`.
`lib/webPush.ts` is the only importer of `web-push`; everything else takes a `PushSender`, so tests
pass a fake. `createApp(db, photosDir, push?)`: without `push`, the notifications router makes keys
and a real sender lazily on first use.

- **Time zone.** Slot times use `lib/localClock.ts` (`Intl`, `NOTIFY_TIMEZONE`, default
  Europe/London). Keep this separate from the UTC date maths in `shared/src/dates.ts`, which
  answers a different question.
- **VAPID keys** are generated once into `app_settings`. Regenerating them orphans every device,
  though a device re-subscribes by itself on its next launch (`refreshPushSubscription` →
  `enablePush` compares keys).
- **Outbound only.** No nginx/Cloudflare change is needed.
- **Subscribing needs a secure context,** so the http LAN IP can't turn it on. iOS allows push only
  for the installed app. `pushStatus()` in `client/src/sw/push.ts` reports both cases.
- **Permission prompt.** `Notification.requestPermission()` must be the first await in the click
  handler (Safari's user-gesture rule), which is why Settings calls it before the mutation.
- **Service worker.** The `push`, `notificationclick` and `pushsubscriptionchange` handlers live in
  `client/src/sw/sw.ts`, which `vite dev` doesn't register. Try push against a production build.

### Voice commands & device tokens

`POST /api/voice { text }` turns a spoken command into one **action**; `docs/voice.md` is the
guide. Actions are code in `server/src/voice/` (`VOICE_ACTIONS` in `actions.ts`, one module
each: name, zod input, `run`): `add_to_list`, `add_todo` (both through `voice/listItems.ts`'s
`addSaidItems`, so a list action is only its input and reply), `create_log` (every loggable
category, fields from `CATEGORY_FIELDS`), `add_important_date`, and `not_supported` (the model
must always call one, so questions get a 422 rather than landing on a list). The context gives
the model today, the next 35 days by weekday, the shopping `lists`, the `todoLists` and the
people; voice never creates a list or a person; *when and how* each is used is plain English in
`server/src/voice/rules.md`, which goes into the system prompt and is copied into `dist/` by the
server's build script. Teaching voice a new phrasing is a rules edit plus phrase-table lines; a
new kind of write is a new action module. The response is discriminated by `action`.

`voiceService.handleVoiceCommand` asks the model parser first; it proposes `{ action, input }`,
the service checks the input against that action's zod schema, and the action checks it against
real data before writing. There is **no fallback**: no key, or *any* model failure, is a 503
with the reason and nothing saved. A rules backup (`lib/voiceRules.ts`, removed in 1.6.0)
used to step in, and it put "add an appointment for a haircut…" on the shopping list
verbatim. Don't bring one back. `lib/voiceModel.ts` is the only importer of
`@anthropic-ai/sdk`: Haiku gets one strict tool per action (schema from the zod input via
`z.toJSONSchema`) and `tool_choice: any` with parallel calls off, so it must pick exactly one.
`createApp(db, photosDir, push, voiceParser)`: omitted builds from config
(`ANTHROPIC_API_KEY`, `VOICE_MODEL`), `null` means no model (every command a 503), tests
pass a fake. `parsedBy` is always `"model"`, kept on the reply only because companion apps up to
1.5 read it. Suites that drive a real hub (e2e, `companion:contract`) point
`ANTHROPIC_BASE_URL` at `scripts/fakeVoiceModel.mjs`, a free stand-in for the Messages API that
only knows "add <item> to <list>", so they run the real model code path.
`npm run voice:check` (`scripts/voiceCheck.ts`) runs the **phrase table** (phrase → expected
action and fields; every rule gets lines) against the real API: a **manual** script, never
part of `npm test` or CI, because it costs money.

**Undo.** An action calls `how.record(...)` for every row it creates; the service saves those
in `voice_commands` (server-only, not synced, cascades with its device token, pruned after a
day) and returns `commandId`. `DELETE /api/voice/commands/:id` (`voiceUndoService`) deletes
exactly those rows, newest first, plus an entity the command made if nothing else uses it. Only
the same device (a browser only its own), within `VOICE_UNDO_WINDOW_MS` (5 min) by the hub's
clock; another device's command is a 404, a late one a 410, a repeat a 204. It is the one delete
a device token can make outside list items. The companion app queues the tap in `UndoStore`
and sends it through `Outbox` ahead of any Got it.

Devices authenticate with `Authorization: Bearer hub_…`. `device_tokens` stores only a SHA-256
(server-only, not synced). `requireDeviceOrSession` guards `/api/voice` and `/api/device` (the
companion app's shopping lists with their shop locations, `PUT …/location` to tag one, and
`DELETE …/items/:itemId` for Got it) — and, under `/api/voice`, `DELETE /commands/:id` for Undo —
nothing else: a valid token of the route's **scope** passes, a real token of the other scope is
a 403, a present-but-wrong one is a 401 even with auth off, no token falls through to
`requireAuth`. Scopes (`device_tokens.scope`): `device` is the phone (everything above); `logs`
reads `GET /api/device/logs` and nothing else (see *The hub's log*); `jellyfin` is the Jellyfin
plugin and may only call the `/api/watches` intake, `PUT /api/watches/progress` and ping (see *Jellyfin watches*). The 403 text
comes from `DEVICE_TOKEN_SCOPE_LABELS`. `/api/device-tokens` is
session-only, so a device can never mint tokens. Over the WAN those two paths skip Authelia
through a regex `location` in nginx (`^/api/(voice|device)(/|$)`, in `deploy/nginx.conf`
and `docs/voice.md`), never a prefix, which would also expose `/api/device-tokens`.

### Jellyfin watches

The Jellyfin plugin (`jellyfin-hub-logger`, its own repo) reports each finished film to the hub,
which holds it as a **pending watch** until the user logs or discards it from the phone.
`docs/jellyfin.md` is the setup guide **and the wire contract** (the hub owns it; additive changes
only). `shared/src/watches.ts` has the DTOs; `watchService` (+ `watchMatching`, `watchPosters`) the
rules; `routes/watches.ts` the routes. All of it is server-only: `pending_watches`,
`entity_external_ids` and `plugin_reports` are never synced, in the replica or in parity.

- **Two audiences, guards per route (none on the router).** The intake (`POST /api/watches`,
  `PUT /progress`, `POST /ping`) takes `requireDeviceOrSession(db, "jellyfin")`. Every inbox route (list, health,
  bulk, get, poster, resolve, discard) takes `requireAuth` + `refuseDeviceTokens`, which 403s any
  `Authorization` header even with auth off, so the plugin's token can't resolve watches on the
  LAN. Declare `/health` and `/bulk` before `/:id`.
- **Body limit.** `app.ts` mounts `express.json({ limit: "1mb" })` on `/api/watches` *before* the
  global 100 kB parser (the poster rides in the body). `createErrorHandler` turns body-parser's
  errors into 413 / 400, for every route, never a logged 500.
- **Intake is idempotent on `eventKey`** (unique, kept forever). A repeat is a 200 with the watch's
  current status and does nothing else. The insert happens before the first `await`, so two
  concurrent posts can't both create. The route answers, *then* calls `sendWatchPrompt` without
  awaiting it; a 200 and a backfill never send. No retry.
- **Matching** (`watchMatching.suggestEntity`, first hit wins): a stored external id (same
  category), `"<title> (<year>)"`, `"<title>"` with the same or no release year, else "new". A
  `tv_season` matches only TV (its ids, then the series title: a show has no year) and never a film.
  `alreadyLogged` for a season means a log **with that season**.
  **Resolve** goes through `createLog` (never a hand-built log), dates it by the local day of
  `watchedAt` in `NOTIFY_TIMEZONE`, and saves the watch's provider ids onto the chosen entity
  (an id mapped elsewhere moves, with a `watches` log line). Resolving a film as new never attaches to a
  same-titled entity: it becomes `"<title> (<year>)"`, and a clash with no year is a 400. A season
  resolves as a TV log with its `season`, dated `YYYY-01-01` of the watched year (local), onto the
  suggested show or a new one under the series title (no year); resolved as new over an existing
  show it logs onto that show, since a show has no year to tell two apart.
  Only `pending` moves, to `logged` or `discarded`; anything else is a 409.
- **Posters** are webp at `<photosDir>/watches/watch-<uuid>.webp`; an undecodable one is dropped.
  Each intake deletes the posters of watches resolved over 30 days ago; the rows stay.
- **Progress** (`PUT /api/watches/progress`, `watch_progress`, server-only): the plugin's "4 of 10" for a
  season, one row per Jellyfin series id + season (never the title), the newest `updatedAt` winning and
  an older report ignored (still 204). `watched` 0 or `>= total` deletes the row, and so does a
  `tv_season` intake for that series and season. Same guard as the intake. The inbox lists the rows as
  `inProgress` ("In progress" on `/watches`).
- **Log** under `watches`: intake, repeat, progress, resolve, discard, bulk, id moves and the push result
  (`warn` when no device accepted). Never the token. `watchMonitor` covers the plugin itself: a
  refused intake (the routes' `parseIntake`) is a `warn` naming the failing fields, never the body
  (it holds the poster); `recordPluginReport` logs only *changes* in the 15-minute ping (first
  contact, more dead letters, a new error, recovery, back after a quiet spell); and
  `startWatchMonitor` (called only from `index.ts`, like the notification scheduler) warns once per
  quiet spell when a Jellyfin token's last ping is over `PLUGIN_QUIET_MS` (1 h) old.
- **Client** (`api/watches.ts`, `routes/Watches.tsx`, `routes/WatchRate.tsx`, `components/WatchesCard.tsx`,
  `sw/watchActions.ts`). Online-only and not in the replica: the queries read `/api/watches` with
  `enabled: online`, and the writes are `useMutation` + `refreshAfterMutation` (copy `api/todo.ts`),
  never `useRefreshingMutation`, which would queue them. Routes `/watches` (inbox: To rate, From history
  with confirmed bulk buttons that send no `ids`) and `/watches/:id` (stars, Log, Log without rating,
  Don't log, Change…). The rate form holds a draft (`useUnsavedChanges`). A 409 on submit is not an
  error: the watch is refetched and shows its outcome; a 400 (a title clash) shows the hub's message and
  keeps the draft. Home's `WatchesCard` counts `toRate` only (history just says "M from history to
  review") and hides itself offline or on error. The service worker routes a push with `watchId` to
  `watchNotificationOptions` and a button click to `handleWatchAction` (resolve with no rating, or
  discard, opening nothing; any failure opens `/watches/<id>`). The seed has one pending watch, which
  must stay id 1: the e2e layout net opens `/watches/1`.

### The hub's log

`server_logs` (server-only, not synced) is the hub's own record of what it did and why;
`docs/logs.md` is the guide. Write with `serverLogService.writeLog(db, { level, source,
message, data })` — it also echoes to the console (except under Vitest), never throws, and
prunes to 14 days / 10,000 rows. Something that would repeat every minute uses `writeLogOnce`
with a window. Sources: `server` (the startup line in `index.ts`: version, voice model or
off, time zone), `voice` (every command in `voiceService`: text, action, input,
`modelError`/`modelAnswer`, reply or refusal, ms — a 503 refusal is an `error`),
`http` (500s from `createErrorHandler(db)` with the stack; refused tokens, path only),
`notifications` (sends, undelivered reminders, gone devices) and `watches` (the Jellyfin
pipeline). Never log a token, a password or a key.

**When the user asks what the hub did, read it yourself:** `npm run hub:logs -- --since 2h
--source voice` (Git Bash, from the host), configured by `HUB_URL` (default
`https://hub.aaronhanna.uk`) and `HUB_LOGS_TOKEN` (a *Logs only* token from Settings → Devices)
in the root `.env`. `GET /api/device/logs` is mounted ahead of the `/api/device` router, whose
guard would refuse a logs token, and under it so it shares the Authelia bypass.

### Android companion app (`companion-app/`)

A small native Kotlin app (minSdk 31) — **kept deliberately lightweight**: a pairing screen, a
home-screen mic widget that sends the phone's speech-recognised text to `/api/voice` with a
device token, and a Shops screen. Not an npm workspace; `companion-app/README.md` is the user's
install guide and covers signing and releases.

**Shops (#5).** A list's shop is tagged from the phone (`ShopsActivity`, "Tag here") and stored on
the hub (`lists.latitude/longitude/radius_m`). The app keeps a copy of every list in
`ShopStore` (so arrival works with no signal) and registers one Play Services geofence per
tagged shop (`Geofences`: DWELL with a one-minute loiter, plus EXIT). Arriving asks "Are you
at X?" first (`Arrivals`); Yes shows the items, No records a false alarm. One arrival per shop
per hour. Notifications are native, not web push. `BootReceiver` re-registers after a reboot,
since Play Services forgets geofences.

**Leaving (#6).** An EXIT reminds only through `ShopStore.leave`, which claims visits under a
lock. Visits are kept **per shop** — overlapping shops arrive in one geofence event (seen on the
Pixel), and a single "current visit" silently dropped the first one's Yes. A shop reminds if its
visit was answered **Yes** (unanswered or No stays quiet), hasn't already reminded, and began
within 3 h. That gate matters because the geofences use
`INITIAL_TRIGGER_EXIT`, so *every* registration reports an exit for every shop the phone is
outside — which is also what lets `companion:leave` work and lets a shop left while nothing was
watching still remind. `Leaving` posts one notification per item (≤ 5) with Got it / Still
need, grouped under a heading, or one that opens `CheckoutActivity` above that. Got it goes
through `Outbox`: off `ShopStore`'s copy at once, queued, sent by a WorkManager job
(`OutboxWorker`, network constraint, backoff) and by `Shops.refresh` before it reads the lists.
`saveLists` filters queued items out, so a refresh can't bring a ticked item back. The hub's
`DELETE /api/device/lists/:id/items/:itemId` is a 204 for an already-gone item, so a repeat
send is harmless.

- **Everything Android runs in a container** (`companion-app/docker/Dockerfile`: JDK 21, Android
  SDK 37, Gradle pinned in the image — there's no Gradle wrapper). `scripts/run.sh <gradle task>`
  builds the image when its Dockerfile hash changes and mounts the whole repo at `/repo` (the
  app's version is read from the root `package.json`). Never install the Android SDK on the host.
- The `companion:*` scripts drive Docker, so like `docker:*` they run from a **host** terminal.
- `npm run companion:test` (unit + Robolectric, `testDebugUnitTest` — not `test`, which runs
  every variant and rejects `--tests` — then `lintVitalRelease`, the lint a release build runs,
  so CI catches what would otherwise first fail on a release tag), `companion:contract` (the app's `HubClient` against a hub
  container built from this repo), `companion:build` (APK into `companion-app/dist/`).
- **The contract hub must never get the real `ANTHROPIC_API_KEY`.** The script gives it a
  fake key and `ANTHROPIC_BASE_URL` pointing at `scripts/fakeVoiceModel.mjs`, run from the hub
  image as a second container. The real API would refuse that key even if the URL were wrong.
  That's what keeps it free and in the regression suite.
- Play Services doesn't run under Robolectric, so the two calls into it are swappable seams —
  `Shops.watch` (geofence registration) and `ShopsActivity.locate` (current position) — and
  tests replace them; reset them in `@After`. Test receivers by `sendBroadcast` (it supplies
  `goAsync`), or call `GeofenceReceiver.arrive`/`leave` directly, since a `GeofencingEvent`
  can't be built in a test. Tests that tick items off call `initWorkManager()` (`TestSupport.kt`)
  and run `OutboxWorker` with `TestListenableWorkerBuilder`.
- `npm run companion:arrive -- "<list>"` / `companion:leave` (`scripts/visit.sh`) fake GPS
  with `adb shell cmd location providers …` test providers — in the shop, or 500 m past its
  edge. **Found on the Pixel: Play Services fires for a faked position only when the geofence
  is newly added** — a faked exit and re-entry of an existing one never fires, even with fixes
  delivered every few seconds — so the script clears the tag on the hub and restores it,
  opening Shops (`hubcompanion://shops`, `singleTop`) after each so the app drops and re-adds
  the geofence. Its exit trap restores GPS and the tag. Genuine transitions need a real walk.
- Robolectric on SDK 37 + JDK 21 needs `--add-exports=java.base/jdk.internal.access` (set in
  `app/build.gradle.kts`). Main-thread results from `Dispatchers.IO` work need `waitUntil`
  (`TestSupport.kt`) because Robolectric's looper only runs when idled.
- Releases sign with one key kept outside the repo (`COMPANION_KEYSTORE*` env vars / Actions
  secrets); `release.yml`'s `companion-apk` job skips cleanly without them.
- **The user runs everything from Git Bash or WSL2 and wants one command per job, configured by
  env vars** — never PowerShell, never a list of steps. `keygen`, `install`, `pair`, `arrive`
  and `secrets` exist for that, sharing `lib.sh`'s `connect_phone` and `hub_setup`/`hub_call`. All scripts source `scripts/lib.sh`, whose `load_env` falls back to the root
  `.env` by *parsing* it (it holds `$$`-escaped compose values, so never `source` it).
- **Git Bash gotchas** (each one bit): `lib.sh` exports `MSYS_NO_PATHCONV=1` for docker, so
  native `.exe`s (`curl`, `adb`, `gh`) get paths untranslated — pass them `native_path`
  (`cygpath -m`) output, and don't hand them `/dev/null` (curl `-o /dev/null` fails with exit 23).
  A `grep` with no match inside `$( … | … )` trips `set -e -o pipefail` and exits silently.

### Photos & video storage

`config.photosDir` derives from `path.dirname(config.dbPath) + "/photos"` so it shares the DB's
persistent volume with no extra mount. `logPhotosService` stores originals under `crypto.randomUUID()`
filenames plus a `sharp`-generated webp thumbnail (falls back to serving the original if `sharp` can't
decode the format, e.g. HEIC without libheif). multer uses `memoryStorage`.

Videos are supported alongside photos and appear inline with them in every view. **mp4 only**
(`video/mp4`) — the file is played back as-is (no transcoding) and mp4/H.264 is the only format that
plays everywhere; `.mov` / `.webm` are rejected at upload. The `<uuid>_thumb.webp` slot holds a
**poster frame** decoded by `ffmpeg` (`server/src/lib/videoPoster.ts`: `ffmpeg` → one PNG on stdout →
the same sharp recipe). If `ffmpeg` is missing or can't decode, a generated placeholder tile is
written instead — the thumbnail is always a real webp, so the SW offline cache and `<img>` grids keep
working. `LogPhotoDTO.kind` (`"photo" | "video"`) is derived from the stored MIME type on both ends;
no DB column was added.

- **ffmpeg is a runtime dependency.** The Docker image installs it (`apk add ffmpeg`). Local dev
  without it still works — uploads succeed with a placeholder poster. Override the binary with
  `FFMPEG_PATH`.
- The single MIME allow-list + size caps live in `shared/src/media.ts` (`MEDIA_ACCEPT_ATTR`,
  `mediaKindForMime`, `maxBytesForMime`) — imported by both the client forms and the server pipeline.
- Limits (enforced server-side): 10 photos-or-videos/log, 100/album; 10 MB/photo, 250 MB/video;
  per upload request ≤ 10 videos and ≤ ~900 MB combined (`rejectOversizeUpload` middleware pre-checks
  `Content-Length` before multer buffers, since `memoryStorage` holds the whole request in RAM).
- A photo/video filter is intentionally not implemented yet.

### Database (SQLite / better-sqlite3)

`db/client.ts` `createDb()` opens the DB in **WAL** journal mode. A fresh DB on a filesystem that
can't do WAL silently uses the rollback journal instead; but if there's an existing/contended
`-wal`, the WAL pragma throws `SQLITE_IOERR_SHMOPEN` and `createDb` rethrows it as a plain-English
error naming the likely cause.

**Only one process may hold `test-env/logger.db` at a time.** The local `docker-compose.yml`
bind-mounts `./test-env` into the container by design (the user's own testing DB). WAL's shared-memory
`-shm` file can't be coordinated between a Windows `better-sqlite3` process and the Linux container
over the Docker Desktop mount, so if anything else has that file open when `docker compose up` runs —
a `npm run dev:server`, or a stray leftover `node dist/index.js` from an earlier test — the container
crash-loops on `SQLITE_IOERR_SHMOPEN`. Stop every other process on that DB before starting the
container, and always kill background `node dist/index.js` / `docker` processes after testing.

### Migrations

`server/drizzle/*.sql` + `meta/` snapshots, generated by `npm run db:generate` (drizzle-kit, run from
repo root — paths in `drizzle.config.ts` are relative to root cwd). Applied by `runMigrations(dbPath)`
in `db/migrate.ts`, called at server startup and by `createTestDb()`. SQLite cannot alter a column's
nullability or a foreign key, so changing an existing column produces a `__new_<table>` recreate
migration (`CREATE __new_` → `INSERT…SELECT` → `DROP` → `RENAME` → re-`CREATE INDEX`). There is a
regression test for this in `server/src/db/migrate.test.ts`.

### Client

React Router v7 with nested `<Routes>` in `App.tsx` — every real route is wrapped in `ProtectedRoute`
+ `Layout` + `BottomNav`. TanStack Query v5; all hooks in `api/hooks.ts`. `api/client.ts`: `request()`
always sends `Content-Type: application/json` + `credentials: "include"`; `postForm()` omits the
content-type for multipart `FormData` uploads. Query keys in use: `["entity", id]`,
`["search", query]`, `["entity-notes", id]`, `["gallery"]` (a `useInfiniteQuery`, id-cursor paging),
`["auth-status"]`. Forms are hand-rolled `useState` — no form library.

Every write hook goes through `useRefreshingMutation`, which queues the outbox envelope and then
invalidates and syncs. Add a write by writing that one expression, not the five-line wiring.

**A form that holds a draft calls `useUnsavedChanges(dirty)`** (`lib/unsavedChanges.ts`). The app
moves onto a newly deployed build by reloading — at launch, and on each return to the foreground
(`sw/appUpdate.ts`, throttled to one `/api/health` check per 5 min) — and that reload waits while
any form is dirty, a field has focus or a mutation is in flight, offering a "tap to update" toast
instead. A new form that skips the hook can be reloaded away mid-edit. The plugin's own
reload-on-activate is routed through the same gate via `registerSW`'s `onNeedReload`.

Tailwind with `dark:` variants throughout; icons from `lucide-react`. The repeated class strings live
in `components/ui.tsx` (`FIELD_CLASS`, `CARD_CLASS`, the button/chip/action shapes, `SECTION_HEADING`,
`ROW_LINK`) — use them rather than pasting the string again. Reusable components: `Lightbox`
(full-screen image + caption slot), `PhotoGallery` (per-log grid + upload), `PhotoStream` (paged
gallery grid), `GalleryTabs` (the Photos/Albums switch), `PeopleTagInput`, `PersonLinks` (the
"with Ada, Zoe" line), `MediaThumb` (thumbnail + video badge), `SearchResults`, `AlbumSections`.

#### The client is mobile-first, and the type scale is not stock

The app is used as an installed PWA on a ~412×915 phone, so **the unprefixed base is the phone** and
`sm:`/`md:` scale *up*. Writing a desktop layout and hoping a breakpoint rescues the phone is how the
UI ended up unusable there once already.

**`tailwind.config.js` redefines `theme.extend.fontSize`, so `text-sm` is 16px, not 14.** Every step
is one notch above stock, and there is a real `2xs` (12px) at the bottom — reach for that rather than
an arbitrary `text-[10px]`. `text-sm` is the body size and is 16px deliberately: below 16px, mobile
browsers zoom the page when an input takes focus, so every field inheriting it fixes that for free.
Tune the ramp by editing those six numbers, not by sweeping class names across the codebase.

`screens` is **overridden, not extended** — `extend.screens` appends after `2xl`, which would let a
new `xs:` rule beat `sm:` at 640px. `xs` (390px) has one user, the gallery grid.

**Chrome heights are CSS variables** in `index.css`: `--header-h`, `--nav-h`, and `--content-h`, the
exact height a route gets between the sticky header and the fixed tab bar. `Layout`, `BottomNav` and
`ToastProvider` all derive from them — they used to each hardcode a number from the nav height, and
disagree. `Calendar` uses `--content-h` to be a two-pane screen whose grid never scrolls. Anything
pinned near the bottom must clear `var(--nav-h) + env(safe-area-inset-bottom)`, not sit at `bottom-0`.

`Layout` is a sticky header carrying Back and Settings; `BottomNav` is a five-tab bar
(`lib/tabs.ts`), which is why Albums lives inside Gallery instead. Safe-area insets are consumed in
`Layout`, `BottomNav`, `Login` and `Lightbox` — the app sets `viewport-fit=cover` and runs
standalone, so nothing pads them otherwise. **Playwright reports every inset as 0**, so safe-area
work can only be confirmed on a real device.

Tap targets are 44px. The only deliberate exception is `REMOVE_BUTTON_CLASS` at 36px: a 44px circle
does not fit inside a text pill. `tests/e2e/mobile-layout.spec.ts` enforces all of this — no horizontal
overflow, nothing stranded behind the tab bar, no control under 44px, and a calendar grid that keeps
one height across 4-, 5- and 6-row months.

**Media is online-only.** It has no offline queue, and a record created offline holds a temporary
negative id the photo routes reject. The add forms call `sync/resolveServerId.ts`, which flushes the
outbox and returns the real id, and disable the picker when offline rather than accepting files they
would drop. Do not attach media to an unresolved id.

### Tests

Vitest, in four suites. **shared** (`environment: node`): pure unit tests of the rules. **Server**
(`environment: node`): a real temp SQLite file per test via `createTestDb()` — no DB mocks; migrations
run for real. Route tests use `supertest` against `createApp()`, with a `fs.mkdtempSync` temp
`photosDir`. **Client** (`environment: jsdom`): `renderWithProviders()` wraps in QueryClient +
MemoryRouter + ToastProvider; the global `fetch` is stubbed with `vi.fn()` (no MSW). Test files are
colocated as `*.test.ts(x)`.

`tests/e2e/mobile-layout.spec.ts` is the layout net: it runs on the existing Pixel 7 project and, as a
by-product, writes a screenshot per route to `tests/e2e/.artifacts/screens/` (gitignored). That is the only
way to actually *see* a CSS change — the jsdom suite renders no styles.

**tests/parity/** is the fourth, and spans both workspaces at once. It seeds a real database, drains the
server's own change-feed into `buildSnapshot`, then asserts the server service and the offline client
query return identical output for every read path. It lives outside both workspaces because it
imports from both, with its own vitest config and `npm run typecheck:parity`. When you change a read
on either side, this is what proves the other still agrees — it found two real tie-break bugs on its
first run.

All three workspaces enforce coverage thresholds set just below what they currently reach, so a
regression fails `npm run test:coverage`.

**Two rules learned the hard way.** Write tests against user-visible outcomes, not transport: a test
naming a URL and a body type cannot survive a change of mechanism and gets deleted instead of
translated. And when refactoring, diff the test titles against your branch point and account for
every removal by name — a capability once lost its only test that way, and the code it protected was
removed a commit later with nothing left to fail:

```bash
git diff <branch-point>...HEAD -- '*.test.ts' '*.test.tsx' | grep "^-.*\bit("
```

### Visual verification

`.mcp.json` registers the **Playwright MCP** server (`@playwright/mcp`, headless + isolated). Use it to
drive the real running app for UI changes — start `npm run dev:server` + `npm run dev:client`, then
navigate to `http://localhost:5173`, screenshot, and check layout/responsive/dark-mode. jsdom tests
don't render CSS, so this is the only way to actually *see* a change.

- `.mcp.json` is read only at Claude Code startup — a session started before it existed won't have the
  `browser_*` tools until it's restarted (and the project MCP server is approved on first load).
- In the dev container the Chromium is **baked into the image** (`PLAYWRIGHT_BROWSERS_PATH=/ms-playwright`)
  — no `install-browser` step, no `cmd /c` shim. Native-Windows fallback: first use may need
  `npx @playwright/mcp install-browser chromium` (~115 MB into the OS Playwright cache).
- Screenshots/snapshots land in `.playwright-mcp/` (gitignored).
- **On the host, `:3000` is usually the user's own `docker compose` instance (`hub-app-1`, image
  `logger:local`) — do not stop it.** Inside the dev container `:3000` is free for `npm run dev:server`
  (VS Code auto-remaps the forward if the host's `:3000` is taken).
- For a throwaway live check without disturbing anything on `:3000`: build the client,
  `cp client/dist/* server/public/`, run `DB_PATH=<scratchpad>/x.db PORT=3001 node --import tsx src/index.ts`,
  drive Playwright at `:3001`, then kill it and remove `server/public/` + the scratch DB.

## Git workflow

**Every feature is developed on its own branch — never commit feature work directly to `main`.**

1. `git checkout -b <feature-name>` off `main`.
2. Commit the work on that branch.
3. `git push -u origin <feature-name>` — **the branch must be pushed to `origin`** (the user wants
   feature branches visible on GitHub, not local-only).
4. `git checkout main && git merge --no-ff <feature-name>` — always `--no-ff` so the branch shows as
   a "Merge branch '<feature-name>'" commit in history. Then `git push origin main`.
5. Delete the local branch (`git branch -d`). Ask before deleting the remote branch.

No pull requests — merge locally and push. Follow-up work (e.g. "add more tests for X") gets its own
branch too.

## Releases & deployment

`.github/workflows/` is the only CI. **`ci.yml`** runs build → lint → typechecks → `npm test` on
pushes to `main` and PRs. **`release.yml`** fires on a `v*.*.*` tag: the same checks, then it builds
and pushes `ghcr.io/ashav3dwookie/hub` (lowercase — GHCR demands it) tagged `X.Y.Z`, `X.Y` and
`latest`. `linux/amd64` only; `provenance`/`sbom` off so the package page shows a plain image.
Neither workflow runs Playwright — run `npm run test:e2e` locally.

`npm run release -- patch|minor|major|X.Y.Z` (`scripts/release.sh`) is the only way to cut one: it
bumps all four `package.json` files **and `package-lock.json`** to one explicit version — the Docker
builder runs `npm ci`, which aborts on a lockfile that disagrees — then commits, tags and pushes.
It refuses off `main`, on a dirty tree, or out of sync with origin.

The version is baked in via a `APP_VERSION` build arg: the **builder** stage exports it as
`VITE_APP_VERSION` for Vite, and the **runtime** stage re-declares it (`ARG` does not cross a
`FROM`) so `GET /api/health` returns `{status, version}`. `npm run docker:test` asserts that whole
chain, including that Vite really put it in the bundle.

**`AUTH_PASSWORD_HASH` must have every `$` doubled in a `.env` Compose reads** — Compose
interpolates `env_file` values too, so a raw bcrypt hash loses its salt and every login fails
silently. `deploy/.env.example` carries the escaping one-liner. `docs/deployment.md` is the guide.

### The four compose files

Each compose file reads the `.env` in its **own** folder, which is how the two env files stay
apart: the repo-root `.env` (`.env.example`) feeds the dev container and the repo's scripts, and
never reaches the server; `deploy/.env.example` is the server's, copied next to `compose.yml`
there. `docs/configuration.md` is the one reference for what each hub setting does. Don't
explain a setting again in an example file, point at it.

| File | Purpose |
| --- | --- |
| `docker-compose.yml` | Dev. Builds from source, bind-mounts `./test-env:/app/data`, `:3000`. Project `hub` (from the directory name), container `hub-app-1`. |
| `deploy/compose.yml` | **The server.** Pulls from GHCR, never builds. Named volume `hub-data`, `HOST_PORT` default **8090**. Project is also `hub` — locally always pass `-p hub-prod-test`. |
| `docker/auth/compose.yml` | Auth rig, nginx in front, `:3300`. |
| `docker/pwa/compose.yml` | PWA rig, nginx `:3200` + Chromium `:3210`. |

Host ports in use: 3000 (dev), 3099 (smoke test), 3100 (e2e), 3200/3210 (pwa rig), 3300 (auth rig),
5173 (Vite), 8090 (production).

## Repo notes

- **Layout:** `deploy/` is only what the home server runs, `docker/<rig>/` holds a local rig's
  compose file beside its nginx config, `tests/` holds the suites that span workspaces (`e2e/`,
  `parity/`), and `scripts/` the repo tooling. The README has the full table.
- `test-env/` (the seeded DB the dev container mounts) and `server/data/` (`npm run dev:server`'s
  default DB) are gitignored scratch dirs.
- `docker-compose.yml`'s `./test-env:/app/data` bind mount **is committed** — it is the dev
  arrangement. Production uses the `hub-data` named volume in `deploy/compose.yml`.
- `docs/design/photos.md` holds the original design brief for photos.
- `Future_features.md` is the user's private prompt-drafting file: untracked and gitignored. Don't
  read, edit or act on it. Planned work lives in the GitHub issue tracker.

## Build profile

Used by the build-feature pipeline (`~/.claude/skills/build-feature`).

- **Shell:** Git Bash on the host (Node 22 native), or the dev container. Not PowerShell. `npm run db:migrate` is broken natively (see Commands); tests and Docker apply migrations themselves.
- **Build/typecheck:** `npm run build` (shared → server → client); `npm run typecheck:parity`.
- **Check (must be green before any commit):** `npm run build && npm run lint && npm run typecheck:parity && npm run test:coverage && npm run test:parity`. That's all four suites, with coverage thresholds enforced.
- **One test file:** `cd server && npx vitest run <path-substring>` (or `client`, or `npx vitest run --root parity`).
- **Coverage:** per-workspace thresholds enforced by `npm run test:coverage`; never lower them.
- **Done steps per slice:** unit and route tests plus a **functional Playwright spec** (`npm run test:e2e`, port 3100, its own seeded DB) for any visible change. The parity suite for any read or synced-field change. A layer that talks to an external service needs its real integration run before it counts as done.
- **Costs money or touches shared infra (ask first):** `npm run voice:check` (Anthropic API); `npm run release` (publishes to GHCR → the NAS); anything on the NAS; `npm run companion:*` (drives the real phone).
- **Architecture rules reviewers check:** CLAUDE.md "Category configuration is the single source of truth", "Shared business rules", "DTO construction / the N+1 rule", "Server layering", "Voice commands & device tokens" (scopes), "Push notifications", "The hub's log", "Client" (mobile-first, `useRefreshingMutation`, `ui.tsx` classes), "Tests" (outcomes, not transport).
- **Git:** a multi-slice feature has one integration branch (`feat/<name>`) off main. Each slice is a sub-branch `feat/<name>-<n>` off it, merged back with `--no-ff` and pushed. Delete merged sub-branches locally and on origin. **Only the user merges the integration branch to main.**
- **Tracking:** GitHub issues on `AShav3dWookie/Hub`: an `epic` issue with native sub-issues. Close a slice's issue manually when its sub-branch merges, with a comment on what landed.
- **Processes to clean up:** never stop `hub-app-1` on :3000 (the user's). Kill any `node dist/index.js`, `serve.mjs` (:3100) or Playwright process a slice started; a stray process locks `test-env/logger.db`.
