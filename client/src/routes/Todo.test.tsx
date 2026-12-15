import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Routes, Route } from "react-router-dom";
import { renderWithProviders } from "../test/renderWithProviders.js";
import { makeList, makeListItem, resetFixtureCounters, seedLocalDb } from "../test/seedLocalDb.js";
import { pendingOutbox } from "../local/outbox.js";
import { ListsScreen } from "./Lists.js";
import { ListPage } from "./ListPage.js";

vi.mock("../api/afterMutation.js", () => ({
  refreshAfterMutation: (qc: { invalidateQueries: () => unknown }) => {
    void qc.invalidateQueries();
    return Promise.resolve();
  },
}));

function render(editing = false) {
  return renderWithProviders(
    <Routes>
      <Route path="/todo" element={<ListsScreen kind="todo" />} />
      <Route path="/todo/:id" element={<ListPage kind="todo" />} />
    </Routes>,
    { route: "/todo", editing },
  );
}

/** Each priority section's heading and its items, top to bottom. */
const sections = () =>
  screen.queryAllByRole("region").map((s) => [
    within(s).getByRole("heading").textContent,
    within(s)
      .getAllByRole("listitem")
      .map((li) => li.querySelector("span")?.textContent),
  ]);

const picked = () =>
  within(screen.getByRole("group", { name: "Priority" }))
    .getAllByRole("button")
    .filter((b) => b.getAttribute("aria-pressed") === "true")
    .map((b) => b.textContent);

describe("The to-do list", () => {
  let todoId: number;

  beforeEach(async () => {
    resetFixtureCounters();
    vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new Error("offline"))));
    const shopping = makeList({ name: "Shopping", isDefault: true });
    const todo = makeList({ kind: "todo", name: "To-do", isDefault: true });
    todoId = todo.id;
    await seedLocalDb({
      lists: [shopping, todo],
      listItems: [
        makeListItem({ listId: todo.id, text: "Sort the loft", priority: "low", createdAt: "2026-01-01T00:00:00.000Z" }),
        makeListItem({ listId: todo.id, text: "Tax return", createdAt: "2026-01-02T00:00:00.000Z" }),
        makeListItem({ listId: todo.id, text: "Fix the bike", priority: "high", createdAt: "2026-01-03T00:00:00.000Z" }),
        makeListItem({ listId: shopping.id, text: "Eggs" }),
      ],
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("opens straight onto the one to-do list, most urgent first", async () => {
    render();
    expect(await screen.findByRole("heading", { level: 1, name: "To-do" })).toBeInTheDocument();
    // An item synced before priorities existed shows as Medium.
    expect(sections()).toEqual([
      ["High", ["Fix the bike"]],
      ["Medium", ["Tax return"]],
      ["Low", ["Sort the loft"]],
    ]);
    expect(screen.queryByText("Eggs")).not.toBeInTheDocument();
  });

  it("adds at Medium unless another priority is picked, and goes back to Medium after", async () => {
    const user = userEvent.setup();
    render();
    const field = await screen.findByRole("textbox", { name: "Add an item to To-do" });
    expect(picked()).toEqual(["Medium"]);

    await user.type(field, "Renew passport{Enter}");
    await user.click(screen.getByRole("button", { name: "High" }));
    await user.type(field, "Book MOT{Enter}");

    await screen.findByText("Book MOT");
    expect(sections()).toEqual([
      ["High", ["Fix the bike", "Book MOT"]],
      ["Medium", ["Tax return", "Renew passport"]],
      ["Low", ["Sort the loft"]],
    ]);
    expect(picked()).toEqual(["Medium"]);
  });

  it("steps an item's priority up when its chip is tapped, and queues it for the hub", async () => {
    const user = userEvent.setup();
    render();
    await user.click(await screen.findByRole("button", { name: "Sort the loft: Low priority. Tap to change" }));

    await screen.findByRole("button", { name: "Sort the loft: Medium priority. Tap to change" });
    expect(sections()).toEqual([
      ["High", ["Fix the bike"]],
      ["Medium", ["Sort the loft", "Tax return"]],
    ]);
    expect((await pendingOutbox()).map((r) => [r.type, r.payload])).toEqual([
      ["listItem.update", { listId: todoId, itemId: expect.any(Number), priority: "medium" }],
    ]);
  });

  it("goes from High back round to Low", async () => {
    const user = userEvent.setup();
    render();
    await user.click(await screen.findByRole("button", { name: "Fix the bike: High priority. Tap to change" }));
    expect(await screen.findByRole("button", { name: "Fix the bike: Low priority. Tap to change" })).toBeInTheDocument();
  });

  it("ticks an item off with its red X", async () => {
    const user = userEvent.setup();
    render();
    await user.click(await screen.findByRole("button", { name: "Remove Tax return" }));
    await vi.waitFor(() => expect(screen.queryByText("Tax return")).not.toBeInTheDocument());
  });

  it("has no list management: no new list, no main badge, nothing to rename or delete", async () => {
    render(true);
    await screen.findByText("Fix the bike");
    expect(screen.queryByRole("button", { name: "New list" })).not.toBeInTheDocument();
    expect(screen.queryByText("Main")).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "List name" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Delete list|Make main list/ })).not.toBeInTheDocument();
    expect(screen.queryByText(/Not tagged to a shop/)).not.toBeInTheDocument();
  });
});

describe("A list opened under another kind's path", () => {
  beforeEach(async () => {
    resetFixtureCounters();
    vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new Error("offline"))));
    await seedLocalDb({
      lists: [
        makeList({ id: 1, name: "Shopping", isDefault: true }),
        makeList({ id: 2, kind: "todo", name: "To-do", isDefault: true }),
      ],
      listItems: [makeListItem({ listId: 2, text: "Fix the bike", priority: "high" })],
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("goes to the to-do list's own page, with its priorities", async () => {
    renderWithProviders(
      <Routes>
        <Route path="/shopping/:id" element={<ListPage kind="shopping" />} />
        <Route path="/todo" element={<ListsScreen kind="todo" />} />
      </Routes>,
      { route: "/shopping/2" },
    );
    expect(await screen.findByRole("button", { name: "Fix the bike: High priority. Tap to change" })).toBeInTheDocument();
    expect(screen.queryByText("Main")).not.toBeInTheDocument();
  });
});

describe("A shopping list keeps no priorities", () => {
  beforeEach(async () => {
    resetFixtureCounters();
    vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new Error("offline"))));
    const main = makeList({ name: "Shopping", isDefault: true });
    await seedLocalDb({ lists: [main], listItems: [makeListItem({ listId: main.id, text: "Eggs", priority: "high" })] });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("shows no priority picker or chips", async () => {
    renderWithProviders(
      <Routes>
        <Route path="/shopping/:id" element={<ListPage kind="shopping" />} />
      </Routes>,
      { route: "/shopping/1" },
    );
    await screen.findByText("Eggs");
    expect(screen.queryByRole("group", { name: "Priority" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /priority/ })).not.toBeInTheDocument();
  });
});
