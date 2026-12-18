import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Routes, Route } from "react-router-dom";
import { renderWithProviders } from "../test/renderWithProviders.js";
import { primeRepo } from "../test/mockRepo.js";
import { pendingOutbox } from "../local/outbox.js";
import { EntityDetail } from "./EntityDetail.js";
import type { Category, LogDTO } from "@logger/shared";

/**
 * Slice 4 (jellyfin-watch-logging), AC4.3: a show's history shows "S3" on a log with season 3 and
 * nothing on one without, and the TV edit form has the Season field.
 */

vi.mock("../local/repo.js");
vi.mock("../api/afterMutation.js", () => ({
  refreshAfterMutation: (qc: { invalidateQueries: () => unknown }) => {
    void qc.invalidateQueries();
    return Promise.resolve();
  },
}));
import { repo } from "../local/repo.js";

const NOW = "2024-05-01T00:00:00.000Z";

function log(overrides: Partial<LogDTO> = {}): LogDTO {
  return {
    id: 1,
    entityId: 5,
    rating: 4,
    date: "2026-01-01",
    notes: null,
    people: [],
    photos: [],
    albums: [],
    autoDelete: false,
    time: null,
    season: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function setEntity(category: Category, logs: LogDTO[]) {
  vi.mocked(repo.getEntityDetail).mockResolvedValue({
    type: "entity",
    id: 5,
    category,
    title: `A ${category}`,
    createdAt: NOW,
    releaseYear: null,
    author: null,
    logs,
    visitCount: logs.length,
    averageRating: 4,
    latestDate: logs[0]?.date ?? null,
  });
}

function renderDetail({ editing = false } = {}) {
  return renderWithProviders(
    <Routes>
      <Route path="/entity/:id" element={<EntityDetail />} />
    </Routes>,
    { route: "/entity/5", editing },
  );
}

describe("EntityDetail: a TV log's season", () => {
  beforeEach(() => {
    primeRepo(repo);
    vi.stubGlobal("fetch", vi.fn());
  });

  it("AC4.3: the history shows \"S3\" on a log with season 3", async () => {
    setEntity("tv", [log({ date: "2026-01-01", season: 3, notes: "with a season" })]);
    renderDetail();

    await screen.findByText("with a season");
    expect(screen.getByText(/\bS3\b/)).toBeInTheDocument();
  });

  it("AC4.3: a TV log without a season shows none", async () => {
    setEntity("tv", [log({ date: "2024-01-01", season: null, notes: "without one" })]);
    renderDetail();

    await screen.findByText("without one");
    expect(screen.queryByText(/\bS\d+\b/)).not.toBeInTheDocument();
  });

  it("AC4.3: the TV edit form shows the season and saves a change", async () => {
    setEntity("tv", [log({ season: 3 })]);
    renderDetail({ editing: true });

    await userEvent.click(await screen.findByRole("button", { name: "Edit" }));
    const season = screen.getByLabelText(/^Season/) as HTMLInputElement;
    expect(season.value).toBe("3");
    fireEvent.change(season, { target: { value: "4" } });
    await userEvent.click(screen.getByRole("button", { name: "Save" }));

    await vi.waitFor(async () => expect(await pendingOutbox()).toHaveLength(1));
    expect((await pendingOutbox())[0]).toMatchObject({ type: "log.update", payload: { logId: 1, season: 4 } });
  });

  it("AC4.3: clearing the Season field saves no season", async () => {
    setEntity("tv", [log({ season: 3 })]);
    renderDetail({ editing: true });

    await userEvent.click(await screen.findByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText(/^Season/), { target: { value: "" } });
    await userEvent.click(screen.getByRole("button", { name: "Save" }));

    await vi.waitFor(async () => expect(await pendingOutbox()).toHaveLength(1));
    expect((await pendingOutbox())[0]).toMatchObject({ type: "log.update", payload: { logId: 1, season: null } });
  });

  it("AC4.3: a film's edit form has no Season field and sends none", async () => {
    setEntity("movie", [log({ date: "2024-01-02", notes: "first viewing" })]);
    renderDetail({ editing: true });

    await userEvent.click(await screen.findByRole("button", { name: "Edit" }));
    expect(screen.queryByLabelText(/^Season/)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Save" }));

    await vi.waitFor(async () => expect(await pendingOutbox()).toHaveLength(1));
    expect("season" in ((await pendingOutbox())[0].payload as object)).toBe(false);
  });
});
