import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { WatchHealthDTO } from "@logger/shared";
import { renderWithProviders } from "../test/renderWithProviders.js";
import { Settings } from "./Settings.js";

vi.mock("../api/localHooks.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/localHooks.js")>();
  return { ...actual, useOnlineStatus: vi.fn(() => true) };
});

/**
 * Settings → Devices for the Jellyfin plugin (AC3.7), against a stand-in for the device-token and
 * watch-health endpoints. Assertions are about what the screen shows.
 */
type Device = { id: number; name: string; scope: string; createdAt: string; lastUsedAt: string | null };
let devices: Device[];
let health: WatchHealthDTO;
let nextId: number;

const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const MIN = 60_000;
const HOUR = 60 * MIN;

function fakeServer(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = String(input);
  const json = (body: unknown, status = 200) =>
    Promise.resolve(new Response(body === undefined ? null : JSON.stringify(body), { status }));
  const method = init?.method ?? "GET";
  if (url.includes("/api/watches/health") && method === "GET") return json(health);
  if (!url.includes("/api/device-tokens")) return json({ error: "not faked" }, 404);
  if (method === "GET") return json(devices);
  if (method === "POST") {
    const { name, scope } = JSON.parse(String(init?.body)) as { name: string; scope: string };
    const device = { id: nextId++, name, scope, createdAt: new Date().toISOString(), lastUsedAt: null };
    devices.push(device);
    return json({ ...device, token: `hub_secret-for-${name.replace(/\s/g, "-")}` }, 201);
  }
  return json({ error: "unexpected" }, 500);
}

const section = () => screen.getByRole("heading", { name: "Devices" }).parentElement!;
const rowOf = async (name: string) => (await within(section()).findByText(name)).closest("li")!;

describe("Settings → Devices: the Jellyfin plugin", () => {
  beforeEach(() => {
    devices = [
      { id: 1, name: "Pixel 6", scope: "device", createdAt: "2026-01-01T00:00:00.000Z", lastUsedAt: null },
    ];
    health = { lastWatchAt: null, reports: [] };
    nextId = 2;
    vi.stubGlobal("fetch", vi.fn(fakeServer));
  });
  afterEach(() => vi.unstubAllGlobals());

  it("AC3.7: offers the Jellyfin scope and adds a Jellyfin token, shown once", async () => {
    const user = userEvent.setup();
    renderWithProviders(<Settings />);
    await within(section()).findByText("Pixel 6");
    const scope = within(section()).getByRole("combobox", { name: "What the token can do" });
    expect(within(scope).getByRole("option", { name: /Jellyfin/ })).toHaveValue("jellyfin");

    await user.type(within(section()).getByRole("textbox", { name: "New device name" }), "Jellyfin");
    await user.selectOptions(scope, "jellyfin");
    await user.click(within(section()).getByRole("button", { name: "Add device" }));

    expect(await within(section()).findByRole("textbox", { name: "Token for Jellyfin" })).toHaveValue("hub_secret-for-Jellyfin");
    expect(devices.at(-1)).toMatchObject({ name: "Jellyfin", scope: "jellyfin" });
  });

  it("AC3.7: a Jellyfin token's row shows the last watch, the last report and the reported outbox", async () => {
    devices.push({ id: 7, name: "Jellyfin", scope: "jellyfin", createdAt: "2026-12-01T00:00:00.000Z", lastUsedAt: ago(5 * MIN) });
    health = {
      lastWatchAt: ago(2 * HOUR),
      reports: [{ tokenId: 7, outboxQueued: 3, deadLetters: 1, lastError: "Connection refused", reportedAt: ago(5 * MIN) }],
    };
    renderWithProviders(<Settings />);

    const row = await rowOf("Jellyfin");
    await waitFor(() => expect(row).toHaveTextContent(/Last watch 2 hours ago/));
    expect(row).toHaveTextContent(/Last report 5 min ago/);
    expect(row).toHaveTextContent(/3 queued/);
    expect(row).toHaveTextContent(/1 dead letter\b/);
    expect(row).toHaveTextContent(/Connection refused/);
  });

  it("AC3.7: a Jellyfin token that hasn't reported says \"No report yet\"", async () => {
    devices.push({ id: 7, name: "Jellyfin", scope: "jellyfin", createdAt: "2026-12-01T00:00:00.000Z", lastUsedAt: null });
    health = {
      lastWatchAt: null,
      reports: [{ tokenId: 99, outboxQueued: 8, deadLetters: 0, lastError: null, reportedAt: ago(MIN) }],
    };
    renderWithProviders(<Settings />);

    const row = await rowOf("Jellyfin");
    await waitFor(() => expect(row).toHaveTextContent(/No report yet/));
    expect(row).not.toHaveTextContent(/8 queued/);
  });

  it("AC3.7: other tokens' rows carry no watch health", async () => {
    devices.push({ id: 7, name: "Jellyfin", scope: "jellyfin", createdAt: "2026-12-01T00:00:00.000Z", lastUsedAt: null });
    health = {
      lastWatchAt: ago(2 * HOUR),
      reports: [{ tokenId: 7, outboxQueued: 0, deadLetters: 0, lastError: null, reportedAt: ago(5 * MIN) }],
    };
    renderWithProviders(<Settings />);

    const jellyfin = await rowOf("Jellyfin");
    await waitFor(() => expect(jellyfin).toHaveTextContent(/Last report/));
    const phone = await rowOf("Pixel 6");
    expect(phone).not.toHaveTextContent(/Last watch|Last report|No report yet|queued/);
  });
});
