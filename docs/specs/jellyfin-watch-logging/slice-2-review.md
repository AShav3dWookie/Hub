# Jellyfin watch logging slice 2 review: round 1

**Verdict:** changes needed

Range reviewed: `jellyfin-hub-logger` 7bd8c55..c88e8d7 (tests 3a92ec4, implementation c88e8d7).
The check is green here as well: `scripts/dotnet.sh test Jellyfin.Plugin.HubLogger.slnx` gives 147
passed, 6 skipped (the contract tests) and 0 failed. I didn't re-run the e2e and contract suites,
because no finding depends on them.

### R1 · should · code
**Where:** `src/Jellyfin.Plugin.HubLogger/Delivery/Outbox.cs:75-76, 245-251, 306-318`, driven by
`Import/HistoryImport.cs:283-293`.

**Problem:** Every `Enqueue` and every successful send calls `Save()`, which serialises the
**whole** queue, posters included (about 100 kB of base64 each), rewrites `outbox.json`, and holds
`_gate` while it does. So building a queue of N events costs O(N²) bytes of disk writes, and
draining it costs the same again. History import (F13, "every played movie") is the path that builds
long queues. It runs inside the HTTP request. Any live `PlaybackStopped` that arrives in the
meantime waits on `_gate` behind a multi-MB write. That is not the network, but it is a
synchronous wait on Jellyfin's event path.

**Failure scenario:** I measured it with the built plugin DLL and a hub that answers 503, using a
scratch harness outside the repo. Each event carried a 75 kB poster (a 400×600 JPEG at quality 80).
Importing 500 films gave a 50 MB `outbox.json` and wrote **12.6 GB** to disk in total (100: 0.5 GB,
300: 4.5 GB, 500: 12.6 GB). That took 12.7 s on this PC's SSD. The cost grows with the square of
the library:
- 1,500 films is about 110 GB written by the import, and about another 110 GB as the drain removes
  the events one by one. All of it lands on the NAS's Jellyfin config dataset.
- On spinning disks that is minutes of continuous writes inside the Import request, plus the
  matching wear.

It happens whenever the hub is unreachable, paused on "token rejected" or slower than the import. It
also happens on every rerun: Jellyfin has already cached the posters, so enqueueing outruns the
drain. A rerun re-queues every delivered film, because de-dup only covers queued and dead-lettered
keys. The config page tells the user the opposite (`configPage.html:44`: "Safe to run again: films
already sent are not repeated."). They are all re-sent, posters included, and the hub answers 200.

**Fix:** Make a save cost O(1) in the queue length. Either:
- keep each poster in its own file beside the outbox (for example `outbox/posters/<sha of key>.b64`,
  written on enqueue and deleted on remove or drop), so `outbox.json` holds only small records; or
- store one file per event, ordered by a sequence number.

A batch enqueue for import (one `Save` per run, on the concrete `Outbox` so the frozen `IOutbox`
and `RecordingOutbox` are untouched) fixes the import half but not the drain half. Also correct the
page's "Safe to run again" text, saying that already-sent films are re-sent and the hub ignores the
repeats. Add an internal test that pins the property: for example, the file size after enqueueing N
posterless records stays O(N), and a poster isn't rewritten on later saves.

---

Checked, no finding:
- **Event path:** `PlaybackWatcher` does no network work. It filters on `PlayedToCompletion`, then
  `Movie`, then the tracked user among all `Users`, and reads the configuration on every event.
  `HandlerDoesNotWaitOnTheHub` would fail if the handler synchronously drained the queue.
- **Status table:**
  - 201/200 remove the event.
  - 400 dead-letters it, and the queue carries on.
  - 401/403 pause the queue until `Resume`.
  - 413 resends without the poster in the same drain; a second 413 dead-letters it.
  - 5xx, network errors and timeouts keep the event's place and back off 30 s, doubling to a
    900 s cap. A success resets the backoff and `Resume` clears it.
  - Unlisted statuses are transient.
  - Only the worker calls `DrainAsync`, and its wake-up channel holds one pending signal, so no
    wake-up is lost.
- **Persistence:** the file is written to a temp file and moved into place. An unreadable file is
  set aside. The data folder is `plugins/Jellyfin.Plugin.HubLogger/` (confirmed from the e2e state),
  which survives a version update.
- **eventKey:** there is one function (`EventKeys`). Unspecified-kind times are taken as UTC and
  truncated to whole seconds. The live and import keys are equal in the unit tests and in real
  Jellyfin (`import.spec` AC2.2).
- **Wire format:** camelCase. Every null is written except `poster`
  (`[JsonIgnore(WhenWritingNull)]`). This matches `watchEventSchema` and `pluginPingSchema` on hub
  `feat/jellyfin`. The golden fixture `DeepEquals` and the real-hub contract run would both catch a
  `"poster": null`.
- **Poster:** made by `IImageProcessor.ProcessImage` with `MaxWidth`/`MaxHeight` 600 and JPEG only.
  Only a local primary image that exists is used, and any failure or non-JPEG output gives no
  poster. No image library is bundled.
- **Admin-only endpoints and the token:**
  - Every `/HubLogger/*` route requires `RequiresElevation`; the e2e checks 403 for a non-admin and
    401 anonymous.
  - Jellyfin 12.4's `PluginsController` carries class-level `[Authorize(Policy="RequiresElevation")]`
    (read from `Jellyfin.Api.dll` metadata), so a non-admin can't read `HubToken` through
    `GET /Plugins/{id}/Configuration`.
  - The token is never logged, and it isn't in any error string.
- **Release:** `release.yaml` runs only on a pushed `v*` tag, and no remote exists. `release.sh`
  refuses unless HEAD carries the version tag and that release doesn't exist yet. `test.yaml`
  publishes nothing. The four scripts are committed as 100755.

## Round 2

**Verdict:** approve

Range reviewed: `jellyfin-hub-logger` c88e8d7..c59bef9 (`Outbox.cs`, `OutboxBehaviourTests.cs`, the
config page and README text). The check is green here as well: 151 passed, 6 skipped, 0 failed, and
the build has 0 warnings. No frozen test file has changed since 3a92ec4.

### R1: resolved
The outbox now keeps one file per event, in `outbox/queue/<seq>.json` and `outbox/dead/<seq>.json`.
Every operation writes or deletes exactly one file. I re-ran the round 1 scratch benchmark against
the new DLL, with the same 500 films, 75 kB posters and a hub answering 503:
- **Import:** 0.3 s. The folder holds 50.2 MB, and that is everything written, against 12.6 GB
  before.
- **Restart:** with the hub up, a restart loads all 500, refuses a re-enqueue of a loaded key, and
  drains all 500 in order. It leaves no files behind.
- **Page and README:** both now say correctly that a rerun re-sends delivered films and the hub
  ignores them.

### Nearby checks: no new findings
- **Crash safety:**
  - Every write goes to a `.tmp` and is then moved into place. `Load` deletes leftover `.tmp`
    files. Those writes were never reported as queued, or, for a 413 rewrite or a park, the original
    queue file still stands.
  - A crash between Park's two steps (dead file written, queue file not yet deleted) leaves both.
    `Load` reads the queue folder first, so the queue copy wins and the event is resent. That is
    at-least-once delivery: the hub answers 400 again, or 200.
  - A crash between Retry's two steps leaves the new queue file, which wins, and the old dead file,
    which `Load` deletes.
  - An unreadable file is set aside on its own; the rest of the outbox still loads.
- **Order under concurrent enqueue:**
  - The key and sequence number are reserved under the lock and the file is written outside it.
    The event is then inserted in sequence order, and the drain removes events by reference.
  - Stress run: 8 producers × 200 enqueues while a drain loop ran against a hub answering 201.
    Result: 1,601 posts, all distinct, with each producer's order kept and no files left over.
  - The same key raced from 8 threads was accepted once and posted once.
  - The only reordering possible is between two enqueues that are both still in progress. Neither
    has returned yet, so neither has a defined order.
- **Restart and de-dup:**
  - The key set is rebuilt from both folders, and `_lastSequence` is the highest number on disk.
  - A key stays reserved from enqueue, through any dead-lettering, until it is delivered or
    dropped.
  - The frozen tests for restart and de-dup pass unchanged.
- **Paths:**
  - The folder comes from `Path.Combine(GetDirectoryName(filePath), GetFileNameWithoutExtension(filePath))`,
    and file names are 12-digit numbers matched by `*.json`; `*.json` doesn't match `.json.tmp` or
    `.json.unreadable`.
  - The latest e2e state shows the layout working inside the Linux Jellyfin container:
    `/config/plugins/Jellyfin.Plugin.HubLogger/outbox/{queue,dead}`. That folder survives a plugin
    update.
  - The unit tests run in the Linux SDK container.
