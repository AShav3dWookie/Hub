import { describe, it, expect, afterEach, vi } from "vitest";
import type { AddTodoReply, ListItemPriority } from "@logger/shared";
import { createTestDb } from "../testUtils/testDb.js";
import type { VoiceParser } from "../lib/voiceModel.js";
import { AppError } from "../lib/errors.js";
import { handleVoiceCommand } from "../services/voiceService.js";
import { undoVoiceCommand } from "../services/voiceUndoService.js";
import { createDeviceToken, listDeviceTokens } from "../services/deviceTokensService.js";
import { addListItem, getList, listLists } from "../services/listService.js";

/** Monday 2 November 2026, 10:00 in London. */
const CLOCK = { now: new Date("2026-11-02T10:00:00Z"), timeZone: "Europe/London" };

type Said = { text: string; priority: ListItemPriority | null };
const todos = (items: Said[], listId: number | null = null): VoiceParser =>
  vi.fn().mockResolvedValue({ action: "add_todo", input: { listId, items } });

describe("add_todo", () => {
  let ctx: ReturnType<typeof createTestDb>;
  afterEach(() => {
    ctx?.cleanup();
    vi.restoreAllMocks();
  });

  function setup() {
    ctx = createTestDb();
    return listLists(ctx.db, "todo")[0];
  }
  const say = (text: string, parser: VoiceParser, deviceId: number | null = null) =>
    handleVoiceCommand(ctx.db, text, parser, CLOCK, deviceId) as Promise<AddTodoReply>;
  const onList = (id: number) => getList(ctx.db, id).items.map((i) => [i.text, i.priority]);

  it("adds each task with the priority heard, medium when none was, and says so", async () => {
    const todo = setup();
    const reply = await say(
      "I need to fix the bike urgently and do my tax return",
      todos([
        { text: "fix the bike", priority: "high" },
        { text: "Do my tax return", priority: null },
      ]),
    );

    expect(onList(todo.id)).toEqual([
      ["Fix the bike", "high"],
      ["Do my tax return", "medium"],
    ]);
    expect(reply).toEqual({
      action: "add_todo",
      list: { id: todo.id, name: "To-do" },
      added: [
        { text: "Fix the bike", priority: "high" },
        { text: "Do my tax return", priority: "medium" },
      ],
      alreadyOnList: [],
      parsedBy: "model",
      message: "Added Fix the bike (high) and Do my tax return (medium) to To-do",
      commandId: expect.any(Number),
    });
  });

  it("never touches a shopping list, and never trusts a list id the model made up", async () => {
    const todo = setup();
    const shopping = listLists(ctx.db).find((l) => l.isDefault)!;
    await say("remind me to fix the bike", todos([{ text: "Fix the bike", priority: null }], shopping.id));

    expect(onList(todo.id)).toEqual([["Fix the bike", "medium"]]);
    expect(getList(ctx.db, shopping.id).items).toEqual([]);
  });

  it("gives the model the to-do list to choose from, apart from the shopping lists", async () => {
    const todo = setup();
    const parser = todos([{ text: "Fix the bike", priority: null }]);
    await say("remind me to fix the bike", parser);

    const context = vi.mocked(parser).mock.calls[0][1];
    expect(context.todoLists).toEqual([{ id: todo.id, name: "To-do" }]);
    expect(context.lists.map((l) => l.name)).toEqual(["Shopping"]);
  });

  it("reports a task the list already has, keeping its priority, and adds a repeat only once", async () => {
    const todo = setup();
    addListItem(ctx.db, todo.id, { text: "Fix the bike", priority: "low" });
    const reply = await say(
      "fix the bike, high priority, and clean the car twice",
      todos([
        { text: "fix the bike", priority: "high" },
        { text: "Clean the car", priority: null },
        { text: "clean  the car", priority: "high" },
      ]),
    );

    expect(onList(todo.id)).toEqual([
      ["Clean the car", "medium"],
      ["Fix the bike", "low"],
    ]);
    expect(reply.message).toBe("Added Clean the car (medium) to To-do. Fix the bike is already on To-do");
  });

  it("is a 422 when nothing was heard to add", async () => {
    setup();
    const err = await say("remind me", todos([{ text: "  ", priority: null }])).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).statusCode).toBe(422);
  });

  it("can be undone from the phone that said it, taking away only those to-dos", async () => {
    const todo = setup();
    createDeviceToken(ctx.db, "Pixel 6");
    const [pixel] = listDeviceTokens(ctx.db).map((d) => d.id);
    addListItem(ctx.db, todo.id, { text: "Sort the loft" });
    const reply = await say("remind me to fix the bike", todos([{ text: "Fix the bike", priority: "high" }]), pixel);

    undoVoiceCommand(ctx.db, reply.commandId!, pixel, new Date(CLOCK.now.getTime() + 60_000));
    expect(onList(todo.id)).toEqual([["Sort the loft", "medium"]]);
  });
});
