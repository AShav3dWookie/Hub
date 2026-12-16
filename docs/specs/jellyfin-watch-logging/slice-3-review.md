# Jellyfin watch logging slice 3 review: round 1

**Verdict:** changes needed

Range `46b25b8..cb8845d` on `feat/jellyfin-3`. The frozen files are unchanged since T (`6d75f4e`), and
the slice's 8 client test files pass (47 tests). I confirmed the findings below with throwaway
Vitest probes run from the scratchpad against the real components; no repo files were touched and
the probes are deleted.

What holds up:
- **SW action path.** A button sends `POST …/resolve {rating:null}` or `…/discard`. A throw or any
  non-2xx (401, 404, 409, 500) opens `/watches/<id>`, and so do an unknown action and a body tap.
  This is the `todoActions` shape. When a notification's watch is already resolved, the button
  gets a 409, which opens the rate screen, which shows the outcome.
- **Bulk.** Bulk sends no `ids`, so the hub skips `alreadyLogged` rows. The skipped rows stay
  listed, Confirm/Cancel gates both actions, and the buttons are disabled while a request is in
  flight.
- **409 and 400 on submit.** A 409 refetches the watch and shows its outcome with no error. A
  400 keeps the form mounted, because `RateForm` is keyed by watch id and the refetched data is
  still pending. Success navigates with `replace`.
- **Writes.** They use `useMutation` + `refreshAfterMutation`, never `useRefreshingMutation`, as
  the plan says.
- **Seed watch.** It doesn't affect other e2e specs. Playwright runs `workers: 1` /
  `fullyParallel: false`, so the card count `watches.spec` reads from the API can't race the other
  test. `watches-api.spec` asserts nothing about ids or inbox size, and `mobile-layout` (which
  runs first alphabetically) is the only thing that opens `/watches/1`.
- **The watched date as `2026-07-14`.** This is **not** a departure from the rest of the app.
  The entity page's log list shows `formatLogDate`, which is the stored `YYYY-MM-DD` for films
  (`EntityDetail.tsx:205`). Home's upcoming rows show `"<Category> · YYYY-MM-DD"`
  (`Home.tsx:28,40`), and search, person profile and albums do the same. Only the Calendar's day
  heading uses a locale date. The screenshots fit the phone with no overflow, and the controls are
  44px.

### R1 · should · code
**Where:** `client/src/routes/WatchRate.tsx:232-243` (and the implementer's
`client/src/routes/WatchRate.states.test.tsx:56`)
**Problem:** The page picks one branch: offline, error, loading or the form. Once the watch has
loaded, two things replace `RateForm` and unmount it: `online` turning false, or a failed refetch.
TanStack v5 keeps `data` on a failed refetch but sets `status: "error"`, so `isError` wins. That
throws away the draft (stars, edited title, picked film) that `useUnsavedChanges` is supposed to
protect. The implementer's "keeps the rating" test only fails the POST and lets the refetch GET
succeed, so it misses this.
**Failure scenario:** I confirmed both with probes.
- **Hub unreachable on submit.** The user picks 2 stars and the hub is down (e.g. the phone is on
  Wi-Fi with no route to the hub). Tapping Log makes the POST throw. `onSettled` invalidates
  `["watch", 3]`, and that GET fails too. The screen then shows only "Couldn't reach the hub.",
  with no stars, no form and no way to retry except leaving and coming back. The same happens
  when a window-focus refetch fails, because `staleTime: 0` refetches on every return to the app.
- **Brief offline blip.** The user picks 2 stars, the phone fires `offline` then `online`, and
  the form remounts with no rating.

**Fix:**
- Once `watch` data exists, keep the form mounted. Show offline or refetch-error as a note above
  it, and disable the send buttons while offline. Only use the full-page offline/error text when
  there is no data yet.
- In the states test, make the hub unreachable for every request, not just POST. Add an
  offline→online case that asserts the stars survive.

### R2 · should · code
**Where:** `client/src/components/WatchesCard.tsx:12-13`
**Problem:** AC3.6 says that offline the card shows nothing. The card returns `null` only when
there is no `data`. Going offline disables the query but keeps its cached data. The cache holds
it for 5 min after Home unmounts, and indefinitely while Home is mounted. A later failed
refetch also keeps the data. So the card keeps showing a stale "N to rate" while offline or
unreachable. The frozen test only starts offline with an empty cache, so it misses this.
**Failure scenario:** Home is open online and shows "1 to rate". When the phone goes offline,
the card stays (confirmed by a probe). Tapping it leads to the inbox's "needs a connection" note.
**Fix:**
- Use `const online = useOnlineStatus(); const { data, isError } = useWatchInbox();` and
  `if (!online || isError || !data) return null`.
- Add a card test that renders online, fires `offline`, and expects no link.
- (`TodayTodoCard` has the same pattern; that's outside this slice.)

### R3 · should · test
**Where:** `client/src/routes/WatchRate.test.tsx:106-107`
**Problem:** "Change… search offers films only" is asserted *after* clicking "Dune (2021)". The
click closes the picker, so the "Dune Messiah" button is gone whatever the search returned, and
the assertion proves nothing.
**Failure scenario:** I ran a mutant that searches films and books. It offered "Dune Messiah"
before the pick and still passed every step of this test.
**Fix:**
- Assert the absence after `findByRole("button", { name: "Dune (2021)" })` and before the click:
  ```ts
  await screen.findByRole("button", { name: "Dune (2021)" });
  expect(screen.queryByRole("button", { name: "Dune Messiah" })).not.toBeInTheDocument();
  ```
- This changes a frozen test, so it goes back to the test writer.

### R4 · nit · test
**Where:** `client/src/routes/WatchRate.test.tsx:135-146`
**Problem:** The plan's draft is "a rating or title picked but not sent". The test only covers the
rating. An implementation that ignored an edited title (`useUnsavedChanges(rating != null)`)
would pass, and an update reload would then wipe a retyped title. The current code is right; the
test just doesn't hold it there.
**Fix:** Add one case: Change… → New film, edit the Title, and expect `hasUnsavedChanges()` to be
true.

## Round 2

**Verdict:** approve

Range `cb8845d..bf11cc3`: `47fadae` (revised frozen tests) and `bf11cc3` (the fixes). The frozen
files are unchanged since `47fadae`. The affected client files pass: `WatchRate.test`,
`WatchRate.draft.test`, `WatchRate.states.test`, `WatchesCard.test`, `Watches.test` and
`Home.watches.test`, 43 tests in all.

**Round 1 findings:**
- **R1: resolved.**
  - **The fix.** `WatchRate` uses the full-page offline, error and loading text only while there
    is no `watch` data. Once the watch has loaded, the header and `RateForm` stay mounted. Offline
    or a failed refetch shows a note above the form instead, and `RateForm` disables the three
    send buttons while offline (`WatchRate.tsx:231-263`, `:109`).
  - **The tests would catch a regression.** `WatchRate.draft.test.tsx` cuts the hub off for
    every request, not just the POST, and covers a failed refresh and an offline→online blip.
    It runs each case for two drafts (an edited title, and a film picked through Change…). It
    checks that the draft is unchanged, that a note shows, that `hasUnsavedChanges()` stays true,
    and that Log sends the same draft once the hub is back. A fix that kept the form but showed no
    note, or that left the buttons enabled offline, would fail it.
- **R2: resolved.** `WatchesCard` returns `null` on `!online || isError || !data`. The two new
  card tests cover a card that was already showing a count when the phone goes offline, and when
  a refresh fails.
- **R3: resolved.** The "films only" check now runs while the list is open, before the pick
  (`WatchRate.test.tsx:106-108`). That is the mutant I ran in round 1 (books offered too), which
  this check now fails.
- **R4: resolved.** Two new tests cover an edited title and a film picked through Change…, each
  with no rating picked, as unsaved drafts.

**Nothing nearby broke:**
- **409 outcome view.** `send()` still returns quietly on a 409. The refetched watch is not
  pending, so the page switches to `Outcome`. The frozen 409 test passes, and it asserts no
  error text and no navigation.
- **400 draft-keeping.** Unchanged, and AC3.5 passes. The form now stays mounted even if the
  post-400 refetch fails.
- **Replace navigation.** `navigate("/watches", { replace: true })` is untouched.
- **First load with no data.** The offline, 404 ("That watch doesn't exist.") and generic
  "Couldn't reach the hub." texts are the same as before, now in the `!watch` branch. The states
  tests (offline with no fetch, missing watch) pass.

One cosmetic point, not a finding: opening an already-handled watch from cache while offline shows
"…What you've picked is kept." above its outcome, where there is nothing to pick.

No findings this round.
