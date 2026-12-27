import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Routes, Route } from "react-router-dom";
import { renderWithProviders } from "../test/renderWithProviders.js";
import { makeEntity, resetFixtureCounters, seedLocalDb } from "../test/seedLocalDb.js";
import { fakeWatchHub, makeWatch, resetWatchIds, setOnline } from "../test/watchFixtures.js";
import { WatchRate } from "./WatchRate.js";

/**
 * Slice 4 (jellyfin-watch-logging), AC4.8, the rate screen for a TV season: it shows the season,
 * and Change… searches shows, not films. Plus a follow-up from the slice 3 review: a watch that's
 * no longer pending has nothing to keep, so going offline doesn't say a pick is kept.
 */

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

const severanceSeason = (over: Parameters<typeof makeWatch>[0] = {}) =>
  makeWatch({ id: 30, kind: "tv_season", title: "Severance", year: 2022, season: 2, episodeCount: 10, entity: null, ...over });

describe("/watches/:id: a TV season", () => {
  beforeEach(() => {
    resetWatchIds();
    resetFixtureCounters();
    setOnline(true);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    window.dispatchEvent(new Event("online"));
  });

  it("AC4.8: shows the series title and its season", async () => {
    fakeWatchHub([severanceSeason()]);
    renderRate(30);

    expect(await screen.findByRole("heading", { level: 1, name: /Severance/ })).toBeInTheDocument();
    expect(screen.getAllByText(/\bS2\b/).length).toBeGreaterThan(0);
  });

  it("AC4.8: Change… searches shows, not films, and Log logs to the show picked", async () => {
    const show = makeEntity({ category: "tv", title: "Severance (US)" });
    await seedLocalDb({ entities: [show, makeEntity({ category: "movie", title: "Severance Film" })] });
    const hub = fakeWatchHub([severanceSeason()]);
    renderRate(30);

    await userEvent.click(await screen.findByRole("button", { name: /Change/ }));
    await userEvent.type(screen.getByRole("textbox", { name: /^Search/ }), "Severance");
    const offered = await screen.findByRole("button", { name: "Severance (US)" });
    expect(screen.queryByRole("button", { name: "Severance Film" })).not.toBeInTheDocument();
    await userEvent.click(offered);
    expect(screen.getByText(/Logs to:\s*Severance \(US\)/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Log without rating" }));

    expect(await screen.findByText("The inbox")).toBeInTheDocument();
    expect(hub.resolved.get(30)).toEqual({ rating: null, target: { type: "entity", entityId: show.id } });
  });

  it("AC3.4 (slice 3 review follow-up): a handled watch opened from cache offline doesn't say a pick is kept", async () => {
    fakeWatchHub([severanceSeason({ status: "logged", entity: { id: 5, title: "Severance", releaseYear: null }, logId: 40 })]);
    renderRate(30);
    expect(await screen.findByText(/Logged to/)).toBeInTheDocument();

    act(() => {
      setOnline(false);
      window.dispatchEvent(new Event("offline"));
    });

    expect(screen.getByText(/Logged to/)).toBeInTheDocument();
    expect(screen.queryByText(/picked/i)).not.toBeInTheDocument();
  });
});
