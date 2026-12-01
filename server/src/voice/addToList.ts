import { z } from "zod";
import type { VoiceAction, VoiceReplyWithoutId } from "./actions.js";
import { addSaidItems, describeListAdd } from "./listItems.js";

const input = z.object({
  listId: z
    .number()
    .int()
    .nullable()
    .describe(
      "The id of the list the command names, from the context's lists. null when it names no " +
        "particular list, or one that isn't among them. Never invent an id.",
    ),
  items: z.array(z.string()).describe("Each thing to add, one entry per item."),
});

/** `listId` null means no list was named (or none matched) — the main list then. */
export type AddToListInput = z.output<typeof input>;

/** Shopping. See addSaidItems for what the server decides rather than the model. */
export const addToList: VoiceAction<typeof input> = {
  name: "add_to_list",
  description: "Add items to one of the shopping lists.",
  input,
  run(db, { listId, items }, how): VoiceReplyWithoutId {
    const { list, added, alreadyOnList } = addSaidItems(
      db,
      "shopping",
      listId,
      items.map((text) => ({ text })),
      how,
    );
    const names = added.map((i) => i.text);
    return {
      action: "add_to_list",
      list: { id: list.id, name: list.name },
      added: names,
      alreadyOnList,
      message: describeListAdd(names, alreadyOnList, list.name),
    };
  },
};
