import { LIST_ITEM_PRIORITIES, type ListItemPriority } from "@logger/shared";
import { CHIP_CLASS, CHIP_OFF_CLASS, CHIP_ON_CLASS } from "./ui.js";

/**
 * Priority controls for a list kind with `hasPriority` (LIST_KIND_CONFIG): the picker under the
 * add field, and the chip on each item that cycles it.
 */

export const PRIORITY_LABEL: Record<ListItemPriority, string> = {
  high: "High",
  medium: "Medium",
  low: "Low",
};

/** Least to most urgent, the way a row of choices reads left to right. */
const PICKER_ORDER: ListItemPriority[] = [...LIST_ITEM_PRIORITIES].reverse();

/** Tapping an item's chip steps it up, and from high back round to low. */
export function nextPriority(p: ListItemPriority): ListItemPriority {
  return PICKER_ORDER[(PICKER_ORDER.indexOf(p) + 1) % PICKER_ORDER.length];
}

const TONE: Record<ListItemPriority, string> = {
  high: "border-red-200 bg-red-50 text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300",
  medium:
    "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-300",
  low: "border-slate-200 bg-slate-50 text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300",
};

/** The three choices under the add field. */
export function PriorityPicker({
  value,
  onChange,
}: {
  value: ListItemPriority;
  onChange: (p: ListItemPriority) => void;
}) {
  return (
    <div role="group" aria-label="Priority" className="grid grid-cols-3 gap-2">
      {PICKER_ORDER.map((p) => (
        <button
          key={p}
          type="button"
          aria-pressed={value === p}
          onClick={() => onChange(p)}
          className={`${CHIP_CLASS} ${value === p ? CHIP_ON_CLASS : CHIP_OFF_CLASS}`}
        >
          {PRIORITY_LABEL[p]}
        </button>
      ))}
    </div>
  );
}

/** An item's priority; tap to change it. */
export function PriorityChip({
  itemText,
  priority,
  onCycle,
}: {
  itemText: string;
  priority: ListItemPriority;
  onCycle: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={`${itemText}: ${PRIORITY_LABEL[priority]} priority. Tap to change`}
      onClick={onCycle}
      className={`flex min-h-[44px] w-20 shrink-0 items-center justify-center rounded-md border text-xs font-semibold ${TONE[priority]}`}
    >
      {PRIORITY_LABEL[priority]}
    </button>
  );
}
