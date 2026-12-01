import { useState, type FormEvent } from "react";
import { DEFAULT_LIST_ITEM_PRIORITY, LIST_ITEM_MAX_LENGTH, type ListItemPriority } from "@logger/shared";
import { useAddListItem } from "../api/hooks.js";
import { useToast } from "./ToastProvider.js";
import { FIELD_CLASS, PRIMARY_BUTTON_SM_CLASS } from "./ui.js";
import { PriorityPicker } from "./ListPriority.js";
import { useUnsavedChanges } from "../lib/unsavedChanges.js";

/**
 * The one-line "add an item" field, on a list's page and under a row on the lists screen.
 *
 * It clears but keeps focus after each add, so a run of items is type, Enter, type, Enter —
 * not a tap back into the field every time. A duplicate is silently absorbed by the write
 * layer, the same as on the server.
 *
 * With `withPriority` (a kind with `hasPriority`) it also offers Low / Medium / High, starting at
 * Medium and going back to it after each add, so a priority is a deliberate choice every time.
 */
export function ListItemInput({
  listId,
  listName,
  autoFocus = false,
  withPriority = false,
}: {
  listId: number;
  listName: string;
  autoFocus?: boolean;
  withPriority?: boolean;
}) {
  const [text, setText] = useState("");
  const [priority, setPriority] = useState<ListItemPriority>(DEFAULT_LIST_ITEM_PRIORITY);
  useUnsavedChanges(text.trim() !== "");
  const addItem = useAddListItem();
  const { showToast } = useToast();

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const value = text.trim();
    if (!value) return;
    setText("");
    setPriority(DEFAULT_LIST_ITEM_PRIORITY);
    try {
      await addItem.mutateAsync({ listId, text: value, ...(withPriority ? { priority } : {}) });
    } catch {
      setText(value);
      setPriority(priority);
      showToast("Could not add that item");
    }
  }

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-2">
      <div className="flex gap-2">
        <input
          type="text"
          aria-label={`Add an item to ${listName}`}
          placeholder="Add an item…"
          value={text}
          maxLength={LIST_ITEM_MAX_LENGTH}
          onChange={(e) => setText(e.target.value)}
          enterKeyHint="done"
          autoFocus={autoFocus}
          className={`min-w-0 flex-1 ${FIELD_CLASS}`}
        />
        <button type="submit" disabled={!text.trim()} className={PRIMARY_BUTTON_SM_CLASS}>
          Add
        </button>
      </div>
      {withPriority && <PriorityPicker value={priority} onChange={setPriority} />}
    </form>
  );
}
