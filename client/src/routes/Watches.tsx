import { useState } from "react";
import { Link } from "react-router-dom";
import type { PendingWatchDTO, WatchProgressDTO } from "@logger/shared";
import { useOnlineStatus } from "../api/localHooks.js";
import { useBulkWatches, useWatchInbox } from "../api/watches.js";
import { DANGER_BUTTON_CLASS, PRIMARY_BUTTON_SM_CLASS, ROW_LINK, SECONDARY_BUTTON_SM_CLASS, SECTION_HEADING } from "../components/ui.js";
import { WatchPoster } from "../components/WatchPoster.js";
import { seasonLabel } from "../lib/season.js";
import { formatWatchedDate } from "../lib/watchDate.js";

function WatchRow({ watch }: { watch: PendingWatchDTO }) {
  return (
    <li>
      <Link to={`/watches/${watch.id}`} className={ROW_LINK}>
        <span className="flex min-w-0 items-center gap-3">
          <WatchPoster watch={watch} className="h-[72px] w-12" />
          <span className="flex min-w-0 flex-col">
            {/* The trailing space keeps "Severance S2" reading as one phrase in the link's text. */}
            <span className="break-words font-medium dark:text-white">{`${watch.title} `}</span>
            <span className="text-xs text-slate-500 dark:text-slate-400">
              {watch.kind === "tv_season" && watch.season != null
                ? `${seasonLabel(watch.season)} · `
                : watch.year != null && `${watch.year} · `}
              {formatWatchedDate(watch.watchedAt)}
            </span>
            {watch.alreadyLogged && (
              <span className="text-xs font-medium text-amber-700 dark:text-amber-400">Already logged</span>
            )}
          </span>
        </span>
      </Link>
    </li>
  );
}

/** Seasons part-watched, from the hub's `inProgress` (newest report first): "Severance S2 · 4 of 10". */
function InProgress({ rows }: { rows: WatchProgressDTO[] }) {
  return (
    <section aria-label="In progress" className="flex flex-col gap-3">
      <h2 className={SECTION_HEADING}>In progress</h2>
      <ul className="flex flex-col gap-1 text-sm dark:text-white">
        {/* Keyed by position: the rows carry no series id, and two series can share a title. */}
        {rows.map((row, index) => (
          <li key={index}>
            {`${row.seriesTitle} ${seasonLabel(row.season)} · ${row.watched} of ${row.total}`}
          </li>
        ))}
      </ul>
    </section>
  );
}

type BulkAction = "log" | "discard";

/**
 * Backfill: films the plugin found in Jellyfin's history, kept apart so a long back catalogue
 * doesn't bury what was just watched. Log all unrated and Discard all each ask first; with no
 * `ids` the hub skips the ones that already have a log.
 */
function FromHistory({
  watches,
  onDone,
}: {
  watches: PendingWatchDTO[];
  onDone: (message: string) => void;
}) {
  const bulk = useBulkWatches();
  const [confirming, setConfirming] = useState<BulkAction | null>(null);

  async function run(action: BulkAction) {
    setConfirming(null);
    try {
      const result = await bulk.mutateAsync({ action });
      if (action === "discard") {
        onDone(`Discarded ${result.discarded}`);
      } else {
        onDone(`Logged ${result.logged}${result.skipped > 0 ? ` · skipped ${result.skipped} already logged` : ""}`);
      }
    } catch {
      onDone("Couldn't reach the hub; nothing was changed");
    }
  }

  return (
    <section aria-label="From history" className="flex flex-col gap-3">
      <h2 className={SECTION_HEADING}>From history</h2>
      {confirming ? (
        <div className="flex flex-col gap-2 text-sm">
          <p className="text-slate-600 dark:text-slate-300">
            {confirming === "log"
              ? "Log every film below with no rating? Ones that already have a log are skipped."
              : "Discard every film below without logging it?"}
          </p>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => run(confirming)}
              className={confirming === "discard" ? DANGER_BUTTON_CLASS : PRIMARY_BUTTON_SM_CLASS}
            >
              Confirm
            </button>
            <button type="button" onClick={() => setConfirming(null)} className={SECONDARY_BUTTON_SM_CLASS}>
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            disabled={bulk.isPending}
            onClick={() => setConfirming("log")}
            className={PRIMARY_BUTTON_SM_CLASS}
          >
            Log all unrated
          </button>
          <button
            type="button"
            disabled={bulk.isPending}
            onClick={() => setConfirming("discard")}
            className={SECONDARY_BUTTON_SM_CLASS}
          >
            Discard all
          </button>
        </div>
      )}
      <ul className="flex flex-col gap-2">
        {watches.map((watch) => (
          <WatchRow key={watch.id} watch={watch} />
        ))}
      </ul>
    </section>
  );
}

/**
 * `/watches`: the Jellyfin inbox. "To rate" (pending, newest first, each linking to its rate
 * screen), then "From history" (backfill) with "Log all unrated" and "Discard all", each confirmed
 * first. Online-only: offline it says it needs a connection rather than showing a stale list.
 */
export function Watches() {
  const online = useOnlineStatus();
  const { data, isError, isPending } = useWatchInbox();
  const [outcome, setOutcome] = useState<string | null>(null);

  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-2xl font-semibold">Watched on Jellyfin</h1>

      {!online ? (
        <p className="text-sm text-slate-500 dark:text-slate-400">
          Rating your watches needs a connection to the hub.
        </p>
      ) : isError ? (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          Couldn&apos;t reach the hub.
        </p>
      ) : isPending ? (
        <p className="text-sm text-slate-500 dark:text-slate-400">Loading…</p>
      ) : (
        <>
          {outcome && (
            <p role="status" className="text-sm text-slate-600 dark:text-slate-300">
              {outcome}
            </p>
          )}
          <section aria-label="To rate" className="flex flex-col gap-3">
            <h2 className={SECTION_HEADING}>To rate</h2>
            {data.toRate.length === 0 ? (
              <p className="text-sm text-slate-500 dark:text-slate-400">Nothing to rate.</p>
            ) : (
              <ul className="flex flex-col gap-2">
                {data.toRate.map((watch) => (
                  <WatchRow key={watch.id} watch={watch} />
                ))}
              </ul>
            )}
          </section>
          {data.inProgress.length > 0 && <InProgress rows={data.inProgress} />}
          {data.backfill.length > 0 && <FromHistory watches={data.backfill} onDone={setOutcome} />}
        </>
      )}
    </div>
  );
}
