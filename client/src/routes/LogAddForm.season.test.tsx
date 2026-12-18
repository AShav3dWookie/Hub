import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen, waitFor, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "../test/renderWithProviders.js";
import { pendingOutbox } from "../local/outbox.js";
import { LogAddForm } from "./LogAddForm.js";

/** Slice 4 (jellyfin-watch-logging), AC4.3: the TV add form has an optional Season field. */

vi.mock("../api/afterMutation.js", () => ({
  refreshAfterMutation: (qc: { invalidateQueries: () => unknown }) => {
    void qc.invalidateQueries();
    return Promise.resolve();
  },
}));

function jsonResponse(body: unknown, status = 200) {
  return { ok: status < 400, status, json: async () => body };
}

/** The payload of the queued `log.create` envelope. */
async function queuedLogCreate() {
  const envs = await pendingOutbox();
  const log = envs.find((e) => e.type === "log.create");
  return { log, payload: log?.payload as Record<string, unknown> | undefined };
}

describe("LogAddForm: a TV season", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
    (fetch as ReturnType<typeof vi.fn>).mockResolvedValue(jsonResponse([]));
  });

  it("AC4.3: TV has an optional Season field, and the season picked is queued", async () => {
    renderWithProviders(<LogAddForm category="tv" />);
    const season = screen.getByLabelText(/^Season/) as HTMLInputElement;
    expect(season.value).toBe("");

    await userEvent.type(screen.getByLabelText("Title"), "Severance");
    fireEvent.change(season, { target: { value: "3" } });
    await userEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(async () => expect((await queuedLogCreate()).log).toBeDefined());
    expect((await queuedLogCreate()).payload).toMatchObject({ season: 3 });
  });

  it("AC4.3: TV with the Season left blank queues no season", async () => {
    renderWithProviders(<LogAddForm category="tv" />);
    await userEvent.type(screen.getByLabelText("Title"), "Andor");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(async () => expect((await queuedLogCreate()).log).toBeDefined());
    expect((await queuedLogCreate()).payload?.season ?? null).toBeNull();
  });

  it("AC4.3: no other category has a Season field", () => {
    for (const category of ["movie", "book", "game", "eating_out", "hang_out", "appointment"] as const) {
      const { unmount } = renderWithProviders(<LogAddForm category={category} />);
      expect(screen.queryByLabelText(/^Season/), category).not.toBeInTheDocument();
      unmount();
    }
  });
});
