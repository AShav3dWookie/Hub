import { Film } from "lucide-react";
import type { PendingWatchDTO } from "@logger/shared";

/** The poster at the row's left, or a tile in its place: never an `<img>` with nothing to show. */
export function WatchPoster({ watch, className }: { watch: Pick<PendingWatchDTO, 'posterUrl'>; className: string }) {
  if (watch.posterUrl) {
    return (
      <img
        src={watch.posterUrl}
        alt=""
        loading="lazy"
        className={`${className} shrink-0 rounded-md bg-slate-200 object-cover dark:bg-slate-700`}
      />
    );
  }
  return (
    <span
      aria-hidden
      className={`${className} flex shrink-0 items-center justify-center rounded-md bg-slate-200 text-slate-400 dark:bg-slate-700 dark:text-slate-500`}
    >
      <Film size={20} />
    </span>
  );
}
