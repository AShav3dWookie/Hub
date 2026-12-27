import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { screen } from "@testing-library/react";
import { renderWithProviders } from "../test/renderWithProviders.js";
import { resetFixtureCounters } from "../test/seedLocalDb.js";
import { fakeWatchHub, makeWatch, resetWatchIds, setOnline } from "../test/watchFixtures.js";
import { Home } from "./Home.js";

/** Home carries the Jellyfin card (AC3.6); the card's own rules are in WatchesCard.test.tsx. */
describe("Home: watches to rate", () => {
  beforeEach(() => {
    resetFixtureCounters();
    resetWatchIds();
    setOnline(true);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("AC3.6: Home shows \"N to rate\" linking to /watches when watches are pending", async () => {
    fakeWatchHub([makeWatch(), makeWatch()]);
    renderWithProviders(<Home />);

    const link = await screen.findByRole("link", { name: /2 to rate/ });
    expect(link).toHaveAttribute("href", "/watches");
  });

  it("AC3.6: Home shows no card when none are pending", async () => {
    fakeWatchHub([]);
    renderWithProviders(<Home />);

    await screen.findByRole("heading", { level: 1 });
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText(/to rate|to review/)).not.toBeInTheDocument();
  });
});
