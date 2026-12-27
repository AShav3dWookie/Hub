import { parseSeason, seasonLabel } from "../lib/season.js";
import { useEffect, useState } from "react";
import {
  CARD_ACTION_CLASS,
  CARD_ACTION_DANGER_CLASS,
  DANGER_BUTTON_CLASS,
  FIELD_CLASS,
  PRIMARY_BUTTON_SM_CLASS,
  SECONDARY_BUTTON_CLASS,
  SECONDARY_BUTTON_SM_CLASS,
} from "../components/ui.js";
import { useParams, Navigate, Link } from "react-router-dom";
import type { PersonTagInput, LogDTO, LoggableCategory } from "@logger/shared";
import { CATEGORY_META, CATEGORY_FIELDS } from "@logger/shared";
import { useEntityDetail, useUpdateLog, useDeleteLog } from "../api/hooks.js";
import { formatLogDate } from "../lib/formatLogDate.js";
import { StarRating } from "../components/StarRating.js";
import { PersonLinks } from "../components/PersonLinks.js";
import { PeopleTagInput } from "../components/PeopleTagInput.js";
import { PhotoGallery } from "../components/PhotoGallery.js";
import { useToast } from "../components/ToastProvider.js";
import { useEditableRoute } from "../components/EditModeProvider.js";
import { useUnsavedChanges } from "../lib/unsavedChanges.js";

export function EntityDetail() {
  const { id } = useParams<{ id: string }>();
  const entityId = Number(id);
  const { data, isLoading } = useEntityDetail(entityId);
  const editable = useEditableRoute();

  if (isLoading) return <p className="text-slate-500 dark:text-slate-400">Loading…</p>;
  if (!data) return <p className="text-slate-500 dark:text-slate-400">Not found.</p>;
  if (data.type === "person") return <Navigate to={`/person/${entityId}`} replace />;

  const fields = CATEGORY_FIELDS[data.category as LoggableCategory];

  return (
    <div className="flex flex-col gap-4">
      <div>
        <h1 className="text-2xl font-semibold">{data.title}</h1>
        <p className="text-slate-500 dark:text-slate-400">
          {CATEGORY_META[data.category].label}
          {fields.hasReleaseYear && data.releaseYear != null && ` · ${data.releaseYear}`}
          {fields.hasAuthor && data.author && ` · ${data.author}`}
          {" · "}
          {data.visitCount} log
          {data.visitCount === 1 ? "" : "s"}
          {data.averageRating != null && ` · avg ${data.averageRating.toFixed(1)}★`}
        </p>
      </div>

      <div className="flex flex-col gap-3">
        {data.logs.map((log) => (
          <LogRow
            key={log.id}
            log={log}
            fields={fields}
            category={data.category as LoggableCategory}
            editable={editable}
          />
        ))}
      </div>
    </div>
  );
}

function LogRow({
  log,
  fields,
  category,
  editable,
}: {
  log: LogDTO;
  fields: (typeof CATEGORY_FIELDS)[LoggableCategory];
  category: LoggableCategory;
  /** The screen is in edit mode. Without it this card is a read-only summary. */
  editable: boolean;
}) {
  // Edit mode reveals this card's controls; opening the form is still a per-log choice, so a
  // page with eight logs does not become eight open forms.
  const [formOpen, setFormOpen] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [rating, setRating] = useState<number | null>(log.rating);
  const [date, setDate] = useState(log.date);
  const [year, setYear] = useState(log.date.slice(0, 4));
  const [notes, setNotes] = useState(log.notes ?? "");
  const [people, setPeople] = useState<PersonTagInput[]>(
    log.people.map((p) => ({ id: p.id, name: p.name })),
  );
  const [autoDelete, setAutoDelete] = useState(log.autoDelete);
  const [time, setTime] = useState(log.time ?? "");
  const [season, setSeason] = useState(log.season != null ? String(log.season) : "");
  useUnsavedChanges(formOpen);

  const updateLog = useUpdateLog(log.id);
  const deleteLog = useDeleteLog();
  const { showToast } = useToast();

  // Leaving edit mode takes anything it opened with it, so Done never strands a half-typed form.
  useEffect(() => {
    if (!editable) {
      setFormOpen(false);
      setConfirmingDelete(false);
    }
  }, [editable]);

  async function handleSave() {
    const nextDate = fields.dateGranularity === "year" ? `${year}-01-01` : date;
    await updateLog.mutateAsync({
      rating: fields.hasRating ? rating : null,
      date: nextDate,
      notes: notes || null,
      people: fields.hasPeople ? people : [],
      autoDelete: fields.hasAutoDelete ? autoDelete : false,
      ...(fields.hasTime ? { time: time || null } : {}),
      ...(fields.hasSeason ? { season: parseSeason(season) } : {}),
    });
    setFormOpen(false);
    showToast("Log updated");
  }

  async function handleDelete(deletePhotos: boolean) {
    try {
      await deleteLog.mutateAsync({ logId: log.id, deletePhotos });
      showToast("Log deleted");
    } catch {
      setConfirmingDelete(false);
      showToast("Could not delete log");
    }
  }

  if (formOpen) {
    return (
      <div className="rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900">
        {fields.hasRating && <StarRating value={rating} onChange={setRating} />}
        {fields.dateGranularity === "year" ? (
          <input
            type="number"
            value={year}
            onChange={(e) => setYear(e.target.value)}
            className={`mt-2 ${FIELD_CLASS}`}
          />
        ) : (
          <input
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            className={`mt-2 ${FIELD_CLASS}`}
          />
        )}
        {fields.hasTime && (
          <input
            type="time"
            aria-label="Time (optional)"
            value={time}
            onChange={(e) => setTime(e.target.value)}
            className={`mt-2 ${FIELD_CLASS}`}
          />
        )}
        {fields.hasSeason && (
          <input
            type="number"
            inputMode="numeric"
            min={1}
            step={1}
            aria-label="Season (optional)"
            value={season}
            onChange={(e) => setSeason(e.target.value)}
            className={`mt-2 ${FIELD_CLASS}`}
          />
        )}
        {fields.hasPeople && (
          <div className="mt-2">
            <PeopleTagInput value={people} onChange={setPeople} />
          </div>
        )}
        {fields.hasPeople && (
          <PhotoGallery logId={log.id} photos={log.photos} editable />
        )}
        {fields.hasAutoDelete && (
          <label className="mt-2 flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={autoDelete}
              onChange={(e) => setAutoDelete(e.target.checked)}
            />
            Auto-delete once it's passed
          </label>
        )}
        <textarea
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          rows={3}
          className={`mt-2 w-full ${FIELD_CLASS}`}
        />
        <div className="mt-2 flex gap-2">
          <button
            type="button"
            onClick={handleSave}
            className={PRIMARY_BUTTON_SM_CLASS}
          >
            Save
          </button>
          <button
            type="button"
            onClick={() => setFormOpen(false)}
            className={SECONDARY_BUTTON_CLASS}
          >
            Cancel
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900">
      <div className="flex items-center justify-between">
        <span className="font-medium">
          {formatLogDate(log.date, category)}
          {log.time && ` at ${log.time}`}
          {log.season != null && ` · ${seasonLabel(log.season)}`}
        </span>
        {fields.hasRating && <StarRating value={log.rating} readOnly />}
      </div>
      {fields.hasPeople && <PersonLinks people={log.people} />}
      {log.notes && <p className="mt-1 text-sm text-slate-700 dark:text-slate-300">{log.notes}</p>}
      {log.albums.length > 0 && (
        <p className="mt-1 text-xs text-slate-400 dark:text-slate-500">
          part of{" "}
          {log.albums.map((a, i) => (
            <span key={a.id}>
              <Link to={`/album/${a.id}`} className="hover:underline">
                {a.title}
              </Link>
              {i < log.albums.length - 1 ? ", " : ""}
            </span>
          ))}{" "}
          album{log.albums.length > 1 ? "s" : ""}
        </p>
      )}
      {fields.hasPeople && <PhotoGallery logId={log.id} photos={log.photos} editable={editable} />}
      {editable && confirmingDelete && (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
          <span className="text-slate-600 dark:text-slate-300">Delete this log?</span>
          {log.photos.length > 0 ? (
            <>
              <button
                type="button"
                onClick={() => handleDelete(true)}
                className={DANGER_BUTTON_CLASS}
              >
                Delete log &amp; {log.photos.length} photo{log.photos.length === 1 ? "" : "s"}
              </button>
              <button
                type="button"
                onClick={() => handleDelete(false)}
                className={SECONDARY_BUTTON_SM_CLASS}
              >
                Delete log, keep photos
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => handleDelete(false)}
              className={DANGER_BUTTON_CLASS}
            >
              Delete
            </button>
          )}
          <button
            type="button"
            onClick={() => setConfirmingDelete(false)}
            className={SECONDARY_BUTTON_SM_CLASS}
          >
            Cancel
          </button>
        </div>
      )}
      {editable && !confirmingDelete && (
        <div className="mt-3 flex gap-2">
          <button
            type="button"
            onClick={() => setFormOpen(true)}
            className={CARD_ACTION_CLASS}
          >
            Edit
          </button>
          <button
            type="button"
            onClick={() => setConfirmingDelete(true)}
            className={CARD_ACTION_DANGER_CLASS}
          >
            Delete
          </button>
        </div>
      )}
    </div>
  );
}

