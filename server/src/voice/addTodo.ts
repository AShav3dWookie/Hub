import { z } from "zod";
import { LIST_ITEM_PRIORITIES } from "@logger/shared";
import type { VoiceAction, VoiceReplyWithoutId } from "./actions.js";
import { addSaidItems, describeListAdd } from "./listItems.js";

const input = z.object({
  listId: z
    .number()
    .int()
    .nullable()
    .describe(
      "The id of the to-do list the command names, from the context's todoLists. null when it " +
        "names none in particular. Never invent an id.",
    ),
  items: z
    .array(
      z.object({
        text: z.string().describe("The task, short, as a to-do list entry."),
        priority: z
          .enum(LIST_ITEM_PRIORITIES)
          .nullable()
          .describe("Only when the command says how urgent it is; otherwise null (medium)."),
      }),
    )
    .describe("Each task to add, one entry per task."),
});

export type AddTodoInput = z.output<typeof input>;

/**
 * Tasks onto the to-do list. A to-do the list already has keeps its priority: changing one is
 * done in the app, not by saying it again.
 */
export const addTodo: VoiceAction<typeof input> = {
  name: "add_todo",
  description: "Add tasks to the to-do list, each with an optional priority.",
  input,
  run(db, { listId, items }, how): VoiceReplyWithoutId {
    const { list, added, alreadyOnList } = addSaidItems(db, "todo", listId, items, how);
    return {
      action: "add_todo",
      list: { id: list.id, name: list.name },
      added: added.map(({ text, priority }) => ({ text, priority })),
      alreadyOnList,
      // The priority is spelled out every time: the reply is how a misheard one gets noticed.
      message: describeListAdd(
        added.map((i) => `${i.text} (${i.priority})`),
        alreadyOnList,
        list.name,
      ),
    };
  },
};
