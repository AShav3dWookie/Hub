import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Routes, Route } from "react-router-dom";
import { renderWithProviders } from "../test/renderWithProviders.js";
import { makeEntity, resetFixtureCounters, seedLocalDb } from "../test/seedLocalDb.js";
import { fakeWatchHub, makeWatch, resetWatchIds, setOnline, WATCHED_DATE } from "../test/watchFixtures.js";
import { hasUnsavedChanges } from "../lib/unsavedChanges.js";
import { WatchRate } from "./WatchRate.js";

vi.mock("../api/afterMutation.js", () => ({
  refreshAfterMutation: (qc: { invalidateQueries: () => unknown }) => {
    void qc.invalidateQueries();
    return Promise.resolve();
  },
}));

function renderRate(id: number) {
  return renderWithProviders(
    <Routes>
      <Route path="/watches/:id" element={<WatchRate />} />
      <Route path="/watches" element={<p>The inbox</p>} />
      <Route path="/entity/:id" element={<p>An entity page</p>} />
    </Routes>,
    { route: `/watches/${id}` },
  );
}

const dune = { id: 5, title: "Dune: Part Two", releaseYear: 2024 };

describe("/watches/:id", () => {
  beforeEach(() => {
    resetWatchIds();
    resetFixtureCounters();
    setOnline(true);
  });
  afterEach(() => vi.unstubAllGlobals());

  describe("what it shows", () => {
    it("AC3.3: the poster, title, year, watched date and the suggested entity", async () => {
      fakeWatchHub([makeWatch({ id: 12, title: "Dune: Part Two", year: 2024, entity: dune })]);
      renderRate(12);

      expect(await screen.findByRole("heading", { level: 1, name: /Dune: Part Two/ })).toBeInTheDocument();
      expect(screen.getByText(/2024/)).toBeInTheDocument();
      expect(screen.getByText(WATCHED_DATE)).toBeInTheDocument();
      expect(document.querySelector('img[src="/api/watches/12/poster"]')).not.toBeNull();
      expect(screen.getByText(/Logs to:\s*Dune: Part Two/)).toBeInTheDocument();
    });

    it("AC3.3: with no suggested entity it says it will log as new", async () => {
      fakeWatchHub([makeWatch({ id: 12, title: "Brand New Film", posterUrl: null })]);
      renderRate(12);

      expect(await screen.findByText(/New:\s*Brand New Film/)).toBeInTheDocument();
      expect(document.querySelector('img[src*="/poster"]')).toBeNull();
    });
  });

  describe("logging", () => {
    it("AC3.3: Log needs a rating; four stars then Log logs with 4 and returns to the inbox", async () => {
      const hub = fakeWatchHub([makeWatch({ id: 12, entity: dune })]);
      renderRate(12);
      const log = await screen.findByRole("button", { name: /^Log$/ });
      expect(log).toBeDisabled();

      await userEvent.click(screen.getByRole("radio", { name: "4 stars" }));
      expect(log).toBeEnabled();
      await userEvent.click(log);

      expect(await screen.findByText("The inbox")).toBeInTheDocument();
      expect(hub.resolved.get(12)).toEqual({ rating: 4, target: { type: "suggested" } });
      expect(hub.watches[0].status).toBe("logged");
    });

    it("AC3.3: Log without rating logs with none", async () => {
      const hub = fakeWatchHub([makeWatch({ id: 12, entity: dune })]);
      renderRate(12);

      await userEvent.click(await screen.findByRole("button", { name: "Log without rating" }));

      expect(await screen.findByText("The inbox")).toBeInTheDocument();
      expect(hub.resolved.get(12)).toEqual({ rating: null, target: { type: "suggested" } });
    });

    it("AC3.3: Don't log discards and returns to the inbox", async () => {
      const hub = fakeWatchHub([makeWatch({ id: 12, entity: dune })]);
      renderRate(12);

      await userEvent.click(await screen.findByRole("button", { name: "Don't log" }));

      expect(await screen.findByText("The inbox")).toBeInTheDocument();
      expect(hub.discarded).toEqual([12]);
      expect(hub.resolved.size).toBe(0);
    });

    it("AC3.3: Change… picks another film by search, and Log logs to it", async () => {
      const villeneuve = makeEntity({ category: "movie", title: "Dune (2021)" });
      await seedLocalDb({ entities: [villeneuve, makeEntity({ category: "book", title: "Dune Messiah" })] });
      const hub = fakeWatchHub([makeWatch({ id: 12, title: "Dune", entity: null })]);
      renderRate(12);

      await userEvent.click(await screen.findByRole("button", { name: /Change/ }));
      await userEvent.type(screen.getByRole("textbox", { name: "Search films" }), "Dune");
      // Only films are offered: the book of the same name isn't. Checked while the list is open.
      const offered = await screen.findByRole("button", { name: "Dune (2021)" });
      expect(screen.queryByRole("button", { name: "Dune Messiah" })).not.toBeInTheDocument();
      await userEvent.click(offered);
      expect(screen.getByText(/Logs to:\s*Dune \(2021\)/)).toBeInTheDocument();

      await userEvent.click(screen.getByRole("radio", { name: "3 stars" }));
      await userEvent.click(screen.getByRole("button", { name: /^Log$/ }));

      expect(await screen.findByText("The inbox")).toBeInTheDocument();
      expect(hub.resolved.get(12)).toEqual({ rating: 3, target: { type: "entity", entityId: villeneuve.id } });
    });

    it("AC3.3: Change… → New logs as a new film under the edited title", async () => {
      const hub = fakeWatchHub([makeWatch({ id: 12, title: "Dune", entity: dune })]);
      renderRate(12);

      await userEvent.click(await screen.findByRole("button", { name: /Change/ }));
      await userEvent.click(screen.getByRole("button", { name: "New film" }));
      const title = screen.getByRole("textbox", { name: "Title" });
      expect(title).toHaveValue("Dune");
      await userEvent.clear(title);
      await userEvent.type(title, "Dune (1984)");
      expect(screen.getByText(/New:\s*Dune \(1984\)/)).toBeInTheDocument();

      await userEvent.click(screen.getByRole("button", { name: "Log without rating" }));

      expect(await screen.findByText("The inbox")).toBeInTheDocument();
      expect(hub.resolved.get(12)).toEqual({ rating: null, target: { type: "new", title: "Dune (1984)" } });
    });

    it("AC3.3: a picked rating is an unsaved draft until it's sent", async () => {
      fakeWatchHub([makeWatch({ id: 12, entity: dune })]);
      const { unmount } = renderRate(12);
      await screen.findByRole("button", { name: /^Log$/ });
      expect(hasUnsavedChanges()).toBe(false);

      await userEvent.click(screen.getByRole("radio", { name: "4 stars" }));
      expect(hasUnsavedChanges()).toBe(true);

      unmount();
      expect(hasUnsavedChanges()).toBe(false);
    });

    it("AC3.3: an edited title is an unsaved draft too, with no rating picked", async () => {
      fakeWatchHub([makeWatch({ id: 12, title: "Dune", entity: dune })]);
      const { unmount } = renderRate(12);
      await userEvent.click(await screen.findByRole("button", { name: /Change/ }));
      await userEvent.click(screen.getByRole("button", { name: "New film" }));
      const title = screen.getByRole("textbox", { name: "Title" });
      await userEvent.clear(title);
      await userEvent.type(title, "Dune (1984)");

      expect(hasUnsavedChanges()).toBe(true);

      unmount();
      expect(hasUnsavedChanges()).toBe(false);
    });

    it("AC3.3: a film picked through Change… is an unsaved draft too, with no rating picked", async () => {
      await seedLocalDb({ entities: [makeEntity({ category: "movie", title: "Dune (2021)" })] });
      fakeWatchHub([makeWatch({ id: 12, title: "Dune", entity: null })]);
      const { unmount } = renderRate(12);
      await userEvent.click(await screen.findByRole("button", { name: /Change/ }));
      await userEvent.type(screen.getByRole("textbox", { name: "Search films" }), "Dune");
      await userEvent.click(await screen.findByRole("button", { name: "Dune (2021)" }));

      expect(hasUnsavedChanges()).toBe(true);

      unmount();
      expect(hasUnsavedChanges()).toBe(false);
    });
  });

  describe("a watch that's no longer pending", () => {
    it("AC3.4: a logged watch shows where it went, linking there, and no buttons", async () => {
      fakeWatchHub([makeWatch({ id: 12, status: "logged", entity: dune, logId: 40 })]);
      renderRate(12);

      const link = await screen.findByRole("link", { name: /Dune: Part Two/ });
      expect(screen.getByText(/Logged to/)).toBeInTheDocument();
      expect(link).toHaveAttribute("href", "/entity/5");
      expect(screen.queryByRole("button", { name: /^Log$/ })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Log without rating" })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Don't log" })).not.toBeInTheDocument();
      expect(screen.queryByRole("radiogroup", { name: "Rating" })).not.toBeInTheDocument();
    });

    it("AC3.4: a discarded watch says \"Not logged\" and has no buttons", async () => {
      fakeWatchHub([makeWatch({ id: 12, status: "discarded" })]);
      renderRate(12);

      expect(await screen.findByText("Not logged")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /^Log$/ })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Don't log" })).not.toBeInTheDocument();
    });

    it("AC3.4: a 409 on submit (handled from the notification meanwhile) shows the outcome, not an error", async () => {
      const hub = fakeWatchHub([makeWatch({ id: 12, entity: dune })]);
      renderRate(12);
      await userEvent.click(await screen.findByRole("radio", { name: "4 stars" }));
      // The notification's "Log, no rating" got there first.
      Object.assign(hub.watches[0], { status: "logged", logId: 41 });

      await userEvent.click(screen.getByRole("button", { name: /^Log$/ }));

      expect(await screen.findByText(/Logged to/)).toBeInTheDocument();
      expect(screen.getByRole("link", { name: /Dune: Part Two/ })).toHaveAttribute("href", "/entity/5");
      expect(screen.queryByText(/already logged|409|couldn't|error/i)).not.toBeInTheDocument();
      expect(screen.queryByText("The inbox")).not.toBeInTheDocument();
    });
  });

  describe("a title clash", () => {
    it("AC3.5: resolving as new into a clash shows the hub's message and keeps the rating and title", async () => {
      const message = "A film called Dune already exists: pick it or change the title";
      const hub = fakeWatchHub([makeWatch({ id: 12, title: "Dune", year: null, entity: dune })]);
      renderRate(12);
      await userEvent.click(await screen.findByRole("button", { name: /Change/ }));
      await userEvent.click(screen.getByRole("button", { name: "New film" }));
      await userEvent.click(screen.getByRole("radio", { name: "5 stars" }));
      hub.failResolve(12, 400, message);

      await userEvent.click(screen.getByRole("button", { name: /^Log$/ }));

      expect(await screen.findByText(message)).toBeInTheDocument();
      expect(screen.getByRole("radio", { name: "5 stars" })).toHaveAttribute("aria-checked", "true");
      expect(screen.getByRole("textbox", { name: "Title" })).toHaveValue("Dune");
      expect(screen.queryByText("The inbox")).not.toBeInTheDocument();
      await waitFor(() => expect(hub.watches[0].status).toBe("pending"));
    });
  });
});
