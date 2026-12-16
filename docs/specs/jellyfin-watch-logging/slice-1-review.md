# Jellyfin watch logging slice 1 review: round 1

**Verdict:** changes needed

Range `46b4e58..890c1a2` on `feat/jellyfin-1`. The frozen tests are unchanged since T = 2b53938
(`git diff 2b53938..890c1a2` on the seven frozen files is empty). I ran the slice's eight server
test files (`watches*`, `watchService*`, `errorHandler*`): 116 pass. I didn't rerun the full check
or e2e.

**What holds up** (checked against the code, and probed where noted):
- **Guards.** Each route has its own guard. Intake and ping use `requireDeviceOrSession(db, "jellyfin")`. Every inbox route uses `requireAuth` + `refuseDeviceTokens`. With auth off, any `Authorization` header gets a 403. With auth on, a jellyfin token gets a 401 from `requireAuth`. The router is mounted with no router-level guard. `/health` and `/bulk` are declared before `/:id`.
- **Idempotency.** Prune, repeat lookup, suggestion and `INSERT … ON CONFLICT DO NOTHING` all run synchronously, before the first `await` (sharp). Probe: 12 concurrent posts of one key, each with a 2000×3000 JPEG poster, gave one 201, eleven 200s, one watch, a stored poster and one push.
- **Body parsing and errors.** The 1 MB parser is mounted before the global one. Once it has parsed a body, the global parser skips it. `createErrorHandler` maps `entity.too.large`/413 to 413 and `entity.parse.failed` to 400, and doesn't log either.
- **Push timing.** The push really is fire-and-forget: `res.json` comes first, then `Promise.resolve().then(sendWatchPrompt)`, with a `.catch`. A 200 or a backfill never sends. Probe: a sender that takes 3 s didn't hold the 201.
- **Title clash and remap.** These follow the plan, including the OP-2 400 being thrown inside the transaction before any entity is created. The remap line has the provider, the id and both titles.
- **Local date.** `localTime(new Date(watchedAt), tz).dateISO`. zod `datetime({ offset: true })` accepts only offsets that `Date` parses correctly (checked against `+01`, `+0100` and `HH:mm`-only).
- **Matching.** Matches are keyed on category. The inbox builds its DTOs with one entity query (no N+1). Logs go through `createLog`. No token reaches `server_logs`.
- **`docs/jellyfin.md`.** I diffed it against plan §1 from "Common to every plugin call" through `PUT /progress`. It matches except for two rewordings of "slice 4". It leaves out §1's "Contract tests" subsection (R2).

### R1 · should · code
**Where:** server/src/lib/validation.ts:270 (also :281)
**Problem:** The hub's validation is stricter than the contract it publishes. `docs/jellyfin.md` says each of `tmdb`, `imdb` and `tvdb` is an "optional string or null". `providerIdSchema` is `z.string().trim().min(1).max(100)`, so an empty or blank id, or one over 100 characters, is a 400. The service already means to tolerate blanks: `presentExternalIds` (watchMatching.ts:17) drops empty values, but they never get that far. Likewise, `season` is documented as "ignored (stored null) for a movie", yet a movie body with `season: 0` is a 400.
**Failure scenario:** The plugin sends a body that follows the contract, e.g. `"externalIds": { "tmdb": "", "imdb": "tt0113277", "tvdb": null }`. Confirmed with `watchEventSchema.safeParse`: it fails with "Too small: expected string to have >=1 characters". The plugin's outbox treats a 400 as a dead letter, so that watch is never stored and never prompts. A plugin would most likely pass Jellyfin's provider values straight through. Jellyfin's `GetProviderId` usually turns `""` into null, but the hub shouldn't depend on that when its own contract says "string".
**Fix:** Accept any string or null for provider ids (e.g. `z.string().nullable().optional()`, optionally `.transform` blank to null) and leave `presentExternalIds` to ignore blanks. If a length cap is wanted, document it in the contract (additive). For a movie, make `season`/`episodeCount` lenient (e.g. drop them in a `superRefine`/`transform` when `kind === "movie"`), or document that they're validated anyway.

### R2 · should · code
**Where:** docs/jellyfin.md (after the `PUT /api/watches/progress` section, line 115 onwards)
**Problem:** AC1.24 asks for "§1 of this plan verbatim". §1 ends with a "### Contract tests" subsection, and the doc leaves it out. That subsection names the hub-side test (`server/src/routes/watches.contract.test.ts`) and the plugin-side `HubContractTests` run by `e2e/contract.sh`. It also says both sides use the same example body, as the plugin's golden fixture `Fixtures/watch-event.movie.json`.
**Failure scenario:** Slice 2's plugin CLAUDE.md names `../hub/docs/jellyfin.md` as the contract it obeys. Nothing in that doc tells the plugin side that its golden fixture must stay equal to the documented example, or where the hub-side test lives. The two example bodies can drift with no rule broken that anyone can point to.
**Fix:** Append plan §1's "Contract tests" subsection, rewording "slice 1/2/4" as already done elsewhere in the doc.

### R3 · should · test
**Where:** server/src/routes/watches.test.ts:505-513 (AC1.22, "lastWatchAt is the latest watch received")
**Problem:** The test asserts only `Date.parse(secondAt) >= Date.parse(firstAt)`. The other AC1.22 test checks `expect.any(String)`. Neither can tell "latest" from "earliest".
**Failure scenario:** An implementation that returns `min(created_at)` (or the first row's `created_at`) gives `secondAt === firstAt`. That passes `toBeGreaterThanOrEqual`, and slice 3's Settings row would show the first watch ever received as "Last watch".
**Fix:** Assert `toBeGreaterThan` (there's already a 20 ms gap). Better, have the service test drive `receiveWatch` with two explicit clocks and assert `lastWatchAt === secondClock.toISOString()`.

### R4 · should · test
**Where:** docs/specs/jellyfin-watch-logging/slice-1.md:179 (the deferral); missing test in server/src/services/watchService.test.ts, "the suggested entity"
**Problem:** AC1.10's last clause ("an external id stored on a TV entity never matches a movie") has no test. The slice file defers it because "only `tv_season` intake can create a TV mapping". That reason doesn't hold: server tests use a real SQLite database, and `watchService.internals.test.ts` already writes to tables directly. A row `{ entityId: <tv entity>, category: "tv", provider: "tmdb", externalId: "1399" }` can be inserted into `entityExternalIds` today.
**Failure scenario:** A category-blind matcher, i.e. dropping `eq(entityExternalIds.category, category)` at watchMatching.ts:50, passes every slice-1 test. TMDB numbers movies and TV separately, so a film sharing a TMDB number with a mapped show would be suggested as that show's entity. Slice 4 makes TV mappings real, and nothing in slice 1 would catch the regression.
**Fix:** Add the test now: insert the TV mapping directly, receive a movie with the same `tmdb`, and expect `entity` to be null (or the title match).

### R5 · should · test
**Where:** server/src/routes/watches.test.ts:373-386 (AC1.18 payload assertion); server/src/services/watchService.ts:480
**Problem:** The plan's push payload (§2.1 "Push") includes `watchId: <id>`, and the slice notes say "Add `watchId` for slice 3's service worker". No test pins it: AC1.18 matches `title`, `url`, `tag`, `actions` and `image` only. Slice 3's SW tests will build their own push events, so they can't see the server dropping it either.
**Failure scenario:** A refactor that rebuilds the payload without `watchId` keeps the whole slice-1 suite green. In slice 3, `sw.ts` routes pushes "with `watchId`" to `watchActions`. Without it, the watch prompt shows as a generic notification, and its two buttons do nothing on the hub.
**Fix:** Add `watchId: id` (and `body`) to the AC1.18 assertion, or add an internal test in `watchService.internals.test.ts` on `sendWatchPrompt`'s payload.

### R6 · nit · test
**Where:** server/src/routes/watches.test.ts:421-431 (AC1.19 "isn't retried")
**Problem:** "Not retried" is checked only 50 ms after the warning appears.
**Failure scenario:** A retry-once after a delay, as `sendTestNotification` already does with `TEST_RETRY_DELAY_MS` (2 s), would pass. The phone would get a duplicate prompt. The tag replaces it, but it still breaks the spec's "No retry".
**Fix:** Use fake timers after the post and advance well past any plausible delay (e.g. `vi.advanceTimersByTimeAsync(60_000)`) before asserting one call.

## Round 2

# Jellyfin watch logging slice 1 review: round 2

**Verdict:** approve

I reviewed range `890c1a2..043c90e`: f51f756 (the revised frozen tests) and 043c90e (the fixes). The
frozen files are unchanged since f51f756 (`git diff f51f756..043c90e` on all seven is empty). I
reran the slice's eight server test files at 043c90e: 125 pass.

| Finding | Status | Evidence |
|---|---|---|
| R1 · code | Resolved | `validation.ts:271`: `providerIdSchema` is now `z.string().nullable().optional()`. `presentExternalIds` still trims and drops blanks for intake, matching and the stored JSON, so a padded id like `" 693134 "` maps the same way it did before. `season`/`episodeCount` no longer have `min(1)`, and the service still stores them as null for a movie. New frozen tests: a blank provider id is accepted and never mapped (a later watch whose only ids are blank isn't suggested Heat), and season 3 and season 0 on a movie get a 201 with `season: null`. Both fail against 890c1a2's schema. |
| R2 · code | Resolved | `docs/jellyfin.md` now ends with plan §1's "Contract tests" subsection. Apart from the heading level and the reworded "slice 1/2/4" references, the text matches the plan. |
| R3 · test | Resolved | The route test now asserts `toBeGreaterThan`. Two new frozen service tests use explicit clocks: `lastWatchAt` is the latest watch received, and a repeat of an old key doesn't move it. A `min(created_at)` implementation now fails. |
| R4 · test | Resolved | New frozen test in `watchService.test.ts`: a `tv` mapping is inserted directly, and a film with the same tmdb number gets `entity: null`. A matcher that ignores category would now fail. The slice file no longer defers this. |
| R5 · test | Resolved | The AC1.18 assertion now includes `watchId: id` and `body`. The implementer's internals test checks `body: "Tap to rate it"` exactly. |
| R6 · test | Resolved | The AC1.19 test installs fake `setTimeout`/`setInterval` before the post, then advances 24 h before asserting one send. A retry scheduled with a timer would now be caught. |

**Nearby checks:**
- Dropping `max(100)` leaves provider ids bounded only by the 1 MB body. That's acceptable: only a `jellyfin` token can post them, and `writeLog` truncates the remap line's message.
- A non-integer or non-numeric `season` on a movie is still a 400. That's consistent with the contract's "integer".
- Both fake-timer tests restore real timers in `finally`.
- The implementer's duplicate checks in `watchService.internals.test.ts` test behaviour, not padding.

**Carry-forward for slice 4 (not a finding):** when slice 4 removes the `tv_season` refusal, it must add "season ≥ 1, required for `tv_season`" (and `jellyfin.seriesId` required). The schema no longer enforces `season ≥ 1` for any kind. The implementer's response notes this.

No new findings.
