import { Sun } from "lucide-react";
import { TODO_SLOT } from "@logger/shared";
import { useTodayTodo, useTodayTodoAction } from "../api/todo.js";
import { useToast } from "./ToastProvider.js";
import { CARD_CLASS, PRIMARY_BUTTON_SM_CLASS, SECONDARY_BUTTON_SM_CLASS, SECTION_HEADING } from "./ui.js";
import { PRIORITY_LABEL } from "./ListPriority.js";

/**
 * "Today's one thing" above a to-do list: the same pick as the 8am notification, with the same
 * Done and Skip, for a phone that hides notification buttons (iOS) or a missed notification.
 * Online-only; offline, or with nothing to do, it isn't shown.
 */
export function TodayTodoCard() {
  const { data } = useTodayTodo();
  const act = useTodayTodoAction();
  const { showToast } = useToast();

  if (!data || (!data.item && !data.done)) return null;

  async function handle(action: "done" | "skip", itemId: number) {
    try {
      const next = await act.mutateAsync({ action, itemId });
      if (action === "skip" && !next.item) showToast("Nothing else on your to-do list");
    } catch {
      showToast("Couldn't reach the hub; try again when you're online");
    }
  }

  return (
    <section aria-label={TODO_SLOT.heading} className={`flex flex-col gap-3 ${CARD_CLASS}`}>
      <h2 className={`flex items-center gap-2 ${SECTION_HEADING}`}>
        <Sun aria-hidden className="h-4 w-4" />
        {TODO_SLOT.heading}
      </h2>
      {data.item ? (
        <>
          <p className="text-lg font-medium break-words dark:text-white">
            {data.item.text}
            <span className="ml-2 text-xs font-normal text-slate-500 dark:text-slate-400">
              {PRIORITY_LABEL[data.item.priority]}
            </span>
          </p>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              disabled={act.isPending}
              onClick={() => handle("done", data.item!.id)}
              className={PRIMARY_BUTTON_SM_CLASS}
            >
              Done
            </button>
            <button
              type="button"
              disabled={act.isPending}
              onClick={() => handle("skip", data.item!.id)}
              className={SECONDARY_BUTTON_SM_CLASS}
            >
              Skip
            </button>
          </div>
        </>
      ) : (
        <p className="text-slate-600 dark:text-slate-300">Done for today. Nice one.</p>
      )}
    </section>
  );
}
