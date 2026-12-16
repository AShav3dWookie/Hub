import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Routes, Route } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { renderWithProviders } from "../test/renderWithProviders.js";
import { fakeWatchHub, makeWatch, resetWatchIds, setOnline } from "../test/watchFixtures.js";
import { WatchesCard } from "./WatchesCard.js";

/** Something else in the app refreshing the hub's data, as a write elsewhere or a return to the app does. */
function RefreshEverything() {
  const qc = useQueryClient();
  return (
    <button type="button" onClick={() => void qc.invalidateQueries()}>
      Refresh everything
    </button>
  );
}

function renderCard() {
  return renderWithProviders(
    <Routes>
      <Route
        path="/"
        element={
          <>
            <WatchesCard />
            <RefreshEverything />
          </>
        }
      />
      <Route path="/watches" element={<p>The inbox</p>} />
    </Routes>,
  );
}

describe("WatchesCard (Home)", () => {
  beforeEach(() => {
    resetWatchIds();
    setOnline(true);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    // A test that went offline must not leave the app thinking it still is.
    window.dispatchEvent(new Event("online"));
  });

  it("AC3.6: shows \"N to rate\" for the pending watches, linking to the inbox", async () => {
    fakeWatchHub([makeWatch(), makeWatch(), makeWatch(), makeWatch({ backfill: true })]);
    renderCard();

    const link = await screen.findByRole("link", { name: /3 to rate/ });
    await userEvent.click(link);
    expect(await screen.findByText("The inbox")).toBeInTheDocument();
  });

  it("AC3.6 (OP-3): counts only watches to rate, not history; with only history it says how many to review", async () => {
    fakeWatchHub([makeWatch({ backfill: true }), makeWatch({ backfill: true })]);
    renderCard();

    expect(await screen.findByRole("link", { name: /2 from history to review/ })).toBeInTheDocument();
    expect(screen.queryByText(/to rate/)).not.toBeInTheDocument();
  });

  it("AC3.6: shows nothing when nothing is pending", async () => {
    const hub = fakeWatchHub([makeWatch({ status: "logged" }), makeWatch({ status: "discarded" })]);
    renderCard();

    await waitFor(() => expect(hub.fetch).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(screen.queryByText(/to rate|to review/)).not.toBeInTheDocument();
  });

  it("AC3.6: shows nothing offline, and doesn't ask the hub", async () => {
    const hub = fakeWatchHub([makeWatch()]);
    setOnline(false);
    renderCard();

    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(screen.queryByText(/to rate|to review/)).not.toBeInTheDocument();
    expect(hub.fetch).not.toHaveBeenCalled();
  });

  it("AC3.6: shows nothing when the hub can't be reached", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    renderCard();

    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(screen.queryByText(/to rate|to review/)).not.toBeInTheDocument();
  });

  // Review R2 (round 1): a count it showed earlier must not outlive the connection.
  it("AC3.6: a card already showing a count disappears when the phone goes offline", async () => {
    fakeWatchHub([makeWatch()]);
    renderCard();
    await screen.findByRole("link", { name: /1 to rate/ });

    act(() => {
      setOnline(false);
      window.dispatchEvent(new Event("offline"));
    });
    await act(() => new Promise((r) => setTimeout(r, 20)));

    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(screen.queryByText(/to rate|to review/)).not.toBeInTheDocument();
  });

  it("AC3.6: a card already showing a count disappears when a refresh can't reach the hub", async () => {
    const hub = fakeWatchHub([makeWatch()]);
    renderCard();
    await screen.findByRole("link", { name: /1 to rate/ });
    const calls = hub.fetch.mock.calls.length;
    hub.fetch.mockRejectedValue(new TypeError("Failed to fetch"));

    await userEvent.click(screen.getByRole("button", { name: "Refresh everything" }));
    await waitFor(() => expect(hub.fetch.mock.calls.length).toBeGreaterThan(calls));
    await act(() => new Promise((r) => setTimeout(r, 20)));

    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(screen.queryByText(/to rate|to review/)).not.toBeInTheDocument();
  });
});
