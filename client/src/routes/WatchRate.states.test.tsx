import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Routes, Route } from "react-router-dom";
import { renderWithProviders } from "../test/renderWithProviders.js";
import { fakeWatchHub, makeWatch, resetWatchIds, setOnline } from "../test/watchFixtures.js";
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
    </Routes>,
    { route: `/watches/${id}` },
  );
}

describe("/watches/:id: the states around the form", () => {
  beforeEach(() => {
    resetWatchIds();
    setOnline(true);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("offline it says it needs a connection and doesn't ask the hub", async () => {
    const hub = fakeWatchHub([makeWatch({ id: 3 })]);
    setOnline(false);
    renderRate(3);

    expect(await screen.findByText(/needs a connection/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Don't log" })).not.toBeInTheDocument();
    expect(hub.fetch).not.toHaveBeenCalled();
  });

  it("a watch that doesn't exist says so", async () => {
    fakeWatchHub([]);
    renderRate(99);

    expect(await screen.findByText(/doesn't exist/i)).toBeInTheDocument();
  });

  it("when the hub can't be reached on submit, it says so and keeps the rating", async () => {
    const hub = fakeWatchHub([makeWatch({ id: 3 })]);
    renderRate(3);
    await userEvent.click(await screen.findByRole("radio", { name: "2 stars" }));
    const answer = hub.fetch.getMockImplementation()!;
    hub.fetch.mockImplementation((input: RequestInfo | URL, init?: RequestInit) =>
      init?.method === "POST" ? Promise.reject(new TypeError("Failed to fetch")) : answer(input, init),
    );

    await userEvent.click(screen.getByRole("button", { name: "Log" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/couldn't reach the hub/i);
    expect(screen.getByRole("radio", { name: "2 stars" })).toHaveAttribute("aria-checked", "true");
    expect(screen.queryByText("The inbox")).not.toBeInTheDocument();
  });
});
