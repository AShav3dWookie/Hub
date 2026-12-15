import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { TodayTodoDTO } from "@logger/shared";
import { renderWithProviders } from "../test/renderWithProviders.js";
import { TodayTodoCard } from "./TodayTodoCard.js";

vi.mock("../api/afterMutation.js", () => ({
  refreshAfterMutation: (qc: { invalidateQueries: () => unknown }) => {
    void qc.invalidateQueries();
    return Promise.resolve();
  },
}));

const todo = (id: number, text: string): TodayTodoDTO["item"] => ({
  id,
  listId: 2,
  listName: "To-do",
  text,
  priority: "high",
  createdAt: "2026-12-01T08:00:00.000Z",
});

/** A hub that answers GET today with `today`, and Done / Skip with what each would return. */
function hub(today: TodayTodoDTO, after: { done?: TodayTodoDTO; skip?: TodayTodoDTO } = {}) {
  let current = today;
  const fetch = vi.fn(async (url: string, _init?: RequestInit) => {
    const action = /\/api\/todo\/today\/(done|skip)$/.exec(url)?.[1] as "done" | "skip" | undefined;
    if (action) current = after[action]!;
    return new Response(JSON.stringify(current), { status: 200, headers: { "Content-Type": "application/json" } });
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

describe("TodayTodoCard", () => {
  beforeEach(() => vi.stubGlobal("navigator", { ...navigator, onLine: true }));
  afterEach(() => vi.unstubAllGlobals());

  it("shows today's one thing, with Done and Skip", async () => {
    hub({ item: todo(7, "Fix the bike"), done: false });
    renderWithProviders(<TodayTodoCard />);
    const card = await screen.findByRole("region", { name: "Today's one thing" });
    expect(card).toHaveTextContent("Fix the bike");
    expect(screen.getByRole("button", { name: "Done" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Skip" })).toBeEnabled();
  });

  it("Done ticks it off and says the day's done", async () => {
    const fetch = hub({ item: todo(7, "Fix the bike"), done: false }, { done: { item: null, done: true } });
    renderWithProviders(<TodayTodoCard />);
    await userEvent.click(await screen.findByRole("button", { name: "Done" }));

    expect(await screen.findByText("Done for today. Nice one.")).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith(
      "/api/todo/today/done",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ itemId: 7 }) }),
    );
  });

  it("Skip moves on to the next pick", async () => {
    hub({ item: todo(7, "Fix the bike"), done: false }, { skip: { item: todo(9, "Book the MOT"), done: false } });
    renderWithProviders(<TodayTodoCard />);
    await userEvent.click(await screen.findByRole("button", { name: "Skip" }));
    expect(await screen.findByText("Book the MOT")).toBeInTheDocument();
  });

  it("isn't shown with nothing to do, or when the hub can't be reached", async () => {
    const fetch = hub({ item: null, done: false });
    const { unmount } = renderWithProviders(<TodayTodoCard />);
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(screen.queryByRole("region")).not.toBeInTheDocument();
    unmount();

    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("offline")));
    renderWithProviders(<TodayTodoCard />);
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole("region")).not.toBeInTheDocument();
  });
});
