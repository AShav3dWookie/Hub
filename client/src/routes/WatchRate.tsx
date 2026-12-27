import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import type { PendingWatchDTO, ResolveWatchTarget } from "@logger/shared";
import { ApiError } from "../api/client.js";
import { useEntityAutocomplete } from "../api/hooks.js";
import { useOnlineStatus } from "../api/localHooks.js";
import { useDiscardWatch, useResolveWatch, useWatch } from "../api/watches.js";
import { StarRating } from "../components/StarRating.js";
import { WatchPoster } from "../components/WatchPoster.js";
import {
  CARD_ACTION_CLASS,
  CARD_CLASS,
  FIELD_CLASS,
  PRIMARY_BUTTON_CLASS,
  SECONDARY_BUTTON_CLASS,
} from "../components/ui.js";
import { useUnsavedChanges } from "../lib/unsavedChanges.js";
import { seasonLabel } from "../lib/season.js";
import { formatWatchedDate } from "../lib/watchDate.js";

/** Where the log will go: the hub's suggestion, a film picked by search, or a new one. */
type Choice =
  | { kind: "suggested" }
  | { kind: "entity"; id: number; title: string }
  | { kind: "new"; title: string };

function toTarget(choice: Choice): ResolveWatchTarget {
  if (choice.kind === "entity") return { type: "entity", entityId: choice.id };
  if (choice.kind === "new") return { type: "new", title: choice.title };
  return { type: "suggested" };
}

function WatchHeader({ watch }: { watch: PendingWatchDTO }) {
  return (
    <div className="flex items-start gap-4">
      <WatchPoster watch={watch} className="h-36 w-24" />
      <div className="flex min-w-0 flex-col gap-1">
        <h1 className="break-words text-2xl font-semibold">{watch.title}</h1>
        <p className="text-sm text-slate-500 dark:text-slate-400">
          {watch.kind === "tv_season" && watch.season != null
            ? `${seasonLabel(watch.season)} · `
            : watch.year != null && `${watch.year} · `}
          {formatWatchedDate(watch.watchedAt)}
        </p>
      </div>
    </div>
  );
}

/**
 * The search behind Change…: the replica's films (or, for a season, shows) only, so a book or a
 * film of the same name isn't offered.
 */
function EntityPicker({
  kind,
  onPick,
}: {
  kind: PendingWatchDTO["kind"];
  onPick: (entity: { id: number; title: string }) => void;
}) {
  const [q, setQ] = useState("");
  const noun = kind === "tv_season" ? "shows" : "films";
  const { data: suggestions } = useEntityAutocomplete(kind === "tv_season" ? "tv" : "movie", q);
  return (
    <div className="flex flex-col gap-2">
      <input
        type="text"
        aria-label={`Search ${noun}`}
        placeholder={`Search your ${noun}`}
        value={q}
        onChange={(e) => setQ(e.target.value)}
        autoFocus
        className={`w-full ${FIELD_CLASS}`}
      />
      {suggestions && suggestions.length > 0 && (
        <ul className="overflow-hidden rounded-md border border-slate-200 dark:border-slate-700">
          {suggestions.map((s) => (
            <li key={s.id}>
              <button
                type="button"
                onClick={() => onPick(s)}
                className="flex min-h-[44px] w-full items-center px-3 py-2 text-left hover:bg-slate-100 dark:text-white dark:hover:bg-slate-700"
              >
                {s.title}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** What became of a watch that isn't pending: where it was logged, or that it wasn't. */
function Outcome({ watch }: { watch: PendingWatchDTO }) {
  return (
    <div className={CARD_CLASS}>
      {watch.status === "logged" && watch.entity ? (
        <p className="dark:text-white">
          Logged to{" "}
          <Link to={`/entity/${watch.entity.id}`} className="font-medium underline">
            {watch.entity.title}
          </Link>
        </p>
      ) : (
        <p className="dark:text-white">Not logged</p>
      )}
    </div>
  );
}

function RateForm({ watch, online }: { watch: PendingWatchDTO; online: boolean }) {
  const navigate = useNavigate();
  const resolve = useResolveWatch();
  const discard = useDiscardWatch();
  const [rating, setRating] = useState<number | null>(null);
  const [choice, setChoice] = useState<Choice>({ kind: "suggested" });
  const [changing, setChanging] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Offline nothing can be sent, but the draft stays: the buttons just wait for the connection.
  const busy = resolve.isPending || discard.isPending || !online;
  const titleEdited = choice.kind === "new" && choice.title !== watch.title;
  // A rating, a title or a film picked and not yet sent: a reload would throw it away.
  useUnsavedChanges(rating != null || titleEdited || choice.kind === "entity");

  const targetLine =
    choice.kind === "entity"
      ? `Logs to: ${choice.title}`
      : choice.kind === "new" || !watch.entity
        ? `New: ${choice.kind === "new" ? choice.title : watch.title}`
        : `Logs to: ${watch.entity.title}`;

  /** Back to the inbox on success. A 409 means it was handled meanwhile: the refetched outcome shows instead. */
  async function send(run: () => Promise<unknown>) {
    setError(null);
    try {
      await run();
      navigate("/watches", { replace: true });
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) return;
      setError(e instanceof ApiError ? e.message : "Couldn't reach the hub; try again when you're online");
    }
  }

  const submit = (nextRating: number | null) =>
    send(() => resolve.mutateAsync({ id: watch.id, rating: nextRating, target: toTarget(choice) }));

  return (
    <div className="flex flex-col gap-4">
      <div className={`flex flex-col gap-3 ${CARD_CLASS}`}>
        <p className="break-words text-sm dark:text-white">{targetLine}</p>
        {choice.kind === "new" && (
          <label className="flex flex-col gap-1">
            <span className="text-sm font-medium dark:text-slate-200">Title</span>
            <input
              type="text"
              value={choice.title}
              onChange={(e) => setChoice({ kind: "new", title: e.target.value })}
              className={`w-full ${FIELD_CLASS}`}
            />
          </label>
        )}
        {changing ? (
          <div className="flex flex-col gap-2">
            <EntityPicker
              kind={watch.kind}
              onPick={(entity) => {
                setChoice({ kind: "entity", ...entity });
                setChanging(false);
              }}
            />
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => {
                  setChoice({ kind: "new", title: watch.title });
                  setChanging(false);
                }}
                className={SECONDARY_BUTTON_CLASS}
              >
                {watch.kind === "tv_season" ? "New show" : "New film"}
              </button>
              <button
                type="button"
                onClick={() => {
                  setChoice({ kind: "suggested" });
                  setChanging(false);
                }}
                className={SECONDARY_BUTTON_CLASS}
              >
                Use suggestion
              </button>
            </div>
          </div>
        ) : (
          <button type="button" onClick={() => setChanging(true)} className={CARD_ACTION_CLASS}>
            Change…
          </button>
        )}
      </div>

      <div className="flex flex-col gap-1">
        <span className="text-sm font-medium dark:text-slate-200">Rating</span>
        <StarRating value={rating} onChange={setRating} />
      </div>

      {error && (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          {error}
        </p>
      )}

      <div className="flex flex-col gap-2">
        <button type="button" disabled={busy || rating == null} onClick={() => submit(rating)} className={PRIMARY_BUTTON_CLASS}>
          Log
        </button>
        <button type="button" disabled={busy} onClick={() => submit(null)} className={CARD_ACTION_CLASS}>
          Log without rating
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => send(() => discard.mutateAsync(watch.id))}
          className={CARD_ACTION_CLASS}
        >
          Don&apos;t log
        </button>
      </div>
    </div>
  );
}

/**
 * `/watches/:id`: rate one watch. Poster, title, year and watched date; where it will log ("Logs
 * to: <entity>" or "New: <title>") with **Change…**; stars; **Log**, **Log without rating** and
 * **Don't log**, each returning to `/watches`. A watch that is no longer pending shows its outcome
 * instead of the buttons. Holds a draft, so it calls `useUnsavedChanges`.
 */
export function WatchRate() {
  const { id } = useParams();
  const online = useOnlineStatus();
  const { data: watch, isError, error } = useWatch(Number(id));

  // Once the watch has loaded the form stays on screen whatever happens next (offline, a refresh
  // that fails): it holds a draft, and a note above it says what's wrong instead. The full-page
  // text is only for when there is nothing to show yet.
  if (!watch) {
    return (
      <div className="flex flex-col gap-6">
        {!online ? (
          <p className="text-sm text-slate-500 dark:text-slate-400">Rating a watch needs a connection to the hub.</p>
        ) : isError ? (
          <p role="alert" className="text-sm text-red-600 dark:text-red-400">
            {error instanceof ApiError && error.status === 404 ? "That watch doesn't exist." : "Couldn't reach the hub."}
          </p>
        ) : (
          <p className="text-sm text-slate-500 dark:text-slate-400">Loading…</p>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <WatchHeader watch={watch} />
      {!online ? (
        <p className="text-sm text-slate-500 dark:text-slate-400">
          Logging this needs a connection to the hub.
          {watch.status === "pending" && " What you've picked is kept."}
        </p>
      ) : isError ? (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          Couldn&apos;t reach the hub to refresh this.
          {watch.status === "pending" && " What you've picked is kept."}
        </p>
      ) : null}
      {watch.status === "pending" ? <RateForm key={watch.id} watch={watch} online={online} /> : <Outcome watch={watch} />}
    </div>
  );
}
