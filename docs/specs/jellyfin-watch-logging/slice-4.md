# Jellyfin watch logging slice 4: TV seasons + real run

**Repos:** hub and jellyfin-hub-logger (the plugin)
**Branches:** hub `feat/jellyfin-4` (off `feat/jellyfin`); plugin `feat/jellyfin-4` (off `feat/jellyfin`)
**B:** hub `3737fd6`; plugin `0b4a39c`

## Goal

TV seasons, end to end, then the real run on the TV.

- **Hub: a TV log's season.** `logs.season` and `CATEGORY_FIELDS.hasSeason` go all the way through,
  following the 823b73e `hasTime` commit as the checklist:
  - shared config and DTOs, server create/update, sync both ways, the offline replica, parity;
  - the TV add/edit form's Season field, and "S3" in the entity's history;
  - voice `create_log`;
  - the e2e write helpers.
- **Hub: seasons from Jellyfin.**
  - `tv_season` intake (needs `season` and `jellyfin.seriesId`), with "already logged" per season,
    the push "Finished Severance S2. Rate it?", resolve dated `YYYY-01-01`, and resolve-as-new
    under the series title.
  - `watch_progress` with `PUT /api/watches/progress` and the inbox's "In progress" strip.
  - Season display on the inbox and the rate screen; TV "Change…" searches shows.
- **Plugin.**
  - `SeasonCompletion` and `ProgressReporter`.
  - Seasons on the live path and in `HistoryImport`, through one key function, `EventKeys.Season`.
  - Progress through the outbox (latest wins) and `HubClient`'s PUT.
  - The season e2e cases and the contract cases.
- **The real run** (AC4.15) is a user checklist, gated on OP-10. No test depends on it.

## Acceptance criteria

AC4.1–AC4.15, as in `plan.md` § 3, "Slice 4". Hub tests are Vitest unless marked. "Fail" means
failing now against the stubs; "guard" means passing now and must stay passing.

### Hub

| AC | What the tests pin | Tests |
|---|---|---|
| 4.1 | only TV has `hasSeason`. Create TV with season 3: returned, on the entity page, from GET log. No season gives null. An update changes it, `null` clears it, and leaving it out keeps it. Other categories get null on create and update. An existing TV entity is kept. Seasons 0, -1, 1.5 and `"3"` are a 400 that creates nothing; an update with 0 is a 400 that changes nothing | 12 (10 fail, 2 guard) |
| 4.2 | the change feed carries it (null without). An offline create via `/api/sync/mutations` keeps it, an offline edit without it keeps it, one with 3 changes it, and season 0 is refused and changes nothing. The replica reads it, with an old row as null. A local create shows and queues it; a local edit keeps, changes or clears it, and folded envelopes merge. Parity: a show with one log with a season and one without reads identically | 9 (all fail) |
| 4.3 | TV add form: an optional field labelled `Season…`, empty to start; 3 is queued as `season: 3`, and blank sends none. No other category has it. History shows "S3" and no S-number without one. The edit form is prefilled, saves 4, and clearing it saves `null`. A movie edit has no field and sends no `season` key | 8 (4 fail, 4 guard) |
| 4.4 | voice: TV season 3 is stored; TV without a season gives null; a movie's season isn't stored. `rules.md` mentions seasons and the `create_log` JSON schema has `season`. The phrase table (`server/src/scripts/voiceCheck.ts`) has a `category: "tv"` line with `season: <n>` | 5 (3 fail, 2 guard) |
| 4.5 | `tv_season` is a 201 that waits with its season and episode count; a repeat is a 200. Missing or null `season`, season 0 or 1.5, missing or null `seriesId`, or no `jellyfin` object, is a 400; a movie still needs neither. Push "Finished Severance S2. Rate it?" with url/tag/watchId; a backfill sends no push. The suggestion is a TV title, never a film of that name; only a film of that name gives "new". Ids saved by a resolve suggest that show next time; a film's id never matches a season. `alreadyLogged` only when the show has a log **with that season**. Contract: the season example gives 201 then 200, and `{error, details}` 400s for null season or seriesId | 21 (7 fail, 14 guard) |
| 4.6 | resolving logs TV with the season on the suggested show, dated `2026-12-31T23:30Z` → `2026-01-01`, `2026-12-31T23:30-01:00` → `2027-01-01`, July → `2026-01-01`. Resolve-as-new creates "Severance" with no year, even beside the film "Severance". With the show already there it never makes "Severance (2022)" (open point 1). An edited title is used; against a film it's a 400 that changes nothing. The route resolve gives season 2, `2026-01-01`, category tv | 9 (4 fail, 5 guard) |
| 4.7 | `recordProgress` and the route: shown in `inProgress`, newest first, one row per series id + season. A later report replaces it, even under another title; the same title with another id is a separate row; an older `updatedAt` is ignored. `watched` 0, equal to total or over it removes the row; a `tv_season` intake removes only that season's row. Route: 204 with an empty body; an older report is still a 204; 9 invalid bodies are 400; unknown fields are ignored; the inbox still 403s a bearer token. Contract: example 204; the status table (400, 413 for a 1.1 MB title, 403 another scope, 401 revoked); no token 401. The doc check pins the season example, the PUT section and `Response **204**`, and no "not available yet" or "accepts `"movie"` only" | 27 (25 fail, 2 guard) |
| 4.8 | inbox: a region "In progress" with "Andor S1 · 3 of 12" and "Severance S2 · 4 of 10", in the hub's order; no strip when empty. A TV row's link shows "S2"; a film row has no S-number. Rate screen: the h1 shows Severance and "S2" is on the page; Change… (textbox `Search…`) offers the TV "Severance (US)", not the film "Severance Film"; Log without rating resolves `{ rating: null, target: { type: "entity", entityId } }` | 5 (4 fail, 1 guard) |
| 3.4 follow-up | the slice 3 cosmetic note: a handled watch opened from cache offline doesn't say "…picked is kept" (`WatchRate.season.test.tsx`) | 1 (fail) |
| 4.14 | Playwright `tv-season.spec.ts`: an online TV log with season 2 shows S2, and the feed has 2. An offline one with season 3 queues it, shows S3 and reaches the hub with it, with the replica clean. A `tv_season` posted with a minted Jellyfin token shows S2 in the inbox; 3 stars + Log gives a tv entity with `[{ season: 2, date: "2026-01-01", rating: 3 }]`, shown as S2 | 3 Playwright (all fail) |

**Hub totals: 97 Vitest (67 fail, 30 guard) and 3 Playwright (all fail).**

- Server: 77 (52 fail, 25 guard). Client: 18 (13 fail, 5 guard). Shared: 1 fail. Parity: 1 fail
  (the other 65 pass).
- Every failure is "not implemented" (`recordProgress`), a 404 (no PUT route), a 400
  (`tv_season` refused today), `season` null (the `toLogDTO` placeholders), a missing
  label/region/text, or the doc's wording.
- No existing hub test fails.

### Plugin

| AC | What the tests pin | Tests |
|---|---|---|
| 4.9 | `SeasonCompletion`, per test: complete with series, counts and latest play; incomplete counting what's played; a started-not-played episode doesn't count; latest play is the latest `LastPlayedDate`, not the finale's; a virtual episode is neither counted nor needed; only virtual episodes is never complete; only the given user's plays; another season's episodes don't count; season 0 gives null by episode and by season; a rewatch completes again with the new date; a season not in the library gives null; by season = by episode | 12 fail |
| 4.10 | `EventKeys.Season` (format, truncation, local→UTC, lowercase N). `ForSeason`: every field, the key and `watchedAt` from the one function, backfill passed through, nulls for missing metadata, and the golden `watch-event.tv_season.json` (= the hub's `SEASON_CONTRACT_EXAMPLE`). Live path: finishing the last episode queues one `tv_season` with all fields; out-of-order plays key by the latest play; a virtual episode doesn't hold it back or count; a rewatch queues a second event under a new key; live and import agree but for `backfill` | 15 fail |
| 4.10 guards | an episode that doesn't finish its season queues no `tv_season`; a film still queues its movie event and no progress; another user, or a part-way stop, queues nothing; an episode whose season isn't in the library queues nothing (renamed from "until slice 4") | 5 guard |
| 4.11 | `ProgressReporter`: the fields, specials or an unnumbered season never sent, the golden `watch-progress.json` (= `PROGRESS_CONTRACT_EXAMPLE`) PUT to `/api/watches/progress`. `HubClient.PutProgressAsync`: headers, URL with or without a slash or path base, 204 = Done, the status table (400/401/403/413/5xx/404), the hub's 400 error passed on, network error transient without the token, unconfigured sends nothing. `Outbox.EnqueueProgress`: counted, sent, gone on 204; latest wins per series + season; other seasons and series kept apart; in order with watches; 400 → dead letter titled with the series; 401/403 pause until Resume; 5xx keeps its place and backs off; survives a restart; latest wins across a restart; not resent after a restart. Live: each finished episode reports watched/total | 31 fail |
| 4.11 guard | finishing every special queues no event and no progress | 1 guard |
| 4.12 | a fully played season gives one backfill `tv_season`, keyed and dated by its latest play; one per fully played season and none for a part-played one; a virtual episode doesn't block it or count; films and seasons together, and a rerun gives `(0, 2)` | 4 fail (+ 3 joint above) |
| 4.12 guards | specials never imported; only the tracked user's; an episode whose season isn't in the library (renamed) | 3 guard |
| 4.13 | `HubContractTests` (skip unless `e2e/contract.sh`): a season through the outbox becomes a pending `tv_season` watch (season 2, 10 episodes) and a repeat is a 200; no `seriesId` → 400 dead letter; progress: direct 204, then through the outbox it shows in `inProgress` with season/watched/total; a finished season clears its progress row. Playwright `e2e/tests/season.spec.ts`: episode 1 at 95% gives progress 1 of 2 (bearer, User-Agent, 204) and no `tv_season`; the finale at 95% gives exactly one `tv_season` keyed by the finale's `LastPlayedDate`; the finale at 50% gives none; episodes marked played by hand send nothing; History import queues the played season as one backfill `tv_season` | 4 contract + 5 Playwright |
| — | test support: Jellyfin's own `Episode.Season` / `Season.Series` resolve through `FakeLibrary` | 1 guard |

**Plugin totals: 72 new or renamed xunit tests (62 fail, 10 guard), 4 contract tests (skipped by
default) and 5 Playwright specs.**

- Release build: 0 warnings, 0 errors.
- Full run: 231 tests; 159 pass, 62 fail, 10 skip. The skips are the 6 old contract tests and the
  4 new ones.
- Most failures are `NotImplementedException` from a stub. The rest are assertions in the watcher
  and import tests: the watcher's catch-all swallows the stub's exception, and the import doesn't
  look at seasons yet.
- No existing plugin test fails.

### AC4.15: the real run

This is the user checklist under **Done steps**. It's gated on OP-10, and no test depends on it.

## Frozen tests

T hub = c29de31, T plugin = 1694594 (revised for R1; was 9d224f8).

The implementer may not edit these.

**Hub** (`c:\Users\Aaron\git\hub`):

- `shared/src/categories.season.test.ts`
- `server/src/routes/logs.season.test.ts`
- `server/src/routes/sync.season.test.ts`
- `server/src/routes/watches.season.test.ts`
- `server/src/routes/watches.contract.season.test.ts`
- `server/src/services/watchService.season.test.ts`
- `server/src/voice/createLog.season.test.ts`
- `server/src/testUtils/watchFixtures.ts`: `SEASON_CONTRACT_EXAMPLE`, `PROGRESS_CONTRACT_EXAMPLE`,
  `seasonEvent()` and `progressReport()` are new; the rest is unchanged.
- `client/src/local/season.test.ts`
- `client/src/routes/LogAddForm.season.test.tsx`
- `client/src/routes/EntityDetail.season.test.tsx`
- `client/src/routes/Watches.season.test.tsx`
- `client/src/routes/WatchRate.season.test.tsx`
- `client/src/test/watchFixtures.ts`: `fakeWatchHub(watches, health?, progress = [])` and
  `FakeWatchHub.progress`.
- `tests/parity/reads.test.ts`: only the new AC4.2 test.
- `tests/parity/helpers/fixture.ts`: Severance's log now has `season: 2`, and a second Severance log
  has none.
- `tests/e2e/tv-season.spec.ts`
- `tests/e2e/helpers/writes.ts`: `FeedRow.season`, `LogFields.season` and the Season fill in
  `addLog`.
- Existing tests that only gained `season: null` in a `LogDTO` literal, frozen as changed:
  - `shared/src/rules/{personStats,search}.test.ts`
  - `client/src/components/LogPicker.test.tsx`
  - `client/src/routes/{AlbumDetail,EntityDetail,Search}.test.tsx`

**Plugin** (`c:\Users\Aaron\git\jellyfin-hub-logger`):

- `tests/Jellyfin.Plugin.HubLogger.Tests/SeasonCompletionTests.cs`
- `tests/Jellyfin.Plugin.HubLogger.Tests/SeasonEventTests.cs`
- `tests/Jellyfin.Plugin.HubLogger.Tests/PlaybackWatcherSeasonTests.cs`
- `tests/Jellyfin.Plugin.HubLogger.Tests/ProgressReporterTests.cs`
- `tests/Jellyfin.Plugin.HubLogger.Tests/HubClientProgressTests.cs`
- `tests/Jellyfin.Plugin.HubLogger.Tests/OutboxProgressTests.cs`
- `tests/Jellyfin.Plugin.HubLogger.Tests/HistoryImportSeasonTests.cs`
- `tests/Jellyfin.Plugin.HubLogger.Tests/FlatLayoutSeasonTests.cs` (review R1): a show with no
  season folders.
- `tests/Jellyfin.Plugin.HubLogger.Tests/Contract/HubContractTests.cs`: the four AC4.13 tests and
  their helpers are added.
- `tests/Jellyfin.Plugin.HubLogger.Tests/PlaybackWatcherTests.cs` and `HistoryImportTests.cs`:
  - the constructor call gains `SeasonCompletion` and `ProgressReporter`;
  - the two "(until slice 4)" tests are renamed, and the watcher's also asserts no progress.
- `tests/Jellyfin.Plugin.HubLogger.Tests/Fixtures/watch-event.tv_season.json` and
  `watch-progress.json`: the goldens, equal to the hub constants.
- `tests/Jellyfin.Plugin.HubLogger.Tests/Support/`:
  - `FakeLibrary.cs` is new. Review R1 added `inSeasonFolder` to `AddEpisode`/`AddEpisodes`, and
    `AncestorIds` now follows the folder chain only, as Jellyfin does;
  - `FakeHubClient.cs` gains `PutProgressAsync`, `Progress`, `Calls`, `ThenProgress` and
    `ProgressFallback`;
  - `RecordingOutbox.cs` gains `EnqueueProgress` and `Progress`;
  - `TestData.cs` gains `GoldenSeriesId`, `GoldenSeasonId`, `GoldenSeries()` and `GoldenSeason()`.
- `e2e/tests/season.spec.ts`, including the review R1 case for the show with no season folder.
- `e2e/tests/lib/jellyfin.ts`: `E2EState` gains `seriesId`, `seriesTitle`, `seasonId` and
  `episodeIds`, and (review R1) `flatSeriesId`, `flatSeriesTitle`, `flatSeasonId` and
  `flatEpisodeIds`.
- `e2e/tests/lib/stubHub.ts`: `progressPuts()`.

## Stubs

### Hub

Typed stubs, not wired in.

- `shared/src/categories.ts`: `CategoryFieldsConfig.hasSeason`, documented. It is `false` for
  **every** category, TV included (that's the stub). Set it true for TV.
- `shared/src/types.ts`:
  - `LogDTO.season: number | null` is required.
  - `CreateLogRequest.season?` and `UpdateLogRequest.season?`. Absent keeps the season, as with
    `time`.
- `shared/src/sync.ts`: `LogSyncDTO.season?: number | null`. It's optional on the wire; read it
  as `season ?? null`.
- `shared/src/watches.ts`: `WatchProgressRequest` (the PUT body). `WatchProgressDTO` and
  `watchPromptTitle` already existed.
- `server/src/services/watchService.ts`: `recordProgress(db, input: WatchProgressRequest): void`
  throws "not implemented". Its doc gives the rules.
- `server/src/services/logService.ts` and `client/src/local/queries.ts` `toLogDTO`: the
  placeholder `season: null`, marked "Slice 4 stub". Replace each with the real value.
- **No schema or migration change was made.** Add `logs.season` (nullable integer) and the
  `watch_progress` table to `server/src/db/schema.ts`, then generate migration `0021_*` with
  `npm run db:generate` only.

### Plugin

Release build is 0 warnings.

- `Watching/EventKeys.Season(Guid userId, Guid seasonId, DateTime latestPlayed)` throws.
- `Watching/WatchEventBuilder.ForSeason(Series series, Season season, User user, DateTime latestPlayed, int episodeCount, bool backfill)`
  throws.
- `Watching/SeasonProgress(Series, Season, int Watched, int Total, DateTime? LatestPlayed)` with
  `IsComplete => Total > 0 && Watched >= Total`. This one is real.
- `Watching/SeasonCompletion(ILibraryManager, IUserDataManager)`, with
  `SeasonProgress? ForEpisode(Episode, User)` and `SeasonProgress? ForSeason(Season, User)`. Both
  throw.
- `Watching/ProgressUpdate(SeriesRef Jellyfin, string SeriesTitle, int Season, int Watched, int Total, ExternalIds ExternalIds, string UpdatedAt)`
  and `Watching/SeriesRef(string SeriesId)`: real records, the PUT body.
- `Watching/ProgressReporter(IOutbox)` with `void Report(SeasonProgress)` throws.
- `Hub/IHubClient.PutProgressAsync(ProgressUpdate, CancellationToken)`. `HubClient`'s throws.
- `Delivery/IOutbox.EnqueueProgress(ProgressUpdate)`. `Outbox`'s throws.
- `Watching/PlaybackWatcher` constructor:
  `(ISessionManager, IUserDataManager, WatchEventBuilder, SeasonCompletion, ProgressReporter, IOutbox, ILogger<PlaybackWatcher>, Func<PluginConfiguration>)`.
  The new fields are stored but unused.
- `HistoryImport`'s constructor is **unchanged**, because three frozen test classes build it. Make
  its `SeasonCompletion` inside, from the library and user data it already gets.

**For you to wire (plugin):** register `SeasonCompletion` and `ProgressReporter` as singletons in
`PluginServiceRegistrator`. Without that, `PlaybackWatcher` can't be built in Jellyfin. The unit
tests don't catch it; the e2e does.

## What you build

### Hub

- **Server.**
  - Season validation (an integer ≥ 1 or null) in `lib/validation.ts` and `syncValidation`.
  - Store it on create and update, null it for non-TV, and keep it when an update leaves it out.
  - The sync feed and mutations.
  - The `tv_season` intake schema. When `kind` is `tv_season`, `season` and `jellyfin.seriesId`
    are required: the slice 1 review follow-up.
  - Matching: TV ids, then title, never a film.
  - `alreadyLogged` per season, the push title, and resolve with the season and the year date.
  - Resolve-as-new under the series title.
  - `watch_progress` with `recordProgress`, `getInbox().inProgress` and the
    `PUT /api/watches/progress` route. Use the intake's guard, `requireDeviceOrSession(db,
    "jellyfin")`, under the 1 MB parser.
  - A `tv_season` intake clears that season's progress row.
  - Log progress under `watches`.
- **Calendar and upcoming.** `calendarService` / `upcomingEventsService` build logs through
  `toLogDTO`. `LogDTO.season` is required, so the build would fail anywhere a log was hand-built.
  Nothing extra is needed unless you find a hand-built log.
- **Client.**
  - The replica read and local mutations.
  - The TV add/edit Season field (label starting "Season").
  - "S<n>" in history.
  - The inbox's "In progress" region, the season on inbox rows and the rate screen, and TV
    Change… using `useEntityAutocomplete("tv", …)`.
  - The slice 3 cosmetic note: hide "…picked is kept" when the watch isn't pending.
- **Voice.**
  - `create_log`'s input gains `season` (stored for TV only).
  - `rules.md` gains a line on seasons.
  - The phrase table gains TV season lines. **Don't run `npm run voice:check`** without asking
    the user: it costs money.
- **Docs.**
  - `docs/jellyfin.md`: the season example and the contract-tests bullet are already added
    (additive). Update the two passages the contract test pins:
    - the `kind` row's "Until TV seasons are supported the hub accepts `"movie"` only…";
    - the PUT heading's "*(not available yet)*".
  - `docs/voice.md` if it lists `create_log` fields.
  - `CLAUDE.md` "Category configuration": `hasSeason`.
- **The implementer's own slice 1 test** `server/src/routes/watches.edges.test.ts`, "a season is
  refused until TV is supported", will fail once seasons are accepted. It's not frozen: replace it
  with what's now true.

### Plugin

- **`SeasonCompletion`, `EventKeys.Season`, `ForSeason`, `ProgressReporter`.**
- **`HubClient.PutProgressAsync`.** PUT `<HubUrl>/api/watches/progress` with the same headers.
  **204 is Done**: today's `SendAsync` maps only 200/201 to Done.
- **`Outbox.EnqueueProgress`**, with persisted progress entries.
- **The watcher's TV branch.**
- **Seasons in `HistoryImport`.**
- **DI wiring.**
- **The e2e harness** (below).

### Plugin e2e harness

The frozen `season.spec.ts` and `lib/jellyfin.ts` need these.

- **`run.sh`:** a Shows tree with one series and season 1 of exactly two episodes, each ≥ 6
  minutes. Reuse `film-400s.webm`. For example:
  `$MEDIA/shows/Hub Logger Show (2025)/Season 01/Hub Logger Show S01E01.webm` and `…S01E02.webm`.
  No specials, no other season.
- **`global-setup.ts`:**
  - add a Shows library (`collectionType=tvshows`, `/media/shows`, no metadata or image fetchers,
    types Series/Season/Episode);
  - wait until both episodes have `RunTimeTicks` ≥ 6 min;
  - fill `seriesId`, `seriesTitle`, `seasonId` and `episodeIds` (S01E01 first).

  When frozen, `tsc` on `e2e/` reported one error, `global-setup.ts(97)`: the new `E2EState`
  fields were missing. The spec files themselves typecheck.
- **Review R1: a second show with no season folder.** The frozen R1 case in `season.spec.ts`
  needs it. `tsc` on `e2e/` now reports one error, `global-setup.ts(118)`: the four `flat*`
  `E2EState` fields are missing.
  - **`run.sh`:** in the same Shows tree, a series folder with the episodes directly inside it,
    reusing `film-400s.webm`:
    ```bash
    FLAT="$MEDIA/shows/Hub Logger Flat Show (2025)"
    mkdir -p "$FLAT"
    for episode in 01 02; do
        cp "$CACHE/film-400s.webm" "$FLAT/Hub Logger Flat Show S01E$episode.webm"
    done
    ```
    No `Season 01` folder, no specials, no other season. Jellyfin makes season 1 from the
    `S01Exx` names.
  - **`global-setup.ts`:** the current wait expects exactly 1 series, 1 season and 2 episodes.
    Change it to pick each series by name:
    - "Hub Logger Show" and "Hub Logger Flat Show";
    - each one's season, by `SeriesId` (or `ParentId` = series for the season item);
    - each one's two episodes, by `SeriesId`, sorted by `IndexNumber`, each with `RunTimeTicks`
      ≥ 6 min.

    Then fill `flatSeriesId`, `flatSeriesTitle`, `flatSeasonId` and `flatEpisodeIds` (S01E01
    first), alongside the existing fields. Ask for `Fields=RunTimeTicks,SeriesId,ParentId` (or
    query `/Shows/{seriesId}/Episodes`) so the episodes can be told apart.
  - **`season.spec.ts`** already unplays the flat episodes before and after each test, so
    `import.spec.ts` and the season import test still see none played.
- **The stub hub already answers `PUT /api/watches/progress` with 204.** `progressPuts()` reads
  the PUTs back.
- **The existing specs.** `import.spec.ts` expects `{ Queued: 1 }` with only the film played.
  `season.spec.ts` unplays both episodes before and after itself, and unplays the films before its
  import test.

## Read first

- `plan.md`:
  - § 3, "Slice 4" (ACs, real run);
  - OP-4 (the season key's date);
  - OP-5 (the push title);
  - OP-6 (progress ordering and latest wins);
  - OP-10 (the release gate);
  - "Follow-ups carried forward".
- `slice-2-review.md` (how the outbox ended up) and `slice-3-review.md` (the rate screen).
- `docs/jellyfin.md`: the season example, the `tv_season` field rules, the eventKey rule and the
  PUT section.
- **Hub:**
  - `git show 823b73e` (`hasTime`): the checklist for a new log field through every layer.
  - CLAUDE.md: "Category configuration", "Shared business rules", "DTO construction", "Server
    layering", "Jellyfin watches", "Voice commands", "Migrations" and "Tests".
  - `server/src/services/watchService.ts` and `watchMatching.ts`, and
    `server/src/routes/watches.ts`.
  - `client/src/routes/Watches.tsx` and `WatchRate.tsx`.
- **Plugin:**
  - CLAUDE.md "Build profile" (Event path, Outbox, One eventKey function).
  - `Delivery/Outbox.cs`: the head-of-queue handling, `Park` and the per-event files.
  - `Import/HistoryImport.cs`.
  - `tests/.../Support/FakeLibrary.cs`: which library and user-data calls the tests answer.

## Done steps

1. **Hub check**, from Git Bash:
   `npm run build && npm run lint && npm run typecheck:parity && npm run test:coverage && npm run test:parity`.
   Coverage thresholds must hold.
2. **Hub e2e:** `npm run test:e2e` (port 3100), the whole suite, including `tv-season.spec.ts`.
   Kill any `serve.mjs` or Playwright process afterwards, and leave nothing on 3100. Never stop
   `hub-app-1`.
3. **Plugin check:**
   `scripts/dotnet.sh build Jellyfin.Plugin.HubLogger.slnx -c Release && scripts/dotnet.sh test Jellyfin.Plugin.HubLogger.slnx`.
   All green; the 10 contract tests skip.
4. **Plugin e2e:** `e2e/run.sh` (12.3) and `JELLYFIN=12.4 e2e/run.sh`, all specs green, the 5 new
   season specs included.
5. **Contract:** `e2e/contract.sh` against `../hub` on `feat/jellyfin-4`, all 10
   `HubContractTests` green.
6. **Clean up** after an interrupted run: `docker compose -p hublogger-e2e down -v`, and remove the
   `hublogger-contract-*` containers and network.
7. Steps 1–6 are the orchestrator's. **Automated work stops here.** Nothing on the NAS, no
   release or `v*` tag, no phone, and no GitHub repo for the plugin until the user says so.

### The real run (AC4.15)

Gated on OP-10. It starts only after steps 1–6 are green in both repos. Each step names who does
it.

1. **Claude, read-only (standing permission):** over SSH, check the NAS Jellyfin container reaches
   the hub:
   `sudo -n docker exec <jellyfin container> curl -fsS http://192.168.1.3:8090/api/health`.
   Read Jellyfin's version from `/System/Info/Public`.
2. **User:** test `feat/jellyfin` locally (`docker compose up --build`), then merge it to `main` in
   hub. Only the user merges to main, and `npm run release` refuses off main. Also merge the
   plugin's `feat/jellyfin` to its `main`.
3. **Claude, after asking:** `npm run release -- minor` in hub, then update the NAS `hub` stack
   per `nas/CLAUDE.md`. Ask first for each.
4. **Claude, after asking:** create the public GitHub repo `AShav3dWookie/jellyfin-hub-logger`,
   push `main` and tag `v1.0`. The release workflow publishes the zip and `manifest.json`.
5. **Claude, after asking:** pin the NAS Jellyfin image in
   `nas/stacks/tunarr/docker-compose.yml` (stack 22) to the tested tag matching the NAS's version
   (12.3 or 12.4), and deploy it per `nas/CLAUDE.md`. If the NAS is newer than both, stop and run
   the e2e on that version first.
6. **User:** in Jellyfin:
   - add the repository
     `https://github.com/AShav3dWookie/jellyfin-hub-logger/releases/latest/download/manifest.json`;
   - install Hub Logger and restart;
   - in the hub, Settings → Devices, add a "Jellyfin" device and copy the token;
   - in the plugin, set the hub URL `http://192.168.1.3:8090`, the token and your Jellyfin user.
   **Test connection** shows the hub's version.
7. **User:** on the phone's installed PWA, Settings → Notifications → Send test notification.
8. **User:** on the TV, watch a film longer than 5 minutes to the end. Within a minute the phone
   shows "Finished <film> (<year>). Rate it?" with its poster and two buttons. Tap it and rate it.
9. **User:** on the TV, finish a season whose episodes are each longer than 5 minutes. The finale
   must really be played to the end. Midway, the inbox's "In progress" shows the season. Tap
   **Log, no rating** on "Finished <show> S<n>. Rate it?".
10. **Claude** runs `npm run hub:logs -- --since 2h --source watches` and checks Settings →
    Devices shows the plugin's last report with 0 queued. **User** confirms on the entity pages
    the film's log (date, rating) and the season's (S<n>, `<year>-01-01`), and that the inbox is
    empty.
11. **User, optional:** Import history from the plugin's settings and review "From history".

The slice waits on the user's result for steps 2 and 6–10.

## Notes for the implementer

### Hub

- **The UI contract the tests use:**
  - Add/edit forms: `getByLabelText(/^Season/)`.
  - History: text matching `\bS3\b`.
  - Inbox: `region` named "In progress", whose text has "Severance S2 · 4 of 10" (middle dot,
    spaces).
  - The To rate region's link for a season has `\bS2\b`.
  - Rate screen: `heading` level 1 with the series title, and "S2" somewhere.
  - Change…: a textbox named `Search…` and option buttons named by entity title.
- **Validation.** Seasons 0, -1, 1.5 and `"3"` are each a 400 on `/api/logs`. Through
  `/api/sync/mutations` an invalid season is refused: either a 400 or a per-mutation
  `status: "error"`, and nothing changes.
- **Progress.**
  - `updatedAt` must have an offset.
  - `watched` ≥ 0 and `total` ≥ 1, both integers.
  - `seriesTitle` is required.
  - Unknown fields are ignored.
  - The tests compare `updatedAt` with `Date.parse`, so either output format passes.
  - Order is newest `updatedAt` first.
- **A slice 1 bug these tests pin.** Resolve-as-new for a `tv_season` currently treats the film
  "Severance" as a clash and creates "Severance (2022)". The clash check must be per category.
  TV never gets the "(year)" rename.

### Plugin

- **`FakeLibrary`** answers:
  - `GetItemById` (plain and generic);
  - `GetItemList` / `GetItemsResult` / `QueryItems` / `GetCount` / `GetItemIds`, filtered by
    `IncludeItemTypes`, `ItemIds`, `ParentId`, `AncestorIds` or parents, the series presentation
    keys, `ParentIndexNumber`, `IndexNumber`, `IsVirtualItem`, `IsMissing`, and `IsPlayed` with
    `User`;
  - `GetUserData` and `GetUserDataBatch`.

  It also backs Jellyfin's static `BaseItem.LibraryManager` / `UserDataManager` for the test that
  made it, so `episode.Season` and `season.Series` work.

  **Prefer explicit `ILibraryManager` queries** (e.g. episodes by `ParentId`/`AncestorIds` = season
  id, `IsVirtualItem = false`) and `IUserDataManager.GetUserData`. If your approach needs a query
  shape it doesn't answer, raise a test concern rather than editing it.
- **Virtual means `IsVirtualItem`.** Missing episodes have no `Path`. `IsMissingEpisode` goes
  through Jellyfin statics the tests don't fully provide.
- **The key's date** is the latest `LastPlayedDate` among the season's non-virtual episodes
  (OP-4). Live and import must agree, and a test pins that.
- **Progress order.** It goes through the same FIFO queue as watches. Latest wins per
  `jellyfin.seriesId` + season, never per title. A replaced report may keep its place or move to
  the end; both pass. Don't send a stale "N-1 of N" after the `tv_season`: the hub would recreate
  a row that never clears.
- **A progress dead letter's `Title`** must contain the series name. Its `EventKey` is up to you
  (recommended: `progress:<seriesId>:<season>`). It must not collide with watch keys.
- **The finale's progress report** (N of N) is allowed but not required. The hub deletes the row
  either way.
- **The poster for a season** isn't pinned; the tests use a null poster source. Recommended: the
  season's primary image, falling back to the series'.
- **Analyzers.** Remember slice 2's lessons:
  - SA1625 (duplicate doc text);
  - CA1849 (no sync `Raise` in async tests; use a sync helper);
  - CA1001 (a class owning disposables is `IDisposable`).

## Open points

1. **TV resolve-as-new when a same-titled show exists.** Log onto the existing show, or a 400?
   The test accepts either but forbids "(year)". **Recommend:** log onto the existing show. TV
   has no release year, so a clash can't be disambiguated.
2. **`runtimeMinutes` for a season** is pinned to null by the golden, matching the hub's example.
3. **A progress dead letter's key** isn't pinned (see the notes above).
4. **Whether the finale also sends progress N of N** isn't pinned.
5. **The contract's two examples disagree on IMDb.** The progress example in `docs/jellyfin.md`
   has `"imdb": null`; the season example has `"tt11280740"`. The plugin's progress golden test
   removes the series' IMDb id to match. **Recommend:** leave the doc as is. It shows a null id
   on the wire.
6. **Real-run step 2 also needs the plugin's `feat/jellyfin` merged to its `main`** before step 4.
   That's the user's, like the hub merge.

### Settled (orchestrator, 2026-12-17; provisional, the user may overturn)

1. Log onto the existing show.
3. A refused progress report dead-letters under `progress:<seriesId>:<season>`.
4. The finale sends only the `tv_season` event, not progress N of N (the hub would delete the row anyway).
5. Leave the doc as is.

## Implementation notes

Both checks green; no frozen test edited; no test concerns.

### Hub

- **Season through the layers** (following 823b73e): `CATEGORY_FIELDS.tv.hasSeason`; `logs.season` and
  the `watch_progress` table in migration `0021_loving_harpoon` (generated with `npm run db:generate`);
  `seasonSchema` (int >= 1) on `createLogSchema`/`updateLogSchema` (so `/api/sync/mutations` gets it
  free, and a bad season is a 400 / per-mutation error); `seasonFor` in `logService` (null for non-TV,
  absent keeps, null clears); `toLogDTO` and the sync feed read it; client `toLogDTO` reads
  `season ?? null`; `localMutations` create/update/fold carry it like `time`.
- **Client forms:** a Season number field on the TV add form and the edit form (`lib/season.ts`:
  `parseSeason`, `seasonLabel`); the history shows "S3" after the date.
- **Seasons from Jellyfin:** `watchEventSchema` is now a `superRefine` (a `tv_season` needs
  `season >= 1` and `jellyfin.seriesId`); `entityHasSeasonLog` for `alreadyLogged`; resolve passes
  `season` to `createLog`; `entityForNew` for TV is `findOrCreateEntity` with no year, so resolve-as-new
  over an existing show logs onto it (open point 1, settled). `findEntity` was already per category,
  so what was wrong for TV was the year and the "(year)" rename, both now bypassed.
- **Progress:** `recordProgress` (newest `updatedAt` wins, compared as epoch ms kept in `updated_at_ms`;
  an equal time replaces; older ignored; `watched <= 0` or `>= total` deletes), `PUT /api/watches/progress`
  (same guard as the intake, 204), `getInbox().inProgress` newest first, and a `tv_season` intake deletes
  that season's row. Logged under `watches`.
- **UI:** the inbox "In progress" region (after To rate, before From history), "S2" on watch rows and
  the rate header, TV Change... searches shows (textbox "Search shows", button "New show"), and
  "...picked is kept" shows only for a pending watch (the slice 3 follow-up).
- **Voice:** `create_log`'s `season` is `.nullable().default(null)`, so existing answers and tests
  without it still parse while the model's schema lists it; `CreateLogInput` is now `z.input`. A rules
  section "A TV season" and three phrase-table lines (`voice:check` NOT run).
- **Docs:** `docs/jellyfin.md` (the `kind` row, the PUT heading, the contract bullets), `docs/voice.md`,
  `CLAUDE.md` (Category configuration; Jellyfin watches: matching, resolve, progress).
- **Replaced test:** `watches.edges.test.ts` "a season is refused until TV is supported" is now "a season
  without its series id is refused" plus "a season with its series id is taken".
- **Not done:** no seed-data change (the seeded TV logs have no season); nothing for the real run.
- **Hub check:** build, lint, typecheck:parity, coverage (shared 264, server 858 + 1 skipped, client
  799) and parity (66) all green, thresholds held. Hub e2e (`npm run test:e2e`, :3100): 114 passed,
  including the 3 `tv-season` specs; nothing left running.

### Plugin

- `SeasonCompletion`: the season by `GetItemById<Season>(episode.SeasonId)`, the series by
  `GetItemById<Series>(season.SeriesId)`, episodes by `GetItemList` (`ParentId = season.Id`,
  `IsVirtualItem = false`) and `GetUserData`. Played means `Played`; `LatestPlayed` is the latest
  `LastPlayedDate` among played episodes (a started-not-played episode does not move the key). Season 0
  or no index gives null.
- `EventKeys.Season`, `WatchEventBuilder.ForSeason` (poster: the season's primary, else the series';
  an `ExternalIdsOf` helper shared with `ProgressReporter`), `ProgressReporter` (skips specials,
  unnumbered seasons and a season with no play date).
- `HubClient.PutProgressAsync` (`BuildRequest` takes the method; 204 is Done, for any request).
- `Outbox`: one FIFO queue of watch events and progress reports. A report's file is
  `<seq>.progress.json`; its key is `progress:<seriesId>:<season>` (not in the de-dup set); latest wins by
  writing the new file, then deleting the replaced one (it moves to the end of the queue, so a report
  being sent cannot clobber a newer one); a refused report is a dead letter titled with the series, and a
  newer refusal replaces an older one; retrying one yields to a newer queued report; load keeps the
  newer of two files for a season. `ParkedEvent` gained `Progress` (old dead-letter files still load).
- `PlaybackWatcher`: an Episode branch. A completed season queues one `tv_season` (no progress, per
  settled point 4); otherwise `ProgressReporter.Report`. `HistoryImport` builds its own
  `SeasonCompletion`; it finds seasons from the user's played non-virtual episodes, then asks `ForSeason`
  (seasons come after movies, oldest first; a complete season with no date counts in `Skipped`). DI:
  `SeasonCompletion` and `ProgressReporter` are singletons.
- **e2e harness:** `run.sh` builds a Shows tree (one series, season 1, two 400 s episodes);
  `global-setup.ts` adds the Shows library and fills `seriesId`, `seriesTitle`, `seasonId`, `episodeIds`.
- **Own tests:** `OutboxProgressInternalsTests` (7) and `ProgressReporterInternalsTests` (2).
- **Plugin check:** Release build 0 warnings / 0 errors; `dotnet test`: 230 passed, 10 skipped (the
  contract tests), 0 failed. `e2e/run.sh` on 12.3 and `JELLYFIN=12.4 e2e/run.sh`: 19 passed each (the 5
  season specs included). `e2e/contract.sh` against the hub on `feat/jellyfin-4`: 10 of 10 passed. No
  containers left (`hub-app-1` is the user's and untouched).

### Fix round 1

- **R1 (plugin):** `SeasonCompletion.ForSeason` now asks for the series' non-virtual episodes
  (`AncestorIds = [series.Id]`, `IsVirtualItem = false`) and keeps those whose `SeasonId` is the season's
  (or, with no `SeasonId`, whose `ParentIndexNumber` is its number), as Jellyfin's own
  `Season.GetEpisodes` does. A show with no season folders is counted correctly. Nothing else used
  `ParentId = season.Id`: `ProgressReporter` and `HistoryImport` go through `SeasonCompletion` (the import
  groups played episodes by `SeasonId`).
- **R1 (e2e harness):** `run.sh` adds "Hub Logger Flat Show (2025)" with the two episodes directly in the
  series folder. `global-setup.ts` now finds each series by name, then its one season and two episodes
  by `SeriesId`, and fills the four `flat*` fields. `tsc` on `e2e/` is clean (checked in a node:22
  container with TypeScript 5).
- **N1 (hub):** the "In progress" rows are keyed by position (the DTO has no series id).
- **N2 (hub):** `CLAUDE.md` lists `PUT /api/watches/progress` in the jellyfin scope's routes (both places).
- **Results:** hub check green again (build, lint, typecheck:parity, coverage, parity). Plugin Release
  build 0 warnings / 0 errors; `dotnet test` 238 passed, 10 skipped, 0 failed (the 8 flat-layout tests
  included). `e2e/run.sh` on 12.3 and 12.4: 20 passed each (the flat-show spec included). No contract
  re-run: nothing sent over the wire changed. Nothing left running.

## Review responses

### R1 (test writer, fix round 1): shows with no season folders

The finding is right. In Jellyfin, an episode in a show with no season folders (`Show/Show S01E01.mkv`)
still has `SeasonId` and `ParentIndexNumber`, but its parent, and its only folder ancestor, is the
series. The test support couldn't express that, so these were added:

- **`Support/FakeLibrary.cs`:**
  - `AddEpisode(…, inSeasonFolder: false)` and `AddEpisodes(…, inSeasonFolder: false)` parent the
    episode to the series. `SeasonId`, `ParentIndexNumber` and the series key are still set, and
    the path has no season folder.
  - `AncestorIds` now follows the folder chain only. Before, it also counted an episode's
    `SeasonId`, which Jellyfin doesn't.
  - Every existing test still passes.
- **`FlatLayoutSeasonTests.cs`** (frozen), 8 tests:

  | Test | AC |
  |---|---|
  | A flat season is complete when every episode is played | AC4.9 |
  | It is incomplete and counts 2 of 3 | AC4.9 |
  | Specials and another season's episodes in the same series folder don't count, and specials still give null | AC4.9 |
  | A virtual episode is neither counted nor needed | AC4.9 |
  | The live path reports progress 1 of 3 | AC4.11 |
  | The live path queues the season's `tv_season` on the finale | AC4.10 |
  | History import queues the fully played season and not the part-played one | AC4.12 |
  | Test support: the fake lays a flat episode out under the series | — |

  Against 3350339, the 7 AC tests fail on assertions: the count is 0 of 0, nothing is queued and no
  progress is sent. The support test passes. A fix that counts every episode of the series without
  filtering by season fails the "only its own episodes" test.
- **e2e:**
  - `lib/jellyfin.ts` gains `flatSeriesId`, `flatSeriesTitle`, `flatSeasonId` and
    `flatEpisodeIds`.
  - `season.spec.ts` gains "AC4.13 (R1): a show with no season folder reports progress 1 of 2,
    and its finale sends one tv_season". Its `beforeEach`/`afterAll` also unplay the flat episodes.
  - The `run.sh` and `global-setup.ts` changes are the implementer's (see "Plugin e2e harness",
    review R1). Until then, `tsc` on `e2e/` reports the missing `flat*` fields at
    `global-setup.ts(118)`.
