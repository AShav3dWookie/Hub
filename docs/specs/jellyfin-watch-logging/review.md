# Jellyfin watch logging spec review

The plan is buildable and the slicing works. Four problems will break it as written. (1) In
Jellyfin, `UserDataSaveReason.PlaybackFinished` fires on **every** playback stop, not only on
completion. A plugin that filters on the reason alone would prompt for a film abandoned after 10
minutes. (2) `resolve` goes through `findOrCreateEntity`, which matches on title only, so the
Dune (1984) / Dune (2021) merge that the spec sets out to fix still happens. (3) The global
`express.json()` (100 kB) runs before any per-route parser, and its 413 comes out as a 500, which
the plugin's outbox would retry forever. (4) The contract doesn't yet define `eventKey` for
seasons, the retry rules per status code, or what stops a pruned row from being imported a second
time. All four can be fixed in the spec without changing any settled decision's intent.

## Findings

### F1 · kind: decision · must
**Spec:** Decisions table "Trigger"; Plugin › Components › `PlaybackWatcher`; settled decision 7
**Issue:** `SessionManager.OnPlaybackStopped` saves user data with `UserDataSaveReason.PlaybackFinished` after **every** stop, completed or not. Two more problems with filtering on the reason:
- `PlayCount` goes up at playback *start*, so it can't serve as a completion signal either.
- On a rewatch of an already-played film, stopping at 2% leaves `Played = true` and the position at 0, which looks the same as a completion.

The intent of the decision (only real playback counts, Mark played is ignored, rewatches count) is fine. The mechanism it names doesn't deliver it.
**Evidence:** https://github.com/jellyfin/jellyfin/blob/master/Emby.Server.Implementations/Session/SessionManager.cs. In `OnPlaybackStopped(User, BaseItem, long?, bool)`:
- `playedToCompletion = _userDataManager.UpdatePlayState(...)`, then `SaveUserData(..., UserDataSaveReason.PlaybackFinished, ...)` runs unconditionally.
- `OnPlaybackStart` does `data.PlayCount++`.
- The public `OnPlaybackStopped(PlaybackStopInfo)` raises `PlaybackStopped` with `PlaybackStopEventArgs { PlayedToCompletion, Users, Item, ... }`. A failed playback returns false, and a stop with no position counts as complete.

These are master sources. I couldn't pin a 12.3 tag, so `e2e/run.sh` must confirm them on 12.3 and 12.4.
**Proposal:** Change the hook to `ISessionManager.PlaybackStopped`. Act when `PlayedToCompletion` is true, for each tracked user in `args.Users`. Mark played never raises this event, so decision 7's intent holds.

If `UserDataSaved` has to stay, say so and use this filter instead: reason is `PlaybackFinished`, `UserData.Played` is true, `PlaybackPositionTicks` is 0, and `LastPlayedDate` is within about 60 s of now.

Either way, the handler only enqueues to the outbox and returns. It runs on Jellyfin's event path and must not wait on the hub.

### F2 · kind: reality · must
**Spec:** Decisions "Entity matching"; Service › resolve ("goes through `findOrCreateEntity`")
**Issue:** `findOrCreateEntity` ignores `releaseYear` and returns the first `(category, normalizedTitle)` row. Two cases break:
- Resolving "Dune (2021)" as **new**, when a "Dune" movie already exists, silently logs against the old entity.
- Resolving with an edited title does the same whenever that title already exists.

The offline client deduplicates the same way (`localMutations.ts:188`, `resolveNewEntity`), and so does the sync mutation path (`syncMutationsService.ts:219`). A year-aware rule therefore can't be added in the server alone without breaking the offline/server agreement.
**Evidence:** `server/src/services/entityService.ts:34-69`; `client/src/local/localMutations.ts:188-219`; CLAUDE.md "one row per unique (category, normalizedTitle)".
**Proposal:** Decide how a second same-title entity is told apart (see Q1), and write it into the resolve rules:
- "new" when the title clashes either produces a title disambiguated by year, or uses an explicit create path that skips title dedup.
- Add a test: "resolve as new with a clashing title never attaches to the existing entity."

### F3 · kind: reality · must
**Spec:** Contract ("raised JSON limit on this route only"); Routes
**Issue:**
- `app.use(express.json())` is mounted globally, ahead of every router, with body-parser's 100 kB default. A poster body over 100 kB is rejected with 413 before any route-level parser runs. A later `express.json({limit})` on the route would also be skipped, because `req._body` is already set.
- `createErrorHandler` maps any non-`AppError` to **500** and logs a stack. That covers both the 413 and malformed JSON, which body-parser reports as a 400 `SyntaxError`.
- The plugin would treat that 500 as transient and retry the same oversize event forever.
**Evidence:** `server/src/app.ts:61` (global `express.json()`); `node_modules/body-parser/lib/types/json.js:56` (102400 default) and `:106` (`if (req._body) next()`); `server/src/middleware/errorHandler.ts:13-34`.
**Proposal:**
- Mount `express.json({ limit })` for `/api/watches` *before* the global parser in `app.ts`.
- Teach `errorHandler` to pass through `err.status`/`err.type` from body-parser (413, 400).
- State the cap as a request-body size (base64 adds about 33%), e.g. 1 MB.
- Contract test: an oversize body gets a 413, not a 500.

### F4 · kind: gap · must
**Spec:** Data › `entity_external_ids` "unique on (provider, external_id)"
**Issue:** TMDB movie and TV ids are separate number sequences: `/movie/1399` and `/tv/1399` are different titles. With the key as written, a movie and a show can collide. The spec also doesn't say what happens when the user resolves a watch to entity B while that id is already mapped to entity A. A plain insert would hit the unique constraint and return a 500.
**Evidence:** The TMDB id namespaces are from memory (TMDB API v3 has separate `/movie/{id}` and `/tv/{id}`); not re-checked in this session.
**Proposal:** Make the key unique on `(category, provider, external_id)`, or use provider values `tmdb_movie` / `tmdb_tv`. Define a remap rule: the user's choice wins, so move the mapping to B, and write that to `server_logs`. Test both cases.

### F5 · kind: gap · must
**Spec:** Data › "Resolved rows and their posters are pruned after 30 days"; `HistoryImport`
**Issue:** Idempotency depends on `event_key` still being in the table. After a row is pruned:
- running **Import history** again (or a late outbox retry) recreates every watch that was logged or discarded more than 30 days ago;
- for logged ones, bulk "log unrated" then writes duplicate logs.
**Proposal:** Prune only the poster file and its column. Keep the row, or a slim `(event_key, status)` tombstone, indefinitely: it is a few bytes per film. Add a test: "a re-sent eventKey whose row was resolved 31 days ago is a 200 and creates nothing." Also say what runs the prune (the receive path, or the notification tick). Today only `index.ts` owns a timer.

### F6 · kind: contract · must
**Spec:** Contract › `eventKey`; `HistoryImport`
**Issue:** Only the movie key is given. Missing:
- the `tv_season` key;
- what `playedAtUtc` is (`UserData.LastPlayedDate`?) and its precision. DateTime ticks and ISO seconds give different keys.
- whether a live event and an import of the same watch produce the **same** key.

If they don't, importing history after the plugin has been running creates duplicates.
**Proposal:** Define the keys in `docs/jellyfin.md`:
- `movie:<jfUserId>:<itemId>:<LastPlayedDate as UTC ISO, truncated to seconds>`
- `tv_season:<jfUserId>:<seasonId>:<finale episode LastPlayedDate>`

`HistoryImport` must build keys with the same function as the live path. Unit-test that equality in the plugin, and test on the hub that a live event followed by an import of it gives 201 then 200.

### F7 · kind: contract · must
**Spec:** Contract; Plugin › `HubClient` + `Outbox`
**Issue:** The contract defines 201 and 200 only. These are open:
- which statuses the outbox retries, and which park or drop an event (400, 401 revoked token, 403 wrong scope, 413, 5xx, network);
- whether one bad event blocks the queue;
- the response body on 201/200 (the id?);
- versioning;
- concurrency. If `receive` awaits sharp before inserting, two concurrent posts with one key both pass the existence check, and the second insert's UNIQUE error becomes a 500. Express 4 also needs `.catch(next)` on an async handler.

`PUT /progress` is upserted "per series and season" but carries only `seriesTitle`, with no series id or user.
**Proposal:**
- Define a status table:
  - 2xx: done.
  - 5xx and network errors: back off and retry.
  - 413: resend once without the poster.
  - 400: park as dead-letter and show it.
  - 401/403: pause the whole queue and show "token rejected".
- Respond `{ id, status }` for both 201 and 200.
- In `receive`, insert-or-ignore on `event_key` first, and process the poster only for a new row.
- Versioning: the hub ignores unknown fields (no `.strict()`), changes are additive only, and a breaking change gets a new path. The plugin sends `User-Agent: jellyfin-hub-logger/<ver>`.
- Key progress on `jellyfin.seriesId` + season + user, not on the title.

### F8 · kind: testability · should
**Spec:** Verification › `e2e/run.sh` "stopped at about 95%"; Real integration "short film", "short season"
**Issue:** `UpdatePlayState` marks any item shorter than `MinResumeDurationSeconds` (default 300 s, from memory) as played to completion at almost any stop position. The cast-overlay e2e library uses a 120 s `sample.webm`. In that library, a test that stops at 95% passes even if the plugin is wrong, and no stop position can show "abandoned midway sends nothing". The same applies to a real "short" episode under 5 minutes.
**Evidence:** https://github.com/jellyfin/jellyfin/blob/master/Emby.Server.Implementations/Library/UserDataManager.cs (`if (durationSeconds < _config.Configuration.MinResumeDurationSeconds)` sets `Played = playedToCompletion = true`); `jellyfin-cast-overlay/e2e/run.sh` (`-t 120`).
**Proposal:**
- Either generate media of at least 6 minutes, or set `MinResumeDurationSeconds` to 0 in the e2e `system.xml`.
- Add the asserts "stop at 50% sends nothing" and "rewatch of a played film stopped at 3% sends nothing".
- Real run: use media longer than 5 minutes.

### F9 · kind: gap · should
**Spec:** Routes ("a `jellyfin` token is refused everywhere else"); Verification › token scopes
**Issue:** `requireAuth` ignores the `Authorization` header and passes everything when `AUTH_ENABLED=false`, which is the default in tests. So a jellyfin token on `/api/entities` gets through, and the test as worded would fail. The same holds for the session-only inbox and resolve routes under `/api/watches`: a router-level `requireDeviceOrSession(db,"jellyfin")` would let the plugin's token resolve watches.

Separately, the 403 message in `deviceAuth.ts:43` only knows about the `logs` and `device` scopes. Production has `AUTH_ENABLED=true` (`deploy/compose.yml:51`), so it is safe there.
**Evidence:** `server/src/middleware/auth.ts:8-18`; `server/src/middleware/deviceAuth.ts:22-55`; `server/src/app.ts:113-118`.
**Proposal:**
- Guard each route individually inside `routes/watches.ts`: the intake routes take the jellyfin scope; the inbox and resolve routes take `requireAuth`, plus a check that refuses any bearer token.
- Reword the test as "with auth on, a jellyfin token is 401/403 off intake". Optionally add a global guard: a bearer token on a session-only route is a 403.
- Make the 403 text come from the scope.

### F10 · kind: gap · should
**Spec:** Push; Service › resolve and discard
**Issue:** The event-driven send leaves these unspecified:
- whether the 201 waits on the push service (a slow FCM response then times out the plugin, which retries);
- the notification `tag` (a shared tag lets the second film's notification replace the first);
- the TTL;
- whether a 200 duplicate re-sends;
- what happens when no device accepts.

The state machine is also open: what Log, Discard or a second tap does on a watch that is no longer `pending`. The SW action and the rate screen can race.
**Proposal:**
- Store the watch, respond, then send without awaiting it. Log the result under the `watches` source. Never re-send on a 200, and don't retry; the inbox is the backstop.
- Use `tag: watch:<id>` and a TTL of about 24 h.
- `pending` moves to `logged` or `discarded` only. Any other transition returns 409, and the SW opens `/watches/:id` on any non-2xx, as `todoActions` does.
- Test each of those.

### F11 · kind: testability · should
**Spec:** Client › Settings → Devices "last report time and outbox health (from `lastUsedAt`)"; Extras "plugin health"
**Issue:** The hub can't learn the plugin's queued count or last error from `lastUsedAt`. `lastUsedAt` is also bumped by `ping` (Test connection) and stamped at most once a minute, so it isn't the "last report" either. As written, nothing here can be tested.
**Evidence:** `server/src/services/deviceTokensService.ts:49-67`.
**Proposal:** Pick one (Q4). If the plugin reports: it sends `outboxQueued` and `lastError` on a periodic `ping`, and the hub stores the latest value per token. "Last watch received" comes from `max(pending_watches.created_at)`.

### F12 · kind: gap · should
**Spec:** Service › resolve "Movie date: the local day…"; "TV date: the year"
**Issue:**
- The zone isn't named.
- "The year" isn't in the stored format: year-granularity logs are stored as `YYYY-01-01` (`LogAddForm.tsx:77`, `voice/createLog.ts:100`).
- A season finished at 00:30 local time on 1 January has a UTC year one less.
- It isn't said whether `watchedAt` must carry `Z` or an offset.
**Proposal:**
- Date = `localTime(new Date(watchedAt), config.notifyTimezone).dateISO`. For TV, its year + `-01-01`.
- Validate `watchedAt` with zod's ISO datetime check, offset required.
- Add tests at local midnight in both BST and GMT, and at New Year.

### F13 · kind: gap · should
**Spec:** `HistoryImport`; inbox backfill section
**Issue:**
- The import sends every played film. Jellyfin can't tell manually-marked items apart, and those include films the user already logged by hand in the hub. Bulk "log unrated" then duplicates those logs.
- A film watched three times imports once, at its last date. That isn't stated.
**Proposal:**
- Flag a backfill watch whose matched entity already has a log. Bulk "log unrated" skips flagged rows unless they're chosen explicitly. See Q3.
- Document that the import yields one event per item.

### F14 · kind: testability · should
**Spec:** Verification › Real integration; Risks
**Issue:**
- The Verification section still speaks of "layer 1 / layer 2" ("Repeat with a short season for layer 2"; "a layer isn't done without it"). That conflicts with the four agreed slices, where TV is slice 4 and the NAS run is only in slice 4. A test writer can't tell whether slices 1–3 need a NAS run.
- "Risks to confirm early in layer 1" includes Jellyfin → hub reachability, which is a plugin/NAS concern, not slice 1.
- Slice 1 is large (scope, 2 tables, intake, matching, resolve, bulk, push, posters, health, contract doc, contract test), but it is cohesive. Leaving it as one slice is fine if the review stage gets more time.
**Proposal:**
- Re-key Verification to slices: 1–3 are done with automated tests only, and slice 4 is the NAS run.
- Move each risk to the slice that owns it: action count and image to 1, reachability to 2 or 4.

### F15 · kind: improvement · could
**Spec:** `WatchEventBuilder` "downscaled primary image"; slice 1 "poster storage (sharp → webp)"
**Issue:**
- Scaling twice (plugin and hub) costs effort for nothing.
- If a poster is stored as `<uuid>_thumb.webp` in `photosDir`, the SW caches it **forever** (`CacheFirst`, no expiry), even after the hub prunes it.
- `ItemImageInfo.Path` can be a remote URL rather than a file (from memory).
**Evidence:** `client/src/sw/sw.ts:46-49`.
**Proposal:**
- The plugin resizes via Jellyfin's own `IImageProcessor` (DI, `MediaBrowser.Controller.Drawing`; from memory) to about 600 px JPEG, which is around 100 kB. Otherwise it sends no poster. It never bundles an image library.
- The hub converts with sharp and stores under a name that doesn't end in `_thumb.webp`, served behind `requireAuth`.

### F16 · kind: fit · could
**Spec:** Data › `logs.season`, `pending_watches`; Service "a new `watches` source"
**Issue:** Small omissions a test writer will hit:
- `create_log` takes structured zod input (`server/src/voice/createLog.ts:33-75`). "Season 3" needs a `season` field there, plus phrase-table lines, not only a `rules.md` line.
- `pending_watches.entity_id` has no FK rule. A suggested entity can be deleted (`voiceUndoService.ts:43`).
- `watches` must be added to `SERVER_LOG_SOURCES` (`shared/src/serverLogs.ts:10`).
- The `hasTime` commit (823b73e) also touched `calendarService`, `upcomingEventsService`, `syncService.ts:299`, `local/queries.ts` (3 places) and the e2e write helpers. Use it as the checklist for `season`.
**Proposal:** Add these as bullets under Data and Service.

### F17 · kind: fit · could
**Spec:** Plugin › Scaffold; Verification › `e2e/contract.sh`
**Issue:**
- The NAS runs the floating `jellyfin/jellyfin` tag (`nas/stacks/tunarr/docker-compose.yml:6`), so the server can move to a new Jellyfin version the plugin was never tested on.
- `e2e/contract.sh` builds `../hub`, which exists only on this PC, so the plugin's GitHub release workflow can't run it.
**Proposal:**
- State the plugin's `targetAbi` (12.3.0.0) and that the NAS image gets pinned before install (ask first, per `nas/CLAUDE.md`).
- Mark `contract.sh` as local-only, like `companion:contract`.

## Questions for the user

### Q1 How should the hub tell apart two films with the same title (Dune 1984 / 2021)?
- **A:** Keep one entity per title. On a clash, "new" creates "Dune (2021)" as the title.
- **B:** Allow duplicate titles with the year as the tiebreak. This changes `findOrCreateEntity`, the offline `resolveNewEntity`, sync mutations and parity.
- **C:** Defer it. Jellyfin watches attach to the existing title, and the rate screen shows that.

**Recommendation:** A. It fits the current model and needs no change to sync or offline, and B can follow later as its own feature.

### Q2 Two tracked Jellyfin users finish the same film at the same time. One prompt or two?
- **A:** Two prompts and two logs (as the spec reads now).
- **B:** Merge events for the same item within a few hours into one watch.
- **C:** Track only one user.

**Recommendation:** C, if only one person's history goes into the hub. It removes the case entirely.

### Q3 What should Import history do with films already logged by hand?
- **A:** Import everything and flag the ones that already have a log; bulk actions skip flagged rows.
- **B:** Don't import items whose matched entity has any log.
- **C:** Import only after a cutoff date.

**Recommendation:** A. Nothing is lost, and the bulk action stays safe.

### Q4 What does "plugin health" show?
- **A:** Hub-side only: the token's last-seen time and the last watch received.
- **B:** The plugin also reports its outbox queued count and last error on a periodic ping.

**Recommendation:** B. A stuck outbox is the failure that would otherwise go unnoticed.

## Checked and fine

- Two notification actions: Chromium's `kNotificationMaxActions = 2` (`notification_constants.h`), so "Log, no rating" and "Don't log" both show on Android.
- The notification `image` is fetched with cookies. Blink's `ResourceRequest` defaults to `CredentialsMode::kInclude` (`resource_request.cc:126`), and `NotificationResourcesLoader` doesn't override it. A failed load (expired Authelia session) gives an empty bitmap and the notification still shows, so "fall back to no image" happens automatically.
- `requireDeviceOrSession(db, scope)` already takes a scope; adding `jellyfin` to `DEVICE_TOKEN_SCOPES` is enough for the guard (`deviceAuth.ts:22`).
- `device_tokens.scope` is a plain text column, so the new scope needs no migration.
- `createLog` with `entityId` covers "log against the suggested or another entity" without hand-building a `LogDTO`.
- `localClock.localTime` exists and gives the local date for any zone.
- `sendToDevices` and `PushSender` can be reused for an event send. The production sender is built in `index.ts` and passed to `createApp`, so the watches router can share it the same way the notifications router does.
- SW action tests: the to-do actions are tested in `client/src/sw/sw.test.ts:120-215`, so that pattern exists to mirror.
- The `idParam` and thin-route conventions exist (`lib/params.ts`).
- Production hub has `AUTH_ENABLED=true` and LAN port 8090 (`deploy/compose.yml:35,51`).
- The scaffold is realistic. `jellyfin-cast-overlay` has `.slnx`, `Directory.Build.props` (`JellyfinVersion` 12.3.0), Docker `scripts/dotnet.sh`, `e2e/run.sh` with pinned 12.3/12.4 tags, xunit+Moq tests, and `IPluginServiceRegistrator.AddHostedService` (`PluginServiceRegistrator.cs`).
- `UserDataSaved` is raised after the DB commit, with `Keys`, `UserData`, `SaveReason`, `UserId` and `Item` (UserDataManager.cs). This only matters if F1 keeps that hook.
- A season query for non-virtual episodes (`InternalItemsQuery { ParentId, IncludeItemTypes = Episode, IsVirtualItem = false }`) plus per-user `GetUserData().Played` is the usual approach. This is from memory; I didn't re-check it against 12.x.
- `/api/watches` needs no nginx change: the plugin calls the LAN port directly.

## Sources

- Jellyfin SessionManager: https://github.com/jellyfin/jellyfin/blob/master/Emby.Server.Implementations/Session/SessionManager.cs
- Jellyfin UserDataManager: https://github.com/jellyfin/jellyfin/blob/master/Emby.Server.Implementations/Library/UserDataManager.cs
- Chromium notification resource loader: https://github.com/chromium/chromium/blob/main/third_party/blink/renderer/modules/notifications/notification_resources_loader.cc
- Chromium ResourceRequest default credentials: https://github.com/chromium/chromium/blob/main/third_party/blink/renderer/platform/loader/fetch/resource_request.cc
- Chromium max actions: https://github.com/chromium/chromium/blob/main/third_party/blink/public/common/notifications/notification_constants.h
- MDN `Notification.maxActions`: https://developer.mozilla.org/en-US/docs/Web/API/Notification/maxActions
- Chrome notification actions (2 per notification): https://developer.chrome.com/blog/notification-actions
- body-parser 1.20 JSON limit: `hub/node_modules/body-parser/lib/types/json.js` (v1.20.9)
- From memory, not re-checked here: the TMDB movie/TV id namespaces, the `MinResumeDurationSeconds` default of 300, `IImageProcessor`, and `ItemImageInfo.Path` sometimes being remote.

## Decisions (2026-12-16, provisional)

**Made by Claude while the user was away, on the user's instruction to "get as far as you can".**
Each one took the review's recommendation and none reopens a settled decision's intent. The user
can overturn any of them; the spec marks every change it caused with *(review …)*.

**Accepted findings:** all of them, F1–F17.
- F1 changes the *mechanism* of settled decision 7 (`PlaybackStopped` + `PlayedToCompletion`
  instead of `UserDataSaveReason.PlaybackFinished`), not its intent.
- F15: the poster is served from `GET /api/watches/:id/poster`, not `/api/photos`, so the SW's
  forever-cache never holds it.
- F17: pinning the NAS Jellyfin image is a slice 4 step that needs the user's go-ahead.

**Answers to the questions:**
- **Q1 → A.** One entity per title. A new film whose title clashes is created as "Dune (2021)".
- **Q2 → C.** One tracked Jellyfin user. This narrows settled decision 5 ("tracked user(s)") to
  one user; the reason is that only one person's history goes into the hub.
- **Q3 → A.** Import everything and flag what already has a log; bulk log skips flagged rows.
- **Q4 → B.** The plugin reports its outbox (queued, dead letters, last error) on a periodic
  `POST /api/watches/ping`. Ping is now a POST because it carries a body.
