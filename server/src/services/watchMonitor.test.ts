import { afterEach, describe, expect, it } from "vitest";
import type { PluginPingRequest } from "@logger/shared";
import { createTestDb } from "../testUtils/testDb.js";
import { createDeviceToken, revokeDeviceToken } from "./deviceTokensService.js";
import { listLogs } from "./serverLogService.js";
import { checkPluginSilence, describeGap, PLUGIN_QUIET_MS } from "./watchMonitor.js";
import { recordPluginReport } from "./watchService.js";

/**
 * What the hub's log says about the Jellyfin plugin's own health (docs/logs.md, `watches`): only
 * changes, so a steady 15-minute ping adds nothing, and a plugin gone quiet is noticed once.
 */

const T0 = new Date("2026-12-27T10:00:00.000Z");
const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);
const healthy: PluginPingRequest = { outboxQueued: 0, deadLetters: 0, lastError: null };

describe("watchMonitor", () => {
  let ctx: ReturnType<typeof createTestDb>;

  afterEach(() => ctx?.cleanup());

  function setup() {
    ctx = createTestDb();
    const token = createDeviceToken(ctx.db, "Living room Jellyfin", "jellyfin");
    const report = (minutes: number, values: Partial<PluginPingRequest> = {}) =>
      recordPluginReport(ctx.db, token.id, { ...healthy, ...values }, { now: at(minutes) });
    const lines = () => listLogs(ctx.db, { source: "watches", limit: 1000 }).map((l) => `${l.level} ${l.message}`);
    return { db: ctx.db, token, report, lines };
  }

  describe("plugin health changes", () => {
    it("the first report says the plugin reported in, by its token's name", () => {
      const { report, lines } = setup();
      report(0, { outboxQueued: 2 });
      expect(lines()).toEqual(['info Jellyfin plugin "Living room Jellyfin" reported in: 2 queued, 0 given up']);
    });

    it("a steady ping logs nothing", () => {
      const { report, lines } = setup();
      report(0);
      report(15);
      report(30, { outboxQueued: 1 });
      report(45);
      expect(lines()).toHaveLength(1);
    });

    it("more given-up events is a warn with the count and the plugin's error", () => {
      const { report, lines } = setup();
      report(0);
      report(15, { deadLetters: 2, lastError: "hub refused the event (400)" });
      expect(lines().at(-1)).toBe(
        'warn Jellyfin plugin "Living room Jellyfin" gave up on 2 more events (2 in all); reports an error: hub refused the event (400)',
      );
      report(30, { deadLetters: 3, lastError: "hub refused the event (400)" });
      expect(lines().at(-1)).toBe('warn Jellyfin plugin "Living room Jellyfin" gave up on 1 more event (3 in all)');
    });

    it("a new error is a warn once, not again while it repeats", () => {
      const { report, lines } = setup();
      report(0);
      report(15, { outboxQueued: 4, lastError: "connection refused" });
      report(30, { outboxQueued: 5, lastError: "connection refused" });
      const warns = lines().filter((l) => l.startsWith("warn"));
      expect(warns).toEqual(['warn Jellyfin plugin "Living room Jellyfin" reports an error: connection refused']);
    });

    it("a first report that already has problems is logged as both news and a warn", () => {
      const { report, lines } = setup();
      report(0, { outboxQueued: 3, deadLetters: 1, lastError: "hub unreachable" });
      expect(lines()).toEqual([
        'info Jellyfin plugin "Living room Jellyfin" reported in: 3 queued, 1 given up',
        'warn Jellyfin plugin "Living room Jellyfin" gave up on 1 more event (1 in all); reports an error: hub unreachable',
      ]);
    });

    it("recovery is an info: the error cleared, and the given-up events cleared", () => {
      const { report, lines } = setup();
      report(0, { outboxQueued: 4, deadLetters: 1, lastError: "connection refused" });
      report(15, { outboxQueued: 0, deadLetters: 1, lastError: null });
      expect(lines().at(-1)).toBe('info Jellyfin plugin "Living room Jellyfin" recovered: no error now, 0 queued');
      report(30);
      expect(lines().at(-1)).toBe('info Jellyfin plugin "Living room Jellyfin" has no given-up events now');
    });

    it("a ping after a quiet spell says how long it was quiet", () => {
      const { report, lines } = setup();
      report(0);
      report(15 + 3 * 60);
      expect(lines().at(-1)).toBe('info Jellyfin plugin "Living room Jellyfin" is reporting again after 3 hours');
    });

    it("a very long error is cut short", () => {
      const { report, lines } = setup();
      report(0);
      report(15, { lastError: "x".repeat(2000) });
      const warn = lines().at(-1) ?? "";
      expect(warn.length).toBeLessThan(400);
      expect(warn.endsWith("…")).toBe(true);
    });
  });

  describe("silence", () => {
    it("no report for over an hour is one warn naming the last report", () => {
      const { db, report, lines } = setup();
      report(0);
      checkPluginSilence(db, at(60));
      expect(lines().filter((l) => l.startsWith("warn"))).toEqual([]);

      checkPluginSilence(db, at(61));
      checkPluginSilence(db, at(66));
      checkPluginSilence(db, at(60 * 24));
      const warns = lines().filter((l) => l.startsWith("warn"));
      expect(warns).toEqual([
        `warn No report from Jellyfin plugin "Living room Jellyfin" since ${T0.toISOString()} (it pings every 15 minutes): Jellyfin may be down or unable to reach the hub`,
      ]);
    });

    it("each quiet spell is warned about once", () => {
      const { db, report, lines } = setup();
      report(0);
      checkPluginSilence(db, at(90));
      report(120);
      checkPluginSilence(db, at(121));
      checkPluginSilence(db, at(120 + 90));
      checkPluginSilence(db, at(120 + 95));
      expect(lines().filter((l) => l.startsWith("warn No report"))).toHaveLength(2);
    });

    it("a revoked token, or one that never reported, is not watched", () => {
      const { db, token, report, lines } = setup();
      createDeviceToken(db, "Never used", "jellyfin");
      report(0);
      revokeDeviceToken(db, token.id);
      checkPluginSilence(db, at(PLUGIN_QUIET_MS / 60_000 + 10));
      expect(lines().filter((l) => l.startsWith("warn"))).toEqual([]);
    });
  });

  it("describeGap reads naturally", () => {
    expect(describeGap(61 * 60_000)).toBe("61 minutes");
    expect(describeGap(1 * 60_000)).toBe("1 minute");
    expect(describeGap(5 * 60 * 60_000)).toBe("5 hours");
    expect(describeGap(3 * 24 * 60 * 60_000)).toBe("3 days");
  });
});
