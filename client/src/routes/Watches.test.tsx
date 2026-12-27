import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Routes, Route } from "react-router-dom";
import { renderWithProviders } from "../test/renderWithProviders.js";
import { fakeWatchHub, makeWatch, resetWatchIds, setOnline, WATCHED_DATE } from "../test/watchFixtures.js";
import { Watches } from "./Watches.js";

vi.mock("../api/afterMutation.js", () => ({
  refreshAfterMutation: (qc: { invalidateQueries: () => unknown }) => {
    void qc.invalidateQueries();
    return Promise.resolve();
  },
}));

function renderInbox() {
  return renderWithProviders(
    <Routes>
      <Route path="/watches" element={<Watches />} />
      <Route path="/watches/:id" element={<p>Rate screen</p>} />
    </Routes>,
    { route: "/watches" },
  );
}

const toRateSection = () => screen.getByRole("region", { name: /to rate/i });
const historySection = () => screen.getByRole("region", { name: "From history" });

describe("/watches", () => {
  beforeEach(() => {
    resetWatchIds();
    setOnline(true);
  });
  afterEach(() => vi.unstubAllGlobals());

  describe("To rate", () => {
    it("AC3.1: lists the pending watches newest first, with poster, title, year and watched date", async () => {
      fakeWatchHub([
        makeWatch({ id: 12, title: "Dune: Part Two", year: 2024, watchedAt: "2026-12-15T20:00:00.000Z" }),
        makeWatch({ id: 7, title: "Arrival", year: 2016, watchedAt: "2026-12-10T20:00:00.000Z" }),
      ]);
      renderInbox();

      const rows = await within(await screen.findByRole("region", { name: /to rate/i })).findAllByRole("link");
      expect(rows).toHaveLength(2);
      expect(rows[0]).toHaveTextContent("Dune: Part Two");
      expect(rows[0]).toHaveTextContent("2024");
      expect(rows[0]).toHaveTextContent(WATCHED_DATE);
      expect(rows[1]).toHaveTextContent("Arrival");
      expect(rows[1]).toHaveTextContent("2016");
      expect(rows[0].querySelector('img[src="/api/watches/12/poster"]')).not.toBeNull();
    });

    it("AC3.1: a watch without a poster gets a placeholder, not a broken image", async () => {
      fakeWatchHub([makeWatch({ id: 3, title: "Home Video", posterUrl: null })]);
      renderInbox();

      const row = await within(await screen.findByRole("region", { name: /to rate/i })).findByRole("link");
      expect(row).toHaveTextContent("Home Video");
      expect(row.querySelector('img[src*="/poster"]')).toBeNull();
      expect(row.querySelector('img[src=""], img:not([src])')).toBeNull();
    });

    it("AC3.1: each row opens its rate screen", async () => {
      fakeWatchHub([makeWatch({ id: 12, title: "Dune: Part Two" })]);
      renderInbox();

      await userEvent.click(await screen.findByRole("link", { name: /Dune: Part Two/ }));

      expect(await screen.findByText("Rate screen")).toBeInTheDocument();
    });

    it("AC3.1: a watch whose film already has a log says \"Already logged\"", async () => {
      fakeWatchHub([
        makeWatch({ id: 1, title: "Seen Before", alreadyLogged: true, entity: { id: 4, title: "Seen Before", releaseYear: 2024 } }),
        makeWatch({ id: 2, title: "Brand New" }),
      ]);
      renderInbox();

      const seen = await screen.findByRole("link", { name: /Seen Before/ });
      expect(seen).toHaveTextContent("Already logged");
      expect(screen.getByRole("link", { name: /Brand New/ })).not.toHaveTextContent("Already logged");
    });

    it("AC3.1: with nothing pending it says there's nothing to rate", async () => {
      fakeWatchHub([makeWatch({ id: 1, status: "logged" })]);
      renderInbox();

      expect(await screen.findByText(/nothing to rate/i)).toBeInTheDocument();
      expect(screen.queryByRole("link", { name: /Film 1/ })).not.toBeInTheDocument();
    });

    it("AC3.1: offline it says it needs a connection instead of showing a list", async () => {
      const hub = fakeWatchHub([makeWatch({ id: 1, title: "Dune" })]);
      setOnline(false);
      renderInbox();

      expect(await screen.findByText(/needs a connection/i)).toBeInTheDocument();
      expect(screen.queryByText(/nothing to rate/i)).not.toBeInTheDocument();
      expect(screen.queryByRole("link", { name: /Dune/ })).not.toBeInTheDocument();
      expect(hub.fetch).not.toHaveBeenCalled();
    });
  });

  describe("From history", () => {
    const history = () => [
      makeWatch({ id: 1, title: "Fresh Film", backfill: true }),
      makeWatch({ id: 2, title: "Another Film", backfill: true }),
      makeWatch({ id: 3, title: "Logged Before", backfill: true, alreadyLogged: true, entity: { id: 9, title: "Logged Before", releaseYear: 2024 } }),
      makeWatch({ id: 4, title: "Live Watch" }),
    ];

    it("AC3.2: backfill watches are in their own From history section, not To rate", async () => {
      fakeWatchHub(history());
      renderInbox();

      await screen.findByText("Fresh Film");
      expect(within(historySection()).getByText("Fresh Film")).toBeInTheDocument();
      expect(within(historySection()).getByText("Logged Before")).toBeInTheDocument();
      expect(within(historySection()).queryByText("Live Watch")).not.toBeInTheDocument();
      expect(within(toRateSection()).getByText("Live Watch")).toBeInTheDocument();
      expect(within(toRateSection()).queryByText("Fresh Film")).not.toBeInTheDocument();
    });

    it("AC3.2: Log all unrated asks first; Cancel sends nothing", async () => {
      const hub = fakeWatchHub(history());
      renderInbox();
      await screen.findByText("Fresh Film");

      await userEvent.click(within(historySection()).getByRole("button", { name: "Log all unrated" }));
      expect(hub.bulk).toHaveLength(0);
      await userEvent.click(within(historySection()).getByRole("button", { name: "Cancel" }));

      expect(hub.bulk).toHaveLength(0);
      expect(within(historySection()).getByText("Fresh Film")).toBeInTheDocument();
    });

    it("AC3.2: Log all unrated, confirmed, says how many were logged and skipped, and the skipped stay listed", async () => {
      const hub = fakeWatchHub(history());
      renderInbox();
      await screen.findByText("Fresh Film");

      await userEvent.click(within(historySection()).getByRole("button", { name: "Log all unrated" }));
      await userEvent.click(within(historySection()).getByRole("button", { name: "Confirm" }));

      expect(await screen.findByText(/logged 2\b/i)).toBeInTheDocument();
      expect(screen.getByText(/skipped 1\b/i)).toBeInTheDocument();
      expect(hub.bulk).toEqual([{ action: "log" }]);
      await waitFor(() => expect(screen.queryByText("Fresh Film")).not.toBeInTheDocument());
      expect(screen.queryByText("Another Film")).not.toBeInTheDocument();
      expect(within(historySection()).getByText("Logged Before")).toBeInTheDocument();
      expect(within(toRateSection()).getByText("Live Watch")).toBeInTheDocument();
    });

    it("AC3.2: Discard all, confirmed, discards every history watch and leaves To rate alone", async () => {
      const hub = fakeWatchHub(history());
      renderInbox();
      await screen.findByText("Fresh Film");

      await userEvent.click(within(historySection()).getByRole("button", { name: "Discard all" }));
      expect(hub.bulk).toHaveLength(0);
      await userEvent.click(within(historySection()).getByRole("button", { name: "Confirm" }));

      await waitFor(() => expect(screen.queryByText("Logged Before")).not.toBeInTheDocument());
      expect(hub.bulk).toEqual([{ action: "discard" }]);
      expect(screen.queryByRole("region", { name: "From history" })).not.toBeInTheDocument();
      expect(within(toRateSection()).getByText("Live Watch")).toBeInTheDocument();
    });

    it("AC3.2: with no backfill there is no From history section", async () => {
      fakeWatchHub([makeWatch({ id: 4, title: "Live Watch" })]);
      renderInbox();

      await screen.findByText("Live Watch");
      expect(screen.queryByRole("region", { name: "From history" })).not.toBeInTheDocument();
    });
  });
});
