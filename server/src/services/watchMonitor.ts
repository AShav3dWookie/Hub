import { and, eq } from "drizzle-orm";
import type { ZodError } from "zod";
import type { AppDb } from "../db/client.js";
import { deviceTokens, pluginReports } from "../db/schema.js";
import { LOG_RETENTION_MS, writeLog, writeLogOnce } from "./serverLogService.js";

/**
 * What the hub's log says about the Jellyfin plugin itself, as against the watches it sends
 * (docs/logs.md, `watches`). Three things that would otherwise fail without a word:
 *
 * - **A refused report.** A watch or progress report the intake's validation refuses is a 400,
 *   and the plugin gives up on it for good (a dead letter). That's a contract mismatch, so it is a
 *   `warn` naming what failed. Never the body: it holds the poster.
 * - **Health changes.** The plugin's 15-minute ping carries its outbox. Only a change is logged:
 *   a `warn` when it gives up on more events or reports a new error, an `info` on first contact,
 *   on recovery and on reporting again after a quiet spell.
 * - **Silence.** No ping for `PLUGIN_QUIET_MS` is a `warn`, once per quiet spell
 *   (`checkPluginSilence`, run by `startWatchMonitor` from `index.ts` only).
 */

/** The plugin pings every 15 minutes, so this is four missed pings. */
export const PLUGIN_QUIET_MS = 60 * 60 * 1000;
/** How often `startWatchMonitor` looks for a quiet plugin. */
export const MONITOR_INTERVAL_MS = 5 * 60 * 1000;
/** At most this many validation issues go into one log line. */
const MAX_ISSUES = 5;
/** The plugin's own error text is capped (the schema allows 2000). */
const ERROR_MAX = 300;

type PluginReportRow = typeof pluginReports.$inferSelect;
type ReportValues = Pick<PluginReportRow, "outboxQueued" | "deadLetters" | "lastError" | "reportedAt">;

function warnOrInfo(db: AppDb, level: "info" | "warn", message: string, data: Record<string, unknown> | null, now: Date) {
  writeLog(db, { level, source: "watches", message, data }, now);
}

function clip(text: string, max = ERROR_MAX): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** "2 hours", "45 minutes", "3 days": how long a plugin was quiet. */
export function describeGap(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 120) return `${minutes} minute${minutes === 1 ? "" : "s"}`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} hours`;
  return `${Math.round(hours / 24)} days`;
}

// --- refused reports ---------------------------------------------------------------------------

/** The fields that identify a report, if the body has them as plain values. Never the poster. */
function identify(body: unknown): Record<string, string | number> {
  if (!body || typeof body !== "object") return {};
  const source = body as Record<string, unknown>;
  const out: Record<string, string | number> = {};
  for (const key of ["eventKey", "kind", "title", "seriesTitle", "season"]) {
    const value = source[key];
    if (typeof value === "string") out[key] = clip(value, 200);
    else if (typeof value === "number") out[key] = value;
  }
  return out;
}

/**
 * Logs a watch (`what` "watch") or progress report the intake refused, then the caller rethrows
 * so the plugin still gets the 400. Lists the first few failing fields.
 */
export function logRefusedReport(
  db: AppDb,
  what: "watch" | "progress report",
  body: unknown,
  error: ZodError,
  now: Date = new Date(),
): void {
  const issues = error.issues.slice(0, MAX_ISSUES).map((issue) => {
    const where = issue.path.length > 0 ? issue.path.join(".") : "(body)";
    return `${where}: ${issue.message}`;
  });
  const more = error.issues.length > MAX_ISSUES ? ` (+${error.issues.length - MAX_ISSUES} more)` : "";
  const id = identify(body);
  const name = id.title ?? id.seriesTitle ?? id.eventKey;
  const label = name != null ? ` "${name}"` : "";
  warnOrInfo(
    db,
    "warn",
    `Refused a ${what}${label} from the plugin (400, it won't be retried): ${issues.join("; ")}${more}`,
    { ...id, issues: error.issues.length },
    now,
  );
}

// --- health changes ----------------------------------------------------------------------------

/**
 * Compares a ping with the token's previous one and logs what changed for the worse or better.
 * `previous` is null on the token's first report. A steady ping logs nothing.
 */
export function logPluginReportChange(
  db: AppDb,
  tokenName: string,
  previous: ReportValues | null,
  next: ReportValues,
  now: Date = new Date(),
): void {
  const who = `Jellyfin plugin "${tokenName}"`;
  const data = { outboxQueued: next.outboxQueued, deadLetters: next.deadLetters, lastError: next.lastError };
  const prevDead = previous?.deadLetters ?? 0;

  const problems: string[] = [];
  if (next.deadLetters > prevDead) {
    const added = next.deadLetters - prevDead;
    problems.push(`gave up on ${added} more event${added === 1 ? "" : "s"} (${next.deadLetters} in all)`);
  }
  if (next.lastError && next.lastError !== previous?.lastError) {
    problems.push(`reports an error: ${clip(next.lastError)}`);
  }

  const news: string[] = [];
  if (!previous) {
    news.push(`reported in: ${next.outboxQueued} queued, ${next.deadLetters} given up`);
  } else {
    const gap = Date.parse(next.reportedAt) - Date.parse(previous.reportedAt);
    if (gap > PLUGIN_QUIET_MS) news.push(`is reporting again after ${describeGap(gap)}`);
    if (previous.lastError && !next.lastError) news.push(`recovered: no error now, ${next.outboxQueued} queued`);
    if (prevDead > 0 && next.deadLetters === 0) news.push("has no given-up events now");
  }

  if (news.length > 0) warnOrInfo(db, "info", `${who} ${news.join("; ")}`, data, now);
  if (problems.length > 0) warnOrInfo(db, "warn", `${who} ${problems.join("; ")}`, data, now);
}

// --- silence -----------------------------------------------------------------------------------

/**
 * A `warn` for each Jellyfin token whose last ping is over `PLUGIN_QUIET_MS` old. The message names
 * that ping's time, so each quiet spell logs once (and again only once the first line has been
 * pruned, as a reminder that it is still quiet). A token that never reported is not watched.
 */
export function checkPluginSilence(db: AppDb, now: Date = new Date()): void {
  const rows = db
    .select({ name: deviceTokens.name, reportedAt: pluginReports.reportedAt })
    .from(pluginReports)
    .innerJoin(deviceTokens, and(eq(deviceTokens.id, pluginReports.tokenId), eq(deviceTokens.scope, "jellyfin")))
    .all();
  for (const row of rows) {
    const gap = now.getTime() - Date.parse(row.reportedAt);
    if (!(gap > PLUGIN_QUIET_MS)) continue;
    writeLogOnce(
      db,
      {
        level: "warn",
        source: "watches",
        message:
          `No report from Jellyfin plugin "${row.name}" since ${row.reportedAt} ` +
          "(it pings every 15 minutes): Jellyfin may be down or unable to reach the hub",
        data: { lastReportAt: row.reportedAt },
      },
      LOG_RETENTION_MS,
      now,
    );
  }
}

/** Runs `checkPluginSilence` every `MONITOR_INTERVAL_MS`. Called only from `index.ts`. */
export function startWatchMonitor(db: AppDb): () => void {
  const tick = () => {
    try {
      checkPluginSilence(db);
    } catch (err) {
      writeLogOnce(
        db,
        { level: "error", source: "watches", message: `Plugin check failed: ${(err as Error)?.message ?? String(err)}` },
        60 * 60 * 1000,
      );
    }
  };
  const timer = setInterval(tick, MONITOR_INTERVAL_MS);
  timer.unref();
  return () => clearInterval(timer);
}
