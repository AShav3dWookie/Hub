import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { screen, within } from "@testing-library/react";
import { Routes, Route } from "react-router-dom";
import type { WatchProgressDTO } from "@logger/shared";
import { renderWithProviders } from "../test/renderWithProviders.js";
import { fakeWatchHub, makeWatch, resetWatchIds, setOnline } from "../test/watchFixtures.js";
import { Watches } from "./Watches.js";

/**
 * Slice 4 (jellyfin-watch-logging), AC4.8, the inbox: the "In progress" strip from the hub's
 * `inProgress`, and a TV season's number on its row.
 */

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

const progress = (over: Partial<WatchProgressDTO>): WatchProgressDTO => ({
  seriesTitle: "Severance",
  season: 2,
  watched: 4,
  total: 10,
  updatedAt: "2026-12-15T22:41:07.000Z",
  ...over,
});

describe("/watches: TV seasons", () => {
  beforeEach(() => {
    resetWatchIds();
    setOnline(true);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("AC4.8: an \"In progress\" strip lists each season part-watched as \"Severance S2 · 4 of 10\", in the hub's order", async () => {
    fakeWatchHub([], undefined, [
      progress({ seriesTitle: "Andor", season: 1, watched: 3, total: 12 }),
      progress({ seriesTitle: "Severance", season: 2, watched: 4, total: 10 }),
    ]);
    renderInbox();

    const strip = await screen.findByRole("region", { name: "In progress" });
    const text = strip.textContent ?? "";
    expect(text).toMatch(/Andor S1 · 3 of 12/);
    expect(text).toMatch(/Severance S2 · 4 of 10/);
    expect(text.indexOf("Andor")).toBeLessThan(text.indexOf("Severance"));
  });

  it("AC4.8: with nothing in progress there is no strip", async () => {
    fakeWatchHub([makeWatch({ title: "Heat" })]);
    renderInbox();

    await screen.findByRole("link", { name: /Heat/ });
    expect(screen.queryByRole("region", { name: "In progress" })).not.toBeInTheDocument();
  });

  it("AC4.8: a finished season's row shows the series and its season", async () => {
    fakeWatchHub([
      makeWatch({ id: 30, kind: "tv_season", title: "Severance", year: 2022, season: 2, episodeCount: 10, entity: null }),
      makeWatch({ id: 31, title: "Heat", year: 1995 }),
    ]);
    renderInbox();

    const toRate = await screen.findByRole("region", { name: /to rate/i });
    const season = await within(toRate).findByRole("link", { name: /Severance/ });
    expect(season).toHaveTextContent(/\bS2\b/);
    expect(season).toHaveAttribute("href", "/watches/30");
    expect(within(toRate).getByRole("link", { name: /Heat/ })).not.toHaveTextContent(/\bS\d+\b/);
  });
});
