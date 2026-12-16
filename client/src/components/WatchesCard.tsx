import { Link } from "react-router-dom";
import { ChevronRight, Film } from "lucide-react";
import { useOnlineStatus } from "../api/localHooks.js";
import { useWatchInbox } from "../api/watches.js";
import { ROW_LINK } from "./ui.js";

/**
 * Home's Jellyfin card (OP-3): "N to rate" (pending, not backfill) linking to `/watches`; with only
 * backfill pending, "M from history to review"; nothing when there are none or the app is offline.
 * Online-only like `TodayTodoCard`: it reads the hub, so offline or unreachable it says nothing.
 */
export function WatchesCard() {
  const online = useOnlineStatus();
  const { data, isError } = useWatchInbox();
  // Cached data outlives going offline or a failed refresh, so those hide it explicitly.
  if (!online || isError || !data) return null;

  const toRate = data.toRate.length;
  const fromHistory = data.backfill.length;
  if (toRate === 0 && fromHistory === 0) return null;

  return (
    <Link to="/watches" className={ROW_LINK}>
      <span className="flex min-w-0 items-center gap-3">
        <Film size={20} aria-hidden className="shrink-0 text-slate-500 dark:text-slate-400" />
        <span className="font-medium dark:text-white">
          {toRate > 0 ? `${toRate} to rate` : `${fromHistory} from history to review`}
        </span>
      </span>
      <ChevronRight size={16} aria-hidden className="shrink-0 text-slate-500 dark:text-slate-400" />
    </Link>
  );
}
