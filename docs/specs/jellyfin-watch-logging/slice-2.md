# Jellyfin watch logging slice 2: Plugin

**Repo:** jellyfin-hub-logger  **Branch:** feat/jellyfin-2  **B:** 7bd8c55

## Goal

The new Jellyfin plugin "Hub Logger" (`Jellyfin.Plugin.HubLogger`), movies only. When the tracked
user finishes a film, the plugin builds the contract's watch event (with a poster about 600 px and
the one `eventKey`) and puts it in a persistent outbox, without waiting on the network. A worker
sends the outbox to the hub in order and handles each status as the contract's table says. It also
pings the hub every 15 minutes. The admin-only config page has these settings: hub URL, token and
tracked user. It runs Test connection and Import history, and shows the outbox, including dead
letters with Retry and Drop. Proved by unit tests, by an e2e run on Jellyfin 12.3 and 12.4 against
a stub hub, and by a contract run against a real hub built from `../hub`.

## Acceptance criteria

AC2.1–AC2.13, exactly as in `docs/specs/jellyfin-watch-logging/plan.md` § 3, "Slice 2". Tests per
criterion:

| AC | What | Unit (xunit) | e2e / contract |
|---|---|---|---|
| 2.1 | builds warnings-as-errors; build.yaml targetAbi/framework/GUID/name; version = props = assembly; no File Transformation; loads Active | 3 | settings.spec: 1 |
| 2.2 | `EventKeys.Movie` / `ToIsoSeconds`: format, N ids, truncation, local→UTC; live and import keys agree | 11 | import.spec: 1 |
| 2.3 | `ForMovie` fields, nulls, backfill, tvdb null; serialised = golden fixture | 7 | |
| 2.4 | poster: JPEG via the image processor, bounds ≤ 600; none for no image, remote, failure, unreadable or non-JPEG output; event still built | 8 | (playback.spec checks the real JPEG) |
| 2.5 | queue only for completed + movie + tracked user; another user, incomplete, episode, no item, unconfigured (user/URL/token) queue nothing; config read per event; handler doesn't wait on a hanging hub; HubClient sends nothing unconfigured | 14 | |
| 2.6 | status table in `HubClient` (201/200/400/401/403/413/5xx/network/timeout) and in `Outbox` (remove, dead letter and carry on, pause until Resume, 413 resend without poster then dead letter, 5xx keeps place); order; backoff 30 s doubling to 900 s, reset on success, cleared by Resume | 25 | |
| 2.7 | persistence across a new `Outbox`; missing file; new folder; de-dup (queued, dead-lettered, after restart); status; retry/drop (+ unknown, + persisted); controller Status/Retry/Drop 204/404 | 15 | |
| 2.8 | Bearer, User-Agent `jellyfin-hub-logger/<assembly version>`, JSON; `<HubUrl>/api/watches[/ping]` with or without a trailing slash, path base kept; config per request; body shape (camelCase, nulls written, **no `poster` key when null**, ping `lastError: null` written) | 15 | playback.spec headers |
| 2.9 | ping → version / token rejected / failure; ping `lastError` ≤ 500 chars; Test connection sends the outbox status, success clears token rejected, failure doesn't; worker pings every 15 min | 11 | settings.spec: 1 |
| 2.10 | Import history: one backfill event per played film, by LastPlayedDate, tracked user only, no episodes, rerun queues nothing new, newly played queued next run; controller returns counts | 6 | import.spec: 2 (incl. non-admin 403 / anonymous 401) |
| 2.11 | config page: load + save URL/token/user dropdown; Test connection result (version, token rejected); Import history result; dead letters with Retry/Drop; token rejected shown and cleared by save | | settings.spec: 5 |
| 2.12 | 95% → exactly one event with JPEG poster ≤ 600 px; 50% nothing; rewatch at 3% nothing; mark-played nothing; Test connection shows `stub-1` | | playback.spec: 4, settings.spec: 1 |
| 2.13 | contract against a real hub: pending watch; repeat 200 + one watch; >1 MB poster → 413 → resent without → stored without; ping in health; unknown token 401; invalid body 400 → dead letter | | HubContractTests: 6 |

**121 xunit cases** (theory rows counted) and **14 Playwright tests**. State when frozen:

- 111 fail with `NotImplementedException` from the stubs.
- 1 fails on missing behaviour: the `OutboxWorker` ping test reports "No ping after 20 minutes".
  On .NET 10, `BackgroundService` runs `ExecuteAsync` in the background, so the stub's exception
  is swallowed.
- 3 pass: the AC2.1 scaffold guards (build.yaml, version, no File Transformation). The scaffold
  is part of the stubs, so they guard it from here on.
- 6 skip: `HubContractTests`, which run only when `HUB_URL` is set.

The Playwright specs can't run until you build the harness (below). They typecheck against
`@playwright/test` 1.64.1.

## Frozen tests

**T = 3a92ec4** (jellyfin-hub-logger; the commit that froze them).


The implementer may not edit these (all paths relative to `jellyfin-hub-logger/`).

xunit, in `tests/Jellyfin.Plugin.HubLogger.Tests/`:

- `EventKeysTests.cs`
- `WatchEventBuilderTests.cs` (includes PosterSource)
- `PlaybackWatcherTests.cs`
- `HubClientTests.cs`
- `OutboxTests.cs`
- `OutboxWorkerTests.cs`
- `HistoryImportTests.cs`
- `HubLoggerControllerTests.cs`
- `ScaffoldTests.cs`
- `Contract/HubContractTests.cs`
- `Contract/ContractFactAttribute.cs`
- `Support/TestData.cs`, `Support/FakeHubClient.cs`, `Support/RecordingOutbox.cs`,
  `Support/FakeHttpHandler.cs`, `Support/TempDir.cs`
- `Fixtures/watch-event.movie.json`: the golden fixture, the contract example byte for byte in
  content.

Playwright, in `e2e/tests/`:

- `playback.spec.ts`
- `settings.spec.ts`
- `import.spec.ts`
- `lib/jellyfin.ts`: API helper, state shape, plugin config, played state, login, the config page.
- `lib/stubHub.ts`: the stub hub's test API.
- `lib/playback.ts`: simulated playback.
- `lib/outbox.ts`: reset between tests.
- `lib/jpeg.ts`: JPEG size.

You may add your own tests in new files: internal unit tests, more e2e specs, and more fakes.

## Stubs

**Scaffold (complete, not stubs; you may extend these):**

- `Jellyfin.Plugin.HubLogger.slnx`
- `Directory.Build.props`: 1.0.0.0, `JellyfinVersion` 12.3.0.
- `scripts/dotnet.sh`: SDK 10 image, volume `hublogger-nuget`, extra `docker run` args from
  `DOTNET_DOCKER_ARGS`. It sets **`TZ=America/New_York`**, overridable with `DOTNET_TEST_TZ`, so
  the local→UTC tests mean something. It is mode 100755 on disk but untracked: commit it as
  executable (`git update-index --chmod=+x` if needed).
- `src/Jellyfin.Plugin.HubLogger/Jellyfin.Plugin.HubLogger.csproj`: analyzers as in the cast
  overlay. No embedded resource yet: add
  `<EmbeddedResource Include="Configuration\configPage.html" />` together with the page.
- `src/Jellyfin.Plugin.HubLogger/build.yaml`: name, GUID, 1.0.0.0, targetAbi 12.3.0.0, net10.0.
- `Plugin.cs`: complete. `PluginId` and `PluginName` constants; `GetPages()` points at
  `Configuration.configPage.html`.
- `Configuration/PluginConfiguration.cs`: complete, with plan defaults.
- `tests/Jellyfin.Plugin.HubLogger.Tests/Jellyfin.Plugin.HubLogger.Tests.csproj`: adds
  `Microsoft.Extensions.TimeProvider.Testing` 10.0.0, and copies `Fixtures/**` to the output.

**Data types (complete):** `WatchEvent`, `ExternalIds`, `JellyfinRef`, `Poster`, `HubOutcome`,
`HubResponse`, `PluginReport`, `PingResult`, `DeadLetter`, `OutboxStatus`, `ImportResult`. Each
is in its own file.

**Stubs that throw `NotImplementedException`.** Replace the bodies but keep the signatures:

- `Watching/EventKeys.cs`: `ToIsoSeconds`, `Movie`.
- `Watching/IPosterSource.cs`, `Watching/PosterSource.cs`: `PosterSource(IImageProcessor, ILogger<PosterSource>)`, `GetPoster`.
- `Watching/WatchEventBuilder.cs`: `WatchEventBuilder(IPosterSource)`, `ForMovie`.
- `Watching/PlaybackWatcher.cs`: `PlaybackWatcher(ISessionManager, IUserDataManager, WatchEventBuilder, IOutbox, ILogger<PlaybackWatcher>, Func<PluginConfiguration>)`, `StartAsync`, `StopAsync`.
- `Hub/IHubClient.cs`, `Hub/HubClient.cs`: `HubClient(HttpClient, Func<PluginConfiguration>)`, `PostWatchAsync`, `PingAsync`.
- `Delivery/IOutbox.cs`, `Delivery/Outbox.cs`: `Outbox(string filePath, IHubClient, TimeProvider, ILogger<Outbox>)` and all of `IOutbox`.
- `Delivery/OutboxWorker.cs`: `OutboxWorker(IOutbox, IHubClient, TimeProvider, ILogger<OutboxWorker>)`, `ExecuteAsync`, `PingInterval` (15 min, real).
- `Import/HistoryImport.cs`: `HistoryImport(ILibraryManager, IUserManager, IUserDataManager, WatchEventBuilder, IOutbox, Func<PluginConfiguration>)`, `Run`.
- `Api/HubLoggerController.cs`: `HubLoggerController(IOutbox, IHubClient, HistoryImport)`. The
  routes and `[Authorize(Policy = "RequiresElevation")]` are as in the plan; every action throws.
- `PluginServiceRegistrator.cs`: `RegisterServices` throws. The doc comment lists what to register.

**Deviations from plan § 2.2, made so the tests can bind (no behaviour change):**

1. **Namespace `Delivery`, not `Outbox`.** In C#, a class `Outbox` inside a namespace `…Outbox`
   makes `Outbox` resolve to the namespace everywhere under `Jellyfin.Plugin.HubLogger`. The
   folder is `Delivery/`, holding `IOutbox`, `Outbox`, `OutboxStatus`, `DeadLetter` and
   `OutboxWorker`.
2. **Config access.** `PlaybackWatcher` and `HistoryImport` take a `Func<PluginConfiguration>` as
   their last parameter, as `HubClient` already did, so the tests can set the configuration
   without a live `Plugin.Instance`. Register one in DI:
   `services.AddSingleton<Func<PluginConfiguration>>(_ => () => Plugin.Instance?.Configuration ?? new PluginConfiguration())`.
3. **Constructors the plan left open:**
   - `PosterSource` (+ logger)
   - `OutboxWorker` (outbox, hub, `TimeProvider`, logger)
   - `HubLoggerController` (outbox, hub, import)

   Register `TimeProvider.System` as a singleton.

## The e2e and contract harness you build

The frozen specs and `lib/` define what the harness must provide. Model it on
`../jellyfin-cast-overlay/e2e`, but leave out File Transformation and the client script.

- **`e2e/package.json`:** `@playwright/test` 1.64.1, script `test: playwright test`.
  **`e2e/tsconfig.json`**, if you want one: the specs compile with `strict`, CommonJS, and
  `types: ["node"]`.
- **`e2e/playwright.config.ts`:**
  - `testDir: ./tests`, `globalSetup: ./tests/global-setup.ts`, `workers: 1`, not fully parallel.
  - `baseURL` from `JELLYFIN_URL`.
  - Timeouts of at least 90 s per test. The playback tests wait up to 30 s, plus 8 s "quiet"
    windows.
- **`e2e/tests/global-setup.ts`.** It writes `E2EState` (`lib/jellyfin.ts`) with `saveState`, and
  must:
  - complete the startup wizard with `admin` / `hub-logger-e2e` (`ADMIN_*` in lib);
  - create a non-admin user `viewer` / `hub-logger-viewer`, and log in as it for `viewerToken`;
  - add a Movies library at `/media/movies` with no metadata or image fetchers, then wait for the
    scan;
  - fill `movieId` / `movieTitle` and `otherMovieId` / `otherMovieTitle`. The two films need
    distinct titles, neither containing the other. Each must be **at least 6 minutes long**:
    Jellyfin marks anything under 5 minutes played wherever it stops, which would break the 50% and
    3% cases. VP8/Vorbis webm from the Jellyfin image's ffmpeg, as in the cast overlay.
  - give `movieId` a **local primary image larger than 600 px on its long side**, for example a
    1000×1500 JPEG uploaded with `POST /Items/{id}/Images/Primary` or placed as `poster.jpg`.
    The 95% test checks that the sent poster's long side is ≤ 600;
  - save the plugin configuration as `defaultConfig(state)`: `HubUrl` `http://stub-hub:8090`,
    `HubToken` `hub_e2e_token`, `TrackedUserId` = admin.
- **`e2e/stub-hub/server.mjs`**, plain Node with no dependencies, listening on 8090:
  - **Paths:**
    - `POST /api/watches`, `POST /api/watches/ping`, and `PUT /api/watches/progress` (204, for
      slice 4).
    - `GET /__requests`: every request to `/api/watches…` in arrival order, as `StubRequest`
      (`lib/stubHub.ts`): `method`, `path` (no query), lowercased `headers`, parsed JSON `body`
      (raw text if it isn't JSON), and the `status` it answered.
    - `POST /__reset`: clears the records and the script.
    - `POST /__script` `{ statuses: number[], fallback?: number }`: the next `POST /api/watches`
      get `statuses` in order, then `fallback` (default 201). Pings are not scripted.
  - **Auth:** `Authorization: Bearer hub_rejected` gets 401 `{ "error": "Invalid device token" }`
    on every `/api/watches…` path. Any other `Bearer hub_…` passes.
  - **Bodies:**
    - 201 and 200: `{ id, status: "pending" }`.
    - 400: `{ error, details: [] }`.
    - 413 and 5xx: `{ error }`.
    - A ping answers 200 `{ "version": "stub-1" }`.
  - **Body limit:** accept bodies up to a few MB, so the poster always arrives.
- **`e2e/docker-compose.yml`**, compose project `hublogger-e2e` (the build profile's clean-up
  command uses that name):
  - `jellyfin`: the pinned image, with the healthcheck.
  - `stub-hub`: a `node` image running `server.mjs`.
  - `playwright`: `mcr.microsoft.com/playwright:v1.64.1-noble`, with env
    `JELLYFIN_URL=http://jellyfin:8096` and `STUB_HUB_URL=http://stub-hub:8090`.
  - Expose Jellyfin on `${E2E_PORT:-8198}` and the stub on `8199` for `KEEP=1` debugging. Those
    are the lib's defaults when the env vars are unset.
- **`e2e/run.sh`:**
  - `JELLYFIN=12.3|12.4` with the cast overlay's pinned tags (12.3.20261023-013714,
    12.4.20261026-211555); `KEEP=1`.
  - Publish the plugin with `scripts/dotnet.sh publish … -o /src/artifacts/plugin` and install it
    as `config/plugins/Hub Logger_<version>/`.
  - Generate the media, then `compose up --exit-code-from playwright`.
  - On failure, print the Jellyfin log tail. Tear down unless `KEEP=1`.
- **`e2e/contract.sh`**, local-only, like `../hub/companion-app/scripts/contract-test.sh`:
  - Build the hub image from `../hub` and start it on a private network (`hublogger-contract-*`
    names) with `AUTH_ENABLED=false`, a scratch `DB_PATH`, `PORT=3000` and no `.env`.
  - Wait for `/api/health`, then run
    `DOTNET_DOCKER_ARGS="--network <net> -e HUB_URL=http://<hub>:3000" scripts/dotnet.sh test Jellyfin.Plugin.HubLogger.slnx --filter FullyQualifiedName~HubContractTests`.
  - Tear down on exit (trap). The tests mint their own `jellyfin` tokens through
    `POST /api/device-tokens` (allowed with auth off) and read `/api/watches` and
    `/api/watches/health` without a token.

Also yours, not frozen:

- `Configuration/configPage.html`, with the DOM contract below.
- `README.md`.
- `scripts/jprm.Dockerfile`, `scripts/release.sh`, `.github/workflows/test.yaml` and
  `release.yaml`: planned and committed, never run or pushed.

## Read first

- `docs/specs/jellyfin-watch-logging/plan.md`:
  - § 1: the contract. Better still, `docs/jellyfin.md` on `feat/jellyfin`, which is the
    published copy.
  - § 2.2: the plugin interfaces and behaviour notes.
  - § 3, slice 2.
  - OP-7 (backoff, un-pausing) and OP-8 (the contract test's shape).
- `docs/design/jellyfin-watch-logging.md`, the "Plugin" sections.
- `../jellyfin-hub-logger/CLAUDE.md`: the build profile and architecture rules ("Contract", "Event
  path", "Outbox", "One eventKey function", "No bundled image library").
- The hub's validation, for what the hub accepts: `server/src/lib/validation.ts`
  (`watchEventSchema`, `pluginPingSchema`) on `feat/jellyfin`.
- To reuse from `../jellyfin-cast-overlay`:
  - `scripts/release.sh` and `scripts/jprm.Dockerfile`;
  - the `e2e/` harness (run.sh, docker-compose.yml, global-setup.ts, the startup wizard and
    library helpers);
  - `Configuration/configPage.html`, for the Jellyfin page pattern
    (`ApiClient.getPluginConfiguration` / `updatePluginConfiguration`, `Dashboard`).

## Done steps

1. The plugin's check:
   `scripts/dotnet.sh build Jellyfin.Plugin.HubLogger.slnx -c Release && scripts/dotnet.sh test Jellyfin.Plugin.HubLogger.slnx`.
   All green; the 6 contract tests skip.
2. `e2e/run.sh` (12.3) and `JELLYFIN=12.4 e2e/run.sh`, all 14 specs green.
3. `e2e/contract.sh` against `../hub` on `feat/jellyfin`, all 6 `HubContractTests` green.
4. Afterwards, run `docker compose -p hublogger-e2e down -v` and remove the
   `hublogger-contract-*` containers and network if a run was interrupted.
5. All by the orchestrator. Downloads needed: the SDK image (cached), Jellyfin 12.3 and 12.4, node,
   Playwright, and the hub's base image. No GitHub repo, push or release.

## Notes for the implementer

**What the unit tests pin beyond the plan's words**

- **Poster serialisation.**
  - The hub refuses `"poster": null` (its schema is `.optional()`, not nullable), so a null
    `Poster` must be **left out** of the JSON. Every other null is written: `year`, `season`,
    `episodeCount`, `runtimeMinutes`, `tvdb` and `seriesId`.
  - A ping must write `"lastError": null`, because the hub requires the key.
  - Property names are camelCase.
- **`HubClient`:**
  - Truncates a ping's `lastError` to ≤ 500 characters.
  - Builds URLs by appending `api/watches` to `HubUrl` with exactly one slash between them, so a
    path base (`https://x/hub`) is kept.
  - Reads the configuration on every call.
  - Takes the User-Agent version from the plugin assembly's version.
  - With an empty URL or token it sends nothing and returns a non-`Done` outcome. Which outcome is
    up to you.
  - Never throws for HTTP, network or timeout failures; they are `Transient` with
    `StatusCode: null`.
  - On a 400, `Error` contains the hub's `error`.
  - Error strings never contain the token.
- **`Outbox`:**
  - **413:** the poster-less resend happens within the same `DrainAsync`.
  - **Dead letters:** `DeadLetter.At` is `time.GetUtcNow()`; `Title` is the event's title; `Error`
    contains the hub's error.
  - **Backoff:** `NextAttemptAt` is exactly now + 30 s, then 60, 120, 240, 480, 900, 900… It
    returns to null after a success and after `Resume()`. A drain during backoff sends nothing.
  - **Token rejected:** a drain while token-rejected sends nothing, however much time passes.
    `Resume()` clears both the pause and the backoff.
  - **`LastError`** contains the `HubResponse.Error` of the last transient failure. Whether a
    success clears it is up to you.
  - **Storage:** a missing file is an empty outbox; create the folder if needed. A retried dead
    letter is saved back in the queue. Keep the outbox thread-safe: the watcher enqueues while the
    worker drains.
- **`PlaybackWatcher`:**
  - Dates the event by `IUserDataManager.GetUserData(user, item).LastPlayedDate`. Jellyfin saves
    the user data before it raises `PlaybackStopped`.
  - Checks every user in `Users`, not just the first.
  - Tolerates a null `Item`.
  - Reads the configuration on every event.
  - The tests raise the event synchronously, and the event must already be queued when `Raise`
    returns.
- **`PosterSource`:**
  - Needs a primary image that is local (`IsLocalFile`) and exists.
  - Calls `IImageProcessor.ProcessImage` with `Item`, the primary `Image`, and
    `SupportedOutputFormats = [ImageFormat.Jpg]`. Width and height bounds may be `MaxWidth` /
    `MaxHeight`, `Width` / `Height` or `FillWidth` / `FillHeight`, each in 1–600.
  - Reads the returned file.
  - Returns null on any exception, an unreadable file, or a MIME type other than `image/jpeg`.
- **`HistoryImport`:**
  - The tests' library mock answers `GetItemList(query)`, `GetItemList(query, bool)`,
    `GetItemsResult` and `QueryItems`. It honours `IncludeItemTypes`, and `IsPlayed` combined
    with `User`. Use one of those.
  - Played state and `LastPlayedDate` come from `IUserDataManager`, for the tracked user only.
  - Episodes are skipped until slice 4.
  - `ImportResult.AlreadyQueued` counts the played movies whose `Enqueue` returned false.
- **Controller:**
  - Actions may return the value directly or `Ok(value)`.
  - Retry and Drop return `NoContent()` / `NotFound()`.
  - `TestConnection` pings with `PluginReport(status.Queued, status.DeadLetters.Count, status.LastError)`
    and calls `outbox.Resume()` only on `Done`.
- **`OutboxWorker`:**
  - Must arm its 15-minute timer on the injected `TimeProvider` (for example
    `PeriodicTimer(PingInterval, time)` or `Task.Delay(…, time)`).
  - The test steps fake time a minute at a time and expects pings at 15 and 30 minutes, ±1 minute.
    A ping at start-up is allowed.
  - How it learns of an enqueue is up to you. `IOutbox` may grow a member for that: the frozen
    fakes implement only today's members, and adding one breaks `RecordingOutbox`, a frozen file.
    So put the signal on the concrete `Outbox`, or use an event or a callback the worker subscribes
    to, rather than a new interface member.
  - "Resumes on config save": subscribe to `Plugin.Instance.ConfigurationChanged`, or the
    equivalent. The e2e relies on a configuration POST resuming the outbox.

**The config page's DOM contract (settings.spec / lib)**

- Form `#HubLoggerConfigForm`, with a `button[type="submit"]` that saves.
- `#HubUrl`, `#HubToken`.
- `#TrackedUserId`: a `<select>`. Each option's value is the user id (any GUID format), and its
  label contains the user's name.
- `#TestConnection` (button) → `#TestConnectionResult`: contains the hub version on success, and
  the words "token rejected" on 401/403.
- `#ImportHistory` (button) → `#ImportHistoryResult`: contains the number queued.
- `#OutboxQueued`: the queued count as bare text, for example `0`.
- `#DeadLetters`: one element per dead letter with `data-event-key="<key>"` and the title in its
  text, each holding a `[data-action="retry"]` and a `[data-action="drop"]` button. The list must
  update after each action.
- `#OutboxTokenRejected`: visible only while the outbox is token-rejected.
- The page is reached at `/web/#/configurationpage?name=Hub%20Logger`.
- The plugin API answers Jellyfin's default PascalCase JSON (`Queued`, `DeadLetters`, `EventKey`,
  …), which `lib/jellyfin.ts` expects.

**Elsewhere**

- The e2e simulates playback with `POST /Sessions/Playing`, `/Progress` and `/Stopped` from a
  freshly authenticated device (`lib/playback.ts`). It marks items played with
  `POST /UserPlayedItems/{id}?userId=&datePlayed=` and unplayed with `DELETE`. If Jellyfin
  12.3/12.4 refuses one of these, report it as a test concern; don't work around it in the
  harness.
- Non-admins get 403 and anonymous callers 401 on every `/HubLogger/*` route. That is the
  `RequiresElevation` policy's normal behaviour.
- Never log the token. Log through `ILogger` with message templates (SerilogAnalyzer is on).

## Implementation notes

**Result.** The check is green: 147 passed, 6 skipped (the contract tests, without `HUB_URL`), 0
failed. That is the 121 frozen cases (115 run, 6 skip) plus 32 of mine. `e2e/run.sh` on Jellyfin
12.3 and `JELLYFIN=12.4 e2e/run.sh`: 14/14 each. `e2e/contract.sh` against `../hub` on
`feat/jellyfin`: 6/6. No test concern: every assumption the frozen tests make about Jellyfin
12.3/12.4 held (PascalCase JSON, `/UserPlayedItems`, faked playback through `/Sessions/Playing*`,
403 for a non-admin and 401 anonymous). Nothing is left running; only the image
`logger:hublogger-contract` stays in Docker's cache. Not committed.

**Built, file by file** (all under `jellyfin-hub-logger/`)

- `Watching/EventKeys.cs`: the one key/time function. Truncates, converts local to UTC, and takes
  an unspecified-kind time as UTC (Jellyfin stores UTC).
- `Watching/WatchEventBuilder.cs`: `ForMovie`. Runtime is rounded to whole minutes (0 or none is
  null); empty provider ids are null; the tvdb id is always null.
- `Watching/PosterSource.cs`: local primary image only (`IsLocalFile` and the file exists), through
  `IImageProcessor.ProcessImage` with `MaxWidth`/`MaxHeight` 600, quality 80 and
  `SupportedOutputFormats = [Jpg]`. Null on any exception, a missing file, or output that isn't
  `image/jpeg`. It blocks on the (local) processor, since `IPosterSource` is synchronous.
- `Watching/PlaybackWatcher.cs`: subscribes in `StartAsync`; the handler checks config, completed,
  `Movie`, then the tracked user among `Users`, dates by `GetUserData(...).LastPlayedDate`, builds
  and enqueues. Catches everything, so it never throws into Jellyfin. No network in it.
- `Hub/HubClient.cs`: the status table. Camel-case web JSON, nulls written; the null poster is
  left out through `[JsonIgnore(WhenWritingNull)]` on `WatchEvent.Poster`. Ping `lastError` is cut
  to 500. URL is `HubUrl.TrimEnd('/') + "/api/watches[/ping]"`. User-Agent from the assembly
  version. Errors use the hub's `error` text, or "The hub answered 502 BadGateway"; the token is
  never in them.
- `Delivery/Outbox.cs`: one file per event under `outbox/queue` and `outbox/dead` (see Review
  responses, R1), each written atomically; one lock, never held across a request or a file write;
  one drain at a time. A dead letter stores its full event (the public `DeadLetter` has no room for
  it) so Retry can requeue it.
- `Delivery/IOutboxMonitor.cs` (new): `WorkAvailable` event and `ClearLastError()`, implemented by
  `Outbox`. This is how the worker learns of work without growing `IOutbox` (which would break the
  frozen `RecordingOutbox`). The worker uses it only when the outbox implements it.
- `Delivery/OutboxWorker.cs`: two loops. The drain loop wakes on `WorkAvailable`, a configuration
  save (`Plugin.Instance.ConfigurationChanged` calls `Resume()`), and the end of a backoff
  (`Task.Delay` on the injected `TimeProvider`, from `NextAttemptAt`). The ping loop pings at
  start, then on a `PeriodicTimer(PingInterval, time)`.
- `Import/HistoryImport.cs`: `GetItemList(new InternalItemsQuery(user) { Movie, IsPlayed, not
  virtual, Recursive })`, then played state and `LastPlayedDate` from `IUserDataManager`. Queues
  oldest first.
- `Api/HubLoggerController.cs`: as the plan. `TestConnection` builds its report before the ping
  and calls `Resume()` only on `Done`.
- `PluginServiceRegistrator.cs`: the registrations listed in its doc comment. The
  `HttpClient` is a typed client with a 30 s timeout; the outbox file is
  `<Plugin.DataFolderPath>/outbox.json`.
- `Configuration/configPage.html` (embedded; csproj updated) to the DOM contract; it also polls
  the status every 5 s, and re-renders dead letters only when they change (so a click never lands
  on a replaced button). `Configuration/PluginConfigurationExtensions.cs`: `IsConfigured()`.
- `Plugin.cs`: only the stale comment in `GetPages` removed.
- Harness, `e2e/`: `package.json` (+ lock), `tsconfig.json`, `playwright.config.ts` (120 s per
  test), `tests/global-setup.ts`, `stub-hub/server.mjs`, `docker-compose.yml` (project
  `hublogger-e2e`, stub on 8199 and Jellyfin on 8198, healthchecks on both), `run.sh`,
  `contract.sh` (network and container `hublogger-contract-*`, hub image
  `logger:hublogger-contract`, auth off, scratch DB, no `.env`; never touches `hub-app-1`).
  The two test films are 400 s of 320x180 at 1 fps (quick to encode); the large poster is a
  1000x1500 `poster.jpg` placed beside "Hub Logger Alpha (2024)", which Jellyfin picks up as a
  local primary image. No NFOs: Jellyfin names the films "Hub Logger Alpha (2024)" and "Hub Logger
  Beta (2023)", year included, and global-setup finds them by prefix.
- Release: `scripts/jprm.Dockerfile`, `scripts/release.sh` (the cast plugin's, minus File
  Transformation; builds the zip with jprm and extends the previous release's `manifest.json`),
  `.github/workflows/test.yaml` (build, unit, e2e on 12.3 and 12.4; no contract run: it needs the
  hub's source) and `release.yaml`. README rewritten (install, settings, status table, development,
  releasing). None of it was run, pushed or tagged.
- My tests (new files): `OutboxBehaviourTests`, `OutboxWorkerBehaviourTests`,
  `HubClientBehaviourTests`, `ImportBehaviourTests`, `EventSerialisationTests`.

**Where the spec was silent** (the answers given, as built)

- `LastError` clears after the next successful **send** (in `Outbox`) or **ping**. The ping is the
  worker's 15-minute one: on `Done` it calls `Resume()` and `ClearLastError()`. Test connection
  does not clear it: the frozen controller test compares the report with the status after the
  call, so it can't. `Resume()` leaves `LastError` alone for the same reason.
- A retried dead letter goes to the back of the queue.
- A played film with no `LastPlayedDate` is skipped by import and counted.
  `ImportResult` got a third member, `int Skipped = 0` (optional, so every `new ImportResult(q, a)`
  still compiles and compares equal). It is `[JsonIgnore(WhenWritingDefault)]`, so the JSON is
  `{Queued, AlreadyQueued}` unless something was skipped (the e2e does `toEqual` on that shape).
  The config page shows it when present.
- Import with the plugin unconfigured (no user, URL or token) or the tracked user deleted: 400 with
  a plain string body. `HistoryImport.Run` throws `InvalidOperationException` with that message and
  the controller turns it into `BadRequest(message)`.
- 404, 429, and every other status the contract doesn't list (including 3xx and 405) are
  `Transient`: back off and retry. Only 400, 401/403 and 413 are handled otherwise.
- An unconfigured `HubClient` sends nothing and returns `Transient` ("The hub URL or token is not
  set"). A hub URL that isn't http(s) does the same.
- A 413 replaces the queued event with its poster-less copy before the resend, so a failure of the
  resend doesn't send the poster again; a retried 413 dead letter is therefore poster-less too.
- Hub 400/401/413 reset the backoff (the hub answered); 401/403 also sets `LastError`.

**Deviations from the plan**

- `ImportResult.Skipped` (above): a trailing optional member on a "complete" data type.
- `WatchEvent.Poster` got a `[property: JsonIgnore]` attribute: no signature change.
- `IOutboxMonitor` is an addition, not a change to `IOutbox`.
- The worker pings once at start-up as well as every 15 minutes (allowed by the test notes). On a
  fresh install, before the settings are filled in, that logs one warning ("The hub URL or token is
  not set") per ping. Harmless; left as is.
- `PosterSource` has no cache: History import runs the image processor for every played film, in
  the request. Jellyfin caches the resized images, so a rerun is fast, but a first import of a very
  large library will make the page wait.

**For the orchestrator when committing:** `scripts/dotnet.sh`, `e2e/run.sh`, `e2e/contract.sh`
and `scripts/release.sh` must be mode 100755 (`git update-index --chmod=+x` if needed). The frozen
files are untouched.

## Review responses

**R1 (should, code): fixed.** Every save now costs the same however long the queue is, by the
"one file per event" route rather than posters in their own files.

- `Outbox` keeps `outbox/queue/<seq>.json` and `outbox/dead/<seq>.json` beside the configured path
  (`…/outbox.json` gives the folder `…/outbox/`). `<seq>` is a 12-digit increasing sequence number
  and fixes the order. A dead-letter file holds the letter and its full event. Each file is written
  to a `.tmp` and moved into place, so saves stay atomic.
- Each operation touches one file: enqueue writes one new file; a successful send deletes one; a
  400 or a second 413 writes the dead file and deletes the queue file; a 413's first resend
  rewrites that one event without its poster; Retry writes a new queue file (back of the queue)
  then deletes the dead one; Drop deletes one. Nothing rewrites a poster that was already saved,
  so the review's 500-film run writes about 50 MB, not 12.6 GB, and draining it deletes files
  instead of rewriting a 50 MB one.
- Lock hold is short: the lock guards the in-memory list and key set only. `Enqueue` reserves the
  key and a sequence number under the lock, writes the file outside it, then inserts the event in
  sequence order. The drain (the only writer of the head event's file) also does its file work
  outside the lock. Retry and Drop write or delete one small file under the lock; they are admin
  clicks.
- Kept: restart survival (a new `Outbox` loads both folders in sequence order); de-duplication of
  queued, being-queued and dead-lettered keys (an in-memory key set, rebuilt on load; a key is
  free again once its event is sent or its dead letter is dropped, as before); the 413 poster-less
  resend in the same drain; order. A crash between Retry's two file operations leaves a duplicate
  that `Load` drops (first wins).
- Orphans: with one file per event there are no separate poster files to orphan. `Load` deletes
  leftover `.tmp` files (a write that never finished, so the event was never reported as queued),
  and sets an unreadable event file aside as `<name>.unreadable` while the other events still load
  (the old single-file "set aside and start empty" would have lost the whole queue to one bad
  file). The directories are created on the first write, not by the constructor.
- A file written by the first version of this slice (`outbox.json`) is not read. The plugin has
  never been released, so there is nothing to migrate.
- Tests (my non-frozen `OutboxBehaviourTests`): enqueueing one more event leaves every earlier
  event's file byte-for-byte unchanged and adds exactly one file, with 100 kB posters;
  a send changes nothing but the sent event's file; a 413 rewrites only its own event and the
  poster-less copy is what a restart sees; an unreadable file is set aside and the rest load; an
  unfinished `.tmp` is removed at start. I replaced my earlier single-file "unreadable file" test.
- The page's text now says films still waiting in the outbox are not queued twice, and films
  already sent are sent again, which the hub ignores (200). The README says the same.
- Not changed, as the review notes: a rerun re-queues every delivered film and builds a poster for
  each. Only queued and dead-lettered keys are de-duplicated, as the plan has it.

Check after the fix: build 0 warnings, 151 passed, 6 skipped, 0 failed; `e2e/run.sh` 14/14 on 12.3
and 12.4; `e2e/contract.sh` 6/6. No containers left. Not committed.
