import { describe, it, expect, afterEach } from "vitest";
import request from "supertest";
import { createTestDb } from "../testUtils/testDb.js";
import { createApp } from "../app.js";
import { addListItem, listLists } from "../services/listService.js";

describe("todo routes", () => {
  let ctx: ReturnType<typeof createTestDb>;
  afterEach(() => ctx?.cleanup());

  function setup() {
    ctx = createTestDb();
    const todo = listLists(ctx.db, "todo")[0];
    addListItem(ctx.db, todo.id, { text: "Fix the bike", priority: "high" });
    addListItem(ctx.db, todo.id, { text: "Tax return" });
    return createApp(ctx.db);
  }

  it("gives today's to-do, and Skip moves on to the next", async () => {
    const app = setup();
    const today = await request(app).get("/api/todo/today").expect(200);
    expect(today.body).toMatchObject({ item: { text: "Fix the bike", listName: "To-do" }, done: false });

    const skipped = await request(app).post("/api/todo/today/skip").send({ itemId: today.body.item.id }).expect(200);
    expect(skipped.body).toMatchObject({ item: { text: "Tax return" }, done: false });
  });

  it("ticks today's to-do off with Done", async () => {
    const app = setup();
    const { body } = await request(app).get("/api/todo/today");
    const done = await request(app).post("/api/todo/today/done").send({ itemId: body.item.id }).expect(200);
    expect(done.body).toEqual({ item: null, done: true });

    const list = await request(app).get(`/api/lists/${body.item.listId}`);
    expect(list.body.items.map((i: { text: string }) => i.text)).toEqual(["Tax return"]);
  });

  it("is a 409 for a button on a to-do that is no longer today's, and a 400 without one", async () => {
    const app = setup();
    const { body } = await request(app).get("/api/todo/today");
    await request(app).post("/api/todo/today/done").send({ itemId: body.item.id + 1000 }).expect(409);
    await request(app).post("/api/todo/today/skip").send({}).expect(400);
  });
});
