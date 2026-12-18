# Jellyfin watch logging slice 4 review: round 1

**Verdict:** changes needed

Ranges reviewed: hub `3737fd6..38be0ac` (T = c29de31), plugin `0b4a39c..3350339` (T = 9d224f8).

The hub side is in good shape. `hasSeason` copies the `hasTime` pattern at every layer:
- shared config and DTOs, `seasonFor` in `logService`;
- absent keeps, `null` clears;
- the sync feed, and `syncValidation` reusing `createLogSchema`/`updateLogSchema`;
- the replica's `season ?? null`, and the local create, update and fold;
- parity.

`toLogDTO` is still the only place a `LogDTO` is built. On the watch side:
- `PUT /progress` sits behind the same `plugin` guard as the intake, under the 1 MB parser.
- The `tv_season` schema requires `season >= 1` and `jellyfin.seriesId` (the carried follow-up).
- The "What you've picked is kept." note is now hidden when the watch isn't pending.

Migration 0021 is additive: a new table and a nullable `ADD COLUMN`. Its snapshot chains from 0020.
`docs/jellyfin.md` and CLAUDE.md match the code, apart from N2.

The hub tests pin every AC. I tried plausible wrong implementations against them, and each fails:
- `alreadyLogged` from any log;
- matching onto a film;
- a "(year)" rename for TV;
- progress keyed by title;
- older-wins;
- `>=` vs `>`.

The plugin's outbox merge is careful:
- latest wins, with write-new-then-delete-old;
- a stale concurrent report is dropped;
- a load after a crash keeps the newer file;
- old dead-letter files still deserialise.

One thing blocks approval: how `SeasonCompletion` finds a season's episodes (R1).

### R1 · should · code + test
**Where:** `jellyfin-hub-logger/src/Jellyfin.Plugin.HubLogger/Watching/SeasonCompletion.cs:78-84`; test support `tests/Jellyfin.Plugin.HubLogger.Tests/Support/FakeLibrary.cs:93-99`; e2e `e2e/run.sh` (season-folder layout only)

**Problem:** `ForSeason` finds a season's episodes with `ParentId = season.Id, Recursive = true`, so
it only counts episodes that sit inside the season's folder. Jellyfin also supports shows with no
season folders (`Show/Show S01E01.mkv`):
- It creates the seasons itself from the episodes' `ParentIndexNumber`.
- `Episode.SeasonId` points at that season.
- But each episode's parent, and its only folder ancestor, is the **series**.

This is why Jellyfin's own `Season.GetEpisodes` / `Series.GetSeasonEpisodes` don't use `ParentId`.
They query the series' episodes (by `SeriesPresentationUniqueKey`) and filter by season number
(`FilterEpisodesBySeason`). The test support can't show the gap:
- `FakeLibrary.AddEpisode` always sets `ParentId = season.Id`.
- The e2e library is "Season 01" folders only.

**Failure scenario:** a show stored without season folders: the user finishes S1E10 of 10.
1. `ForEpisode` finds the season through `episode.SeasonId`.
2. `GetItemList` returns 0 episodes, so it returns `Watched = 0, Total = 0, LatestPlayed = null`.
3. `IsComplete` is false, so no `tv_season` is queued.
4. `ProgressReporter.Report` returns early because `LatestPlayed` is null, so no progress is sent.
5. `HistoryImport` drops the season the same way.

Nothing is logged and nothing warns. The user only finds out at the real run (AC4.15 step 9), or
never. I didn't run Jellyfin with a flat layout. This follows from how Jellyfin lays such a show
out, and it is cheap to confirm with the e2e change below.

**Fix:**
- Query the way Jellyfin does: `IncludeItemTypes = Episode`, `IsVirtualItem = false`, and the
  series' `SeriesPresentationUniqueKey`, or `AncestorIds = [series.Id]`.
- Then keep episodes whose `SeasonId == season.Id`, or whose `ParentIndexNumber == season.IndexNumber`.
  `FakeLibrary` already answers the presentation key, `AncestorIds` and `ParentIndexNumber`.
- Add a unit case whose episodes are parented to the series, not the season. That is a
  `FakeLibrary` option, so it goes to the test writer as a test concern.
- Ideally add a second e2e show with no season folder (`$MEDIA/shows/Flat Show (2025)/Flat Show S01E01.webm`, `…E02`).

### N1 · nit · code
**Where:** `hub/client/src/routes/Watches.tsx:43`

**Problem:** the "In progress" rows are keyed `${seriesTitle}:${season}`. AC4.7 makes two series
with the same title but different Jellyfin ids separate rows, and the hub test pins it ("The
Office", US and UK). `WatchProgressDTO` has no series id, so those two rows get the same React key.

**Failure scenario:** "The Office" US and UK are both mid-S2. React warns about the duplicate key,
and a refetch that reorders the rows can show one twice or drop one until the page reloads.

**Fix:** key by index (the list is read-only and in the hub's order), or `${seriesTitle}:${season}:${updatedAt}`.

### N2 · nit · code (docs)
**Where:** `hub/CLAUDE.md:317` and `:332`

**Problem:** two passages still list the jellyfin scope's routes without `PUT /api/watches/progress`:
- "Voice commands & device tokens" says the `jellyfin` scope "may only call the `/api/watches`
  intake and ping".
- "Jellyfin watches" names the intake as "`POST /api/watches`, `POST /ping`".

The new Progress bullet says "Same guard as the intake". But a reader checking scopes, or a future
reviewer of a guard change, would take these two lines as the full list.

**Fix:** add `PUT /progress` to both.

### Spec observation (not a finding against this slice)
Per the spec (AC4.9, virtual episodes don't count), a season that is still airing counts as
"complete" whenever every episode in the library so far is played. Each new episode then sends
another `tv_season` with a new key, so the phone gets "Finished X S2. Rate it?" every week. Once
one of them is logged, the rest show "Already logged" (per-season `alreadyLogged`), and "Don't log"
clears them. That is the spec's stated answer to false positives. It's worth the user knowing
before the real run.

## Re-review (round 1)

**Verdict:** approve

Ranges: plugin `3350339..88fe701` (tests T = 1694594, fix 88fe701); hub `38be0ac..57e4bd4`.

- **R1: resolved.** `SeasonCompletion.ForSeason` now queries the series' non-virtual episodes
  (`AncestorIds = [series.Id]`, `Recursive`). It keeps the ones whose `SeasonId` is the season's, or,
  with no `SeasonId`, whose `ParentIndexNumber` is the season's number. That matches how Jellyfin
  links a flat episode to its season, and it doesn't depend on the folder layout. Nothing else
  queried by `ParentId = season.Id`: `ProgressReporter` and `HistoryImport` both go through
  `ForSeason`.
- **The new tests would catch a regression.**
  - `FakeLibrary.AncestorsOf` now follows the folder chain only. Before, it also added
    `SeasonId`/`SeriesId`, which would have let a `ParentId`- or season-`AncestorIds` query pass
    for flat shows.
  - With `inSeasonFolder: false`, the round 0 query returns no episodes, so the 8
    `FlatLayoutSeasonTests` would fail against it. Those tests cover completion, counts, other
    seasons and specials, virtual episodes, progress, the live finale and import.
  - The new e2e case runs a real flat show on Jellyfin 12.3 and 12.4. That is the evidence the
    unit fake can't give.
- **Nearby code: unaffected.**
  - The folder-layout tests and e2e still pass.
  - Specials in the same series folder (`SeasonId` = season 0) are filtered out.
  - `season.spec.ts` unplays both shows, so `import.spec.ts`'s `{ Queued: 1 }` still holds.
  - The cost goes from one season query to one per-series query for each season `HistoryImport`
    asks about. That is negligible at this library's size.
- **N1: resolved.** The "In progress" rows are now keyed by position, which is safe for a
  read-only list in the hub's order.
- **N2: resolved.** Both CLAUDE.md passages now list `PUT /progress`.

No new findings.
