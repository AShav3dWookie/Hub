# Jellyfin watch logging slice 3: Hub web client

**Repo:** hub  **Branch:** feat/jellyfin-3 (off feat/jellyfin)  **B:** 46b25b8

## Goal

The phone's side of Jellyfin watches, movies only:

- **Inbox, `/watches`.** "To rate", plus a "From history" section with bulk actions.
- **Rate screen, `/watches/:id`.** Stars, Log, Log without rating, Don't log and Change…. A watch
  that was already handled shows its outcome instead.
- **Home.** A "to rate" card.
- **Settings → Devices.** The Jellyfin scope, plus each Jellyfin token's health.
- **Service worker.** The watch notification, with its poster and the "Log, no rating" and
  "Don't log" buttons, which act without opening the app.

Everything reads the hub's `/api/watches` directly. The data is server-only and online-only: it
isn't in the replica, and writes are never queued.

## Acceptance criteria

AC3.1–AC3.10, exactly as in `docs/specs/jellyfin-watch-logging/plan.md` § 3, "Slice 3".

| AC | What | Tests |
|---|---|---|
| 3.1 | inbox: newest first (the hub's order); poster or placeholder; title, year and date; row links to the rate screen; "Already logged"; nothing to rate; offline note and no fetch | 6 |
| 3.2 | From history section, kept apart from To rate; Log all unrated and Discard all, each confirmed (Cancel sends nothing); "logged N / skipped M" with the skipped still listed; no section without backfill | 5 |
| 3.3 | rate screen shows poster, title, year, date and "Logs to:" / "New:". Log needs a rating; Log 4; Log without rating; Don't log, each returning to `/watches`; Change… search offers films only; Change… → New with an edited title; a picked rating is an unsaved draft; so are an edited title and a film picked through Change… (round 1); the draft survives an unreachable hub on Log, a failed refresh and an offline blip, with the buttons disabled offline (round 1, `WatchRate.draft.test.tsx`) | 10 + 6 |
| 3.4 | a logged watch shows "Logged to" plus an entity link; a discarded one shows "Not logged"; no buttons; a 409 shows the outcome, not an error | 3 |
| 3.5 | a clash as new shows the hub's message and keeps the stars and title | 1 |
| 3.6 | card: "N to rate" (history excluded) linking to `/watches`; only history gives "M from history to review"; none, offline (no fetch) or unreachable gives nothing; a card already showing a count hides on going offline or a failed refresh (round 1); Home renders the card | 7 + 2 |
| 3.7 | Jellyfin scope offered and minted; the row shows last watch, last report and outbox; "No report yet"; other rows carry no health | 4 |
| 3.8 | push with title, image, both buttons, tag and `data.watchId`; no poster means no image; body tap opens `/watches/<id>`; other pushes unchanged | 4 |
| 3.9 | "Log, no rating" resolves `{ rating: null }` and "Don't log" discards, neither opening the app; offline, 401, 409, 500 or 404 opens `/watches/<id>` after trying; an unknown button opens it | 4 |
| 3.10 | Playwright `watches.spec.ts`: Settings token, then post, Home card, inbox, 4 stars and Log, then the entity page shows `2026-07-16` and 4 stars; Don't log leaves no log and shows "Not logged" on reopening. `mobile-layout.spec.ts` gains `/watches` and `/watches/1` | 2 + 2 routes |

**46 Vitest tests and 2 Playwright tests, plus 2 new layout routes.** State when frozen:

- **28 fail on "not implemented"** from the stubs.
- **14 fail on missing behaviour,** because nothing is wired yet: the sw push and click handling,
  Home's card, and Settings' Jellyfin scope and health.
- **4 pass already.** They are guards for current behaviour that must survive:
  - AC3.8 "a body tap opens `/watches/<id>`" (the generic `data.url` click);
  - AC3.8 "other pushes unchanged";
  - AC3.9 "an unknown button opens it";
  - AC3.6 "Home shows no card when none are pending".
- **Playwright, run once** with `E2E_SKIP_BUILD=1`: all 4 fail for the right reason.
  - Both `watches.spec` tests time out on `selectOption("jellyfin")`, because the option doesn't
    exist yet.
  - `/watches` and `/watches/1` in the layout net time out waiting for the inbox row and the
    "Don't log" button.
  - The server was stopped afterwards; nothing is left on 3100.
- The existing `sw.test.ts`, `Settings.devices.test.tsx` and `Home.test.tsx` still pass: 24/24.

Fix round 1 (`slice-3-review.md`) added 10 Vitest tests, for 56 Vitest and 2 Playwright, and tightened one:
- **R3 (AC3.3):** "Change… picks another film by search" now checks that the book "Dune Messiah" isn't offered while the results list is open, before the pick closes it.
- **R4 (AC3.3):** two draft tests in `WatchRate.test.tsx`: an edited title (Change… → New film) and a film picked through Change… each make `hasUnsavedChanges()` true with no rating picked. The plan's draft is "a rating or title picked but not sent" (§ 2.1 "Client"); a film picked by search is a picked title.
- **R1 (AC3.3), new file `WatchRate.draft.test.tsx`:** 3 cases, each run with two drafts (4 stars + an edited title; 4 stars + a film picked through Change…):
  - Log with the hub unreachable for **every** request (the POST and any refetch): the form stays with a note, the draft is intact, nothing navigates, and Log sends the draft once the hub answers again.
  - A refresh that can't reach the hub (any query invalidation, as a write elsewhere or a return to the app does): the same.
  - Offline then online: while offline the form stays with a "needs a connection" note and Log, Log without rating and Don't log are disabled; back online the note goes, the draft is intact and Log sends it.
- **R2 (AC3.6), in `WatchesCard.test.tsx`:** a card already showing "1 to rate" disappears when the phone goes offline, and when a refresh can't reach the hub.

Against I0 (cb8845d), the 8 R1/R2 tests fail (the form unmounts and the draft is lost; the card stays); the rest of the client suite passes (764). A scratch probe with the review's fixes applied passed all 30 tests in the rate and card files.

## Frozen tests

**T = 6d75f4e** (the commit that froze them).


The implementer may not edit these:

- `client/src/routes/Watches.test.tsx`
- `client/src/routes/WatchRate.test.tsx`
- `client/src/routes/WatchRate.draft.test.tsx` (round 1)
- `client/src/components/WatchesCard.test.tsx`
- `client/src/routes/Home.watches.test.tsx`
- `client/src/routes/Settings.jellyfin.test.tsx`
- `client/src/sw/sw.watches.test.ts`: the watch block, kept apart from `sw.test.ts` so that file
  stays the to-do's.
- `client/src/test/watchFixtures.ts`: `makeWatch`, `fakeWatchHub` (an in-memory `/api/watches`),
  `setOnline` and `WATCHED_DATE`.
- `tests/e2e/watches.spec.ts`
- `tests/e2e/mobile-layout.spec.ts`: only the two new `ROUTES` entries, after `/todo`.

## Stubs

Typed stubs, not wired in. Each body throws "not implemented"; keep the signatures.

- `client/src/api/watches.ts`: `WATCHES_KEY`, `watchKey(id)` and `WATCHES_HEALTH_KEY` are real.
  These hooks throw:
  - `useWatchInbox()`, `useWatch(id)`, `useWatchHealth(enabled)`;
  - `useResolveWatch()` (variables `{ id, rating, target? }`);
  - `useDiscardWatch()` (variable `id`);
  - `useBulkWatches()` (variables `BulkWatchRequest`).
- `client/src/routes/Watches.tsx`: `Watches()`.
- `client/src/routes/WatchRate.tsx`: `WatchRate()`.
- `client/src/components/WatchesCard.tsx`: `WatchesCard()`.
- `client/src/sw/watchActions.ts`: the `WatchActionDeps` and `WatchPushMessage` types and
  `watchUrl` are real. `watchNotificationOptions(message)` and
  `handleWatchAction(action, watchId, deps)` throw.

**For you to wire:**

- `App.tsx`: routes `/watches` and `/watches/:id` inside `ProtectedRoute` + `Layout`.
- `Home.tsx`: render `WatchesCard`.
- `Settings.tsx`: the Jellyfin scope and the health rows.
- `sw.ts`: route a push with `watchId` to `watchNotificationOptions`, and a click with
  `data.watchId` and an action to `handleWatchAction`.
- `server/src/scripts/seedTestData.ts`: **one pending, non-backfill watch, which must be id 1** in
  a fresh DB. Give it a poster if that's easy.
- `docs/jellyfin.md`: the user-guide part, meaning the inbox, the rate screen and the
  notification buttons.
- `CLAUDE.md`: client notes under "Jellyfin watches".

No schema change.

## Read first

- `docs/specs/jellyfin-watch-logging/plan.md`:
  - § 2.1 "Client";
  - § 3, slice 3;
  - OP-2 (the clash message) and OP-3 (what the card counts).
- `docs/jellyfin.md` and `shared/src/watches.ts`: the DTOs, `WATCH_NOTIFICATION_ACTIONS` and
  `watchPromptTitle`.
- `server/src/routes/watches.ts` and `server/src/services/watchService.ts`, for the response
  shapes and errors. Resolve answers the watch; a non-pending watch is a 409; a clash as new is a
  400 with `{ error }`; bulk answers `{ logged, discarded, skipped }`. The push payload is
  `sendWatchPrompt`'s.
- `CLAUDE.md`:
  - "Client": mobile-first, the `ui.tsx` classes, 44px tap targets, `useUnsavedChanges`;
  - "Push notifications": the service worker isn't registered under `vite dev`;
  - "Tests".
- Code to reuse:
  - `client/src/api/todo.ts`: the online-only query plus `useMutation` +
    `refreshAfterMutation` pattern to copy.
  - `client/src/components/TodayTodoCard.tsx`: an online-only card that hides itself.
  - `client/src/sw/todoActions.ts` and the `sw.ts` push and click routing.
  - `client/src/api/hooks.ts` `useEntityAutocomplete("movie", q)` (the local replica) and the
    suggestion list in `client/src/routes/LogAddForm.tsx`.
  - `client/src/components/StarRating.tsx`.
  - `client/src/lib/unsavedChanges.ts`.
  - `Settings.tsx`'s `relativeTime()` and `DevicesSection`.

## Done steps

1. Hub's check, from Git Bash: `npm run build && npm run lint && npm run typecheck:parity && npm run
   test:coverage && npm run test:parity`. Client coverage thresholds must hold. `src/sw/**` is
   excluded from coverage, but the sw tests still run.
2. `npm run test:e2e` (port 3100), the whole suite. It must include `watches.spec.ts` and the
   layout net, now with `/watches` and `/watches/1`. The seed's pending watch shows on Home, so
   check that no other spec's expectations about Home changed. Kill any `serve.mjs` or Playwright
   process afterwards, and leave nothing on 3100.
3. No parity change: no synced field or replica read. Push on a real phone waits for slice 4's
   real run.

## Notes for the implementer

**The UI contract the tests use** (roles and accessible names):

- **Inbox:**
  - `<section aria-label="To rate">` (the name must match `/to rate/i`) holds one **link per
    watch** to `/watches/<id>`. The link's text contains the title, the year, the watched date,
    and "Already logged" when flagged.
  - The poster is an `<img src={posterUrl}>` inside the link. With no poster, use a placeholder
    that isn't an `<img>` without a `src`.
  - With nothing pending, show "Nothing to rate" (matched by `/nothing to rate/i`).
  - Offline, show text matching `/needs a connection/i`, and don't fetch.
- **From history:**
  - `<section aria-label="From history">`, rendered only when there is backfill. It has the
    buttons "Log all unrated" and "Discard all".
  - Each button first shows a confirm step inside the section, with the buttons **"Confirm"** and
    **"Cancel"**.
  - Bulk sends `{ action: "log" }` or `{ action: "discard" }` with **no `ids`**: the hub skips the
    flagged ones.
  - Afterwards, show text matching `/logged 2\b/i` and `/skipped 1\b/i`, for example "Logged 2 ·
    skipped 1 already logged". The flagged watches stay listed.
- **Watched date:** any of `15 Dec`, `Dec 15`, `15/12/2026` or `2026-12-15`, for
  2026-12-15T20:00Z. Use the local day.
- **Rate screen:**
  - **Header:** an `h1` containing the title; the year; the watched date; and the
    `<img src={posterUrl}>` when there is one.
  - **Target:**
    - "Logs to: <entity title>" when the hub suggests an entity, otherwise "New: <title>".
    - A button whose name matches `/Change/` ("Change…") opens:
      - a textbox **"Search films"**, whose suggestions are buttons named by the entity title,
        movies only, from `useEntityAutocomplete("movie", q)`;
      - a button **"New film"**, which shows a textbox **"Title"** prefilled with the watch's
        title. The target line then reads "New: <title as typed>".
  - **Sending:**
    - Stars use `StarRating`: radios "1 star"…"5 stars" in a radiogroup named "Rating".
    - Buttons: **"Log"** (exact name; disabled until a rating is picked), **"Log without
      rating"** and **"Don't log"**. Each returns to `/watches` on success.
    - The resolve body is `{ rating, target? }`, where `target` is omitted or
      `{ type: "suggested" }` (the fake treats both the same), `{ type: "entity", entityId }`, or
      `{ type: "new", title }`.
- **Already handled:**
  - Logged: "Logged to" plus a link (named by the entity title) to `/entity/<id>`.
  - Discarded: "Not logged" (exact text).
  - In both cases, no Log buttons and no star radiogroup.
  - A **409** on submit means refetch the watch and show its outcome. Show no error, no toast text
    matching `/already logged|409|couldn't|error/i`, and don't navigate.
- **400 on submit:** show the hub's `error` text on the screen. Keep the picked stars and the
  Title field, and stay on the screen.
- **Draft:** `useUnsavedChanges(dirty)`, where dirty means a rating is picked or a title is
  edited and not yet sent. `hasUnsavedChanges()` must be false before picking and after unmount.
  - Round 1: a film picked through Change… counts too.
  - Round 1 (R1): once the watch has loaded, keep the form mounted. Show going offline or a failed
    refetch as a note above it: "needs a connection" offline, and, when the hub can't be
    reached, a `role="alert"` whose text matches `/reach the hub|connection|offline/i` (the
    existing "Couldn't reach the hub." does). While offline, disable Log, Log without rating and Don't log.
    The full-page offline or error text is only for when there's no data yet.
- **Card, round 1 (R2):** hide the card when offline or on a failed refetch, even with cached data.
- **Card (`WatchesCard`):**
  - A link to `/watches` named `/N to rate/`, counting `toRate` only.
  - With only backfill pending, `/M from history to review/`.
  - Nothing at all when none are pending, offline (don't fetch) or the hub is unreachable.
- **Settings:**
  - The scope `<select>` named "What the token can do" gains `<option value="jellyfin">` whose
    label contains "Jellyfin".
  - **Jellyfin rows** (the `<li>`) contain:
    - "Last watch <relativeTime>", for example "Last watch 2 hours ago", from `lastWatchAt`;
    - "Last report <relativeTime>", for example "Last report 5 min ago";
    - "N queued", "N dead letter(s)" and the last error, from the report whose `tokenId` is that
      token's id;
    - "No report yet" when no such report exists.
  - Non-Jellyfin rows carry none of this.
  - Fetch `/api/watches/health` only when a Jellyfin token exists (`useWatchHealth(enabled)`).
- **Service worker:**
  - **Push options:** `title` = message title, `body`, `tag` (`watch:<id>`), `image` (only when
    the message has one), `actions` = the two buttons, `data` containing
    `{ url: "/watches/<id>", watchId }`.
  - **Buttons:** `log-unrated` sends `POST /api/watches/<id>/resolve` with body
    `{ rating: null }`, `credentials: "include"`; `discard` sends `POST /api/watches/<id>/discard`.
    Success opens nothing.
  - **Failures:** a throw or any non-2xx calls `openApp("/watches/<id>")`. So does an unknown
    action or a body tap, with no fetch.
  - The tests mock `self.clients.matchAll` to return no windows, so `openApp` uses `openWindow`.
- **Writes:** copy `api/todo.ts`, meaning `useMutation` + `refreshAfterMutation` and never
  `useRefreshingMutation`, because they can't be queued. Invalidate `WATCHES_KEY` and the watch's
  key, so the inbox drops a resolved row. The tests mock `refreshAfterMutation` to invalidate
  every query, as `TodayTodoCard.test.tsx` does.
- **Online state:** the tests stub `navigator.onLine`. Read it through `useOnlineStatus()`, and
  give every watch query `enabled: online`.
- **The e2e date:** `watchedAt` 2026-07-15T23:30Z must log as **2026-07-16**, the London local day
  that slice 1's resolve already produces. The entity page shows it through `formatLogDate`.

## Open points

1. **New test files, not additions to existing ones.** The plan named additions to `Home.test.tsx`,
   `Settings.devices.test.tsx` and `sw.test.ts`. I put the new tests in separate files
   (`Home.watches`, `Settings.jellyfin`, `sw.watches`), so the frozen set doesn't freeze unrelated
   existing tests.
2. **The confirm step is pinned to "Confirm" / "Cancel".** The plan only says "confirmed first".
   The test needs a name to press.
3. **The seed's pending watch must be id 1,** for the layout route `/watches/1`. It also adds one
   to Home's count in every e2e spec: none of the current specs assert on that, but check when
   you run the suite.

## Implementation notes

**Check green:** build, lint, typecheck:parity, test:coverage and test:parity all pass. The full
`npm run test:e2e` passes (111 tests), including `watches.spec.ts` (2) and the layout net with
`/watches` and `/watches/1`. Nothing left on 3100. No other spec's Home expectations changed with the
seeded watch. The two layout screenshots (`watches.png`, `watches-1.png`) look right on the phone
viewport: the row and the rate screen fit with no overflow, the buttons are full-width 44px targets and
the stars are 44px.

**Built, file by file**

- `client/src/api/watches.ts`: the hooks. Queries are `enabled: online`, `retry: false`; the three writes
  are `useMutation` with `onSettled` invalidating `WATCHES_KEY` and the watch's key, then
  `refreshAfterMutation` (the new log reaches the replica by sync).
- `client/src/lib/watchDate.ts` (+ test): `formatWatchedDate`, the phone's local day as `YYYY-MM-DD`, the
  same style the app shows log dates in.
- `client/src/components/WatchPoster.tsx`: the poster `<img alt="">`, or a Film-icon tile with no `<img>`.
- `client/src/routes/Watches.tsx`: the inbox. "To rate" and a `From history` section (only with backfill)
  whose two buttons each show an inline Confirm / Cancel. Bulk sends no `ids`. The result line
  ("Logged 2 · skipped 1 already logged", "Discarded N") sits at page level so it survives the section
  disappearing after Discard all.
- `client/src/routes/WatchRate.tsx`: header (poster, h1, year, date), the target card ("Logs to:" /
  "New:" and Change…), stars, Log / Log without rating / Don't log. Change… opens a "Search films"
  box (`useEntityAutocomplete("movie", q)`), plus "New film" (shows the Title field) and "Use
  suggestion". A 409 returns quietly and the refetch shows the outcome; any other error shows its
  message (a network failure: "Couldn't reach the hub…"). Success navigates to `/watches` with
  `replace`, so Back doesn't land on a handled watch.
- `client/src/components/WatchesCard.tsx`: a `ROW_LINK` with "N to rate" or "M from history to review".
- `client/src/routes/Settings.tsx`: Jellyfin scope option, placeholder and "paste into the plugin" text,
  a Film icon, and `JellyfinHealth` rows; `useWatchHealth` only runs when a Jellyfin token exists.
- `client/src/sw/watchActions.ts` and `sw.ts`: `watchNotificationOptions`, `handleWatchAction`, and the
  push and click routing for `watchId`.
- `App.tsx`, `Home.tsx`: the two routes and the card (under the heading).
- `server/src/scripts/seedTestData.ts`: one pending, non-backfill watch ("Challengers", 2024, with a
  generated poster) through `receiveWatch`, as the last seed step so it is id 1.
- `docs/jellyfin.md` ("On the phone") and `CLAUDE.md` (Jellyfin watches → Client).
- `client/src/routes/WatchRate.states.test.tsx` (mine, not frozen): offline, a missing watch, and the hub
  unreachable on submit.

**Where the spec was silent**

- The inbox heading is "Watched on Jellyfin"; the poster tile is 48x72 in rows and 96x144 on the rate
  screen.
- The watched date is shown as the local `YYYY-MM-DD` (matches `WATCHED_DATE`), not a locale string.
- The draft counts a picked rating, an edited title, or a film picked through Change… (the last is my
  addition: it is also input a reload would lose). It only counts while the watch is pending.
- The Jellyfin row's last error is appended to the outbox line ("3 queued · 1 dead letter · <error>"),
  because the frozen test's `/1 dead letter\b/` needs a non-word character after "letter".
- A `"new"` target always sends the title, even unedited; "suggested" is sent explicitly.

**Deviations from the plan:** none. No test concerns.

## Review responses

Round 1, against the frozen tests at T = 47fadae.

- **R1 (should, code): fixed.** `WatchRate` now returns the full-page offline / error / loading text only
  while there is no `watch` data. Once it has loaded, the header and `RateForm` stay mounted whatever
  happens next. Offline shows "Logging this needs a connection to the hub. What you've picked is kept."
  above the form, and `RateForm` takes an `online` prop that disables Log, Log without rating and
  Don't log. A failed refetch (`isError` with data) shows a `role="alert"` "Couldn't reach the hub to
  refresh this…" above the form. A failed POST still shows its own message inside the form. The draft
  (stars, edited title, picked film) is never unmounted, so Log sends it once the hub answers. The 6
  cases in `WatchRate.draft.test.tsx` pass.
- **R2 (should, code): fixed.** `WatchesCard` reads `useOnlineStatus()` and `isError` and returns
  `null` when offline, errored or without data, so a card that already showed a count hides. The 2 new
  cases in `WatchesCard.test.tsx` pass.
- **R3, R4 (test findings):** handled by the test writer; the revised frozen tests pass unchanged.
  My own `WatchRate.states.test.tsx` (hub down only for the POST) still passes and is not
  contradicted by the new draft file, which covers the all-requests-down case.

**Check:** build, lint, typecheck:parity, test:coverage and test:parity green. The full `npm run test:e2e` passes (111 tests), and the `/watches/1` screenshot is unchanged: online, so the form looks as before and no note shows. Nothing left on 3100.
