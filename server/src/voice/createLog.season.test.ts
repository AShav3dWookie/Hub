import { describe, it, expect, afterEach, vi } from "vitest";
import fs from "node:fs";
import { z } from "zod";
import { createTestDb } from "../testUtils/testDb.js";
import { handleVoiceCommand } from "../services/voiceService.js";
import { getLogById } from "../services/logService.js";
import type { VoiceParser } from "../lib/voiceModel.js";

/**
 * Slice 4 (jellyfin-watch-logging), AC4.4: voice's create_log carries a TV season. The model's
 * answer is faked; `npm run voice:check` (the real model, costs money, ask first) runs the phrase
 * table this slice adds lines to.
 */

/** Monday 2 November 2026, 10:00 in London (GMT). */
const CLOCK = { now: new Date("2026-11-02T10:00:00Z"), timeZone: "Europe/London" };

/** Every create_log field left unsaid; the slice adds `season`. */
const UNSAID = {
  time: null,
  autoDelete: null,
  rating: null,
  releaseYear: null,
  author: null,
  notes: null,
  people: [],
  season: null,
};

describe("create_log with a season", () => {
  let ctx: ReturnType<typeof createTestDb>;
  afterEach(() => {
    ctx?.cleanup();
    vi.restoreAllMocks();
  });

  /** Say `text` with the model answering create_log with `input`. */
  function say(input: Record<string, unknown>, text: string) {
    const parser: VoiceParser = vi.fn().mockResolvedValue({ action: "create_log", input: { ...UNSAID, ...input } });
    return handleVoiceCommand(ctx.db, text, parser, CLOCK);
  }

  async function savedLog(reply: Awaited<ReturnType<typeof say>>) {
    if (reply.action !== "create_log") throw new Error(`expected create_log, got ${reply.action}`);
    return getLogById(ctx.db, reply.log.id);
  }

  it("AC4.4: \"I watched season 3 of Severance\" logs TV with season 3", async () => {
    ctx = createTestDb();
    const reply = await say(
      { category: "tv", title: "Severance", date: "2026-01-01", season: 3 },
      "I watched season 3 of Severance",
    );

    expect(reply).toMatchObject({ action: "create_log", log: { category: "tv", title: "Severance" } });
    expect(await savedLog(reply)).toMatchObject({ date: "2026-01-01", season: 3 });
  });

  it("AC4.4: TV with no season said is logged without one", async () => {
    ctx = createTestDb();
    const reply = await say({ category: "tv", title: "Severance", date: "2026-01-01" }, "I watched Severance");
    expect((await savedLog(reply)).season).toBeNull();
  });

  it("AC4.4: a season on another category isn't stored", async () => {
    ctx = createTestDb();
    const reply = await say(
      { category: "movie", title: "Dune Part Two", date: "2026-11-01", season: 2 },
      "I watched Dune Part Two yesterday",
    );
    expect((await savedLog(reply)).season).toBeNull();
  });

  it("AC4.4: the model is told about seasons: the rules and the create_log input both mention one", async () => {
    const rules = fs.readFileSync(new URL("./rules.md", import.meta.url), "utf8");
    expect(rules).toMatch(/season/i);

    const { VOICE_ACTIONS } = await import("./actions.js");
    const createLog = VOICE_ACTIONS.find((a) => a.name === "create_log");
    expect(createLog).toBeDefined();
    expect(JSON.stringify(z.toJSONSchema(createLog!.input))).toMatch(/"season"/);
  });

  it("AC4.4: the phrase table has TV season lines", () => {
    const table = fs.readFileSync(new URL("../scripts/voiceCheck.ts", import.meta.url), "utf8");
    const tvLines = table.split("\n").filter((line) => /category: "tv"/.test(line));
    expect(tvLines.some((line) => /season: \d/.test(line))).toBe(true);
  });
});
