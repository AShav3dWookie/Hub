import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Routes, Route } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import type { ResolveWatchRequest } from "@logger/shared";
import { renderWithProviders } from "../test/renderWithProviders.js";
import { makeEntity, resetFixtureCounters, seedLocalDb } from "../test/seedLocalDb.js";
import { fakeWatchHub, makeWatch, resetWatchIds, setOnline, type FakeWatchHub } from "../test/watchFixtures.js";
import { hasUnsavedChanges } from "../lib/unsavedChanges.js";
import { WatchRate } from "./WatchRate.js";

/**
 * Review R1 (slice 3, round 1): once the watch has loaded, the rate form holds a draft (AC3.3), and
 * nothing short of sending it or leaving may throw that draft away: not a tap on Log while the hub
 * is unreachable, not a refresh that fails, not a brief loss of signal.
 */

vi.mock("../api/afterMutation.js", () => ({
  refreshAfterMutation: (qc: { invalidateQueries: () => unknown }) => {
    void qc.invalidateQueries();
    return Promise.resolve();
  },
}));

/** Something else in the app refreshing the hub's data, as a write elsewhere or a return to the app does. */
function RefreshEverything() {
  const qc = useQueryClient();
  return (
    <button type="button" onClick={() => void qc.invalidateQueries()}>
      Refresh everything
    </button>
  );
}

function renderRate(id: number) {
  return renderWithProviders(
    <Routes>
      <Route
        path="/watches/:id"
        element={
          <>
            <WatchRate />
            <RefreshEverything />
          </>
        }
      />
      <Route path="/watches" element={<p>The inbox</p>} />
    </Routes>,
    { route: `/watches/${id}` },
  );
}

/** The hub stops answering anything (the phone has signal but no route to it), until `down` is false again. */
function switchable(hub: FakeWatchHub) {
  const answer = hub.fetch.getMockImplementation()!;
  const net = { down: false };
  hub.fetch.mockImplementation((input: RequestInfo | URL, init?: RequestInit) =>
    net.down ? Promise.reject(new TypeError("Failed to fetch")) : answer(input, init),
  );
  return net;
}

function goOnline(online: boolean) {
  act(() => {
    setOnline(online);
    window.dispatchEvent(new Event(online ? "online" : "offline"));
  });
}

/** Let any request, refetch and re-render finish. */
const settle = () => act(() => new Promise((r) => setTimeout(r, 50)));

/** A note on screen saying the hub couldn't be reached, or that there's no connection. */
function expectANote() {
  const notes = [...screen.queryAllByRole("alert"), ...screen.queryAllByText(/needs a connection|offline/i)];
  expect(notes.some((n) => /reach the hub|connection|offline/i.test(n.textContent ?? ""))).toBe(true);
}

const dune = { id: 5, title: "Dune: Part Two", releaseYear: 2024 };

interface Draft {
  name: string;
  /** Seeds the hub, renders, waits for the form and builds the draft. */
  start(): Promise<FakeWatchHub>;
  /** The draft is still on screen, unchanged. */
  check(): void;
  /** What Log must send once the hub answers again. */
  sent(): ResolveWatchRequest;
}

let filmId = 0;

const DRAFTS: Draft[] = [
  {
    name: "4 stars and an edited title",
    async start() {
      const hub = fakeWatchHub([makeWatch({ id: 12, title: "Dune", entity: dune })]);
      renderRate(12);
      await userEvent.click(await screen.findByRole("button", { name: /Change/ }));
      await userEvent.click(screen.getByRole("button", { name: "New film" }));
      const title = screen.getByRole("textbox", { name: "Title" });
      await userEvent.clear(title);
      await userEvent.type(title, "Dune (1984)");
      await userEvent.click(screen.getByRole("radio", { name: "4 stars" }));
      return hub;
    },
    check() {
      expect(screen.getByRole("radio", { name: "4 stars" })).toHaveAttribute("aria-checked", "true");
      expect(screen.getByRole("textbox", { name: "Title" })).toHaveValue("Dune (1984)");
      expect(screen.getByText(/New:\s*Dune \(1984\)/)).toBeInTheDocument();
    },
    sent: () => ({ rating: 4, target: { type: "new", title: "Dune (1984)" } }),
  },
  {
    name: "4 stars and a film picked through Change…",
    async start() {
      const villeneuve = makeEntity({ category: "movie", title: "Dune (2021)" });
      filmId = villeneuve.id;
      await seedLocalDb({ entities: [villeneuve] });
      const hub = fakeWatchHub([makeWatch({ id: 12, title: "Dune", entity: null })]);
      renderRate(12);
      await userEvent.click(await screen.findByRole("button", { name: /Change/ }));
      await userEvent.type(screen.getByRole("textbox", { name: "Search films" }), "Dune");
      await userEvent.click(await screen.findByRole("button", { name: "Dune (2021)" }));
      await userEvent.click(screen.getByRole("radio", { name: "4 stars" }));
      return hub;
    },
    check() {
      expect(screen.getByRole("radio", { name: "4 stars" })).toHaveAttribute("aria-checked", "true");
      expect(screen.getByText(/Logs to:\s*Dune \(2021\)/)).toBeInTheDocument();
    },
    sent: () => ({ rating: 4, target: { type: "entity", entityId: filmId } }),
  },
];

describe("/watches/:id: the draft survives the hub going away (review R1)", () => {
  beforeEach(() => {
    resetWatchIds();
    resetFixtureCounters();
    setOnline(true);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    // A test that went offline must not leave the app thinking it still is.
    window.dispatchEvent(new Event("online"));
  });

  describe.each(DRAFTS)("with $name", (draft) => {
    it("AC3.3: Log with the hub unreachable for every request keeps the form, says so, and Log works once it's back", async () => {
      const hub = await draft.start();
      const net = switchable(hub);
      net.down = true;

      await userEvent.click(screen.getByRole("button", { name: /^Log$/ }));
      await settle();

      expectANote();
      draft.check();
      expect(screen.queryByText("The inbox")).not.toBeInTheDocument();
      expect(hasUnsavedChanges()).toBe(true);

      net.down = false;
      await userEvent.click(screen.getByRole("button", { name: /^Log$/ }));
      expect(await screen.findByText("The inbox")).toBeInTheDocument();
      expect(hub.resolved.get(12)).toEqual(draft.sent());
    });

    it("AC3.3: a refresh that can't reach the hub keeps the form and the draft, with a note", async () => {
      const hub = await draft.start();
      const net = switchable(hub);
      net.down = true;

      await userEvent.click(screen.getByRole("button", { name: "Refresh everything" }));
      await settle();

      expectANote();
      draft.check();
      expect(hasUnsavedChanges()).toBe(true);

      net.down = false;
      await userEvent.click(screen.getByRole("button", { name: /^Log$/ }));
      expect(await screen.findByText("The inbox")).toBeInTheDocument();
      expect(hub.resolved.get(12)).toEqual(draft.sent());
    });

    it("AC3.3: offline the form stays with a note and its buttons disabled; back online the draft is intact", async () => {
      const hub = await draft.start();

      goOnline(false);
      await settle();

      expect(screen.getAllByText(/needs a connection|offline/i).length).toBeGreaterThan(0);
      draft.check();
      expect(screen.getByRole("button", { name: /^Log$/ })).toBeDisabled();
      expect(screen.getByRole("button", { name: "Log without rating" })).toBeDisabled();
      expect(screen.getByRole("button", { name: "Don't log" })).toBeDisabled();
      expect(hasUnsavedChanges()).toBe(true);

      goOnline(true);
      await settle();

      draft.check();
      expect(screen.queryByText(/needs a connection/i)).not.toBeInTheDocument();
      const log = screen.getByRole("button", { name: /^Log$/ });
      expect(log).toBeEnabled();
      await userEvent.click(log);
      expect(await screen.findByText("The inbox")).toBeInTheDocument();
      expect(hub.resolved.get(12)).toEqual(draft.sent());
    });
  });
});
