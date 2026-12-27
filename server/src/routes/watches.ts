import path from "node:path";
import { Router } from "express";
import type { ZodType } from "zod";
import type { AppDb } from "../db/client.js";
import { config } from "../config.js";
import { NotFoundError } from "../lib/errors.js";
import { idParam } from "../lib/params.js";
import {
  bulkWatchSchema,
  pluginPingSchema,
  resolveWatchSchema,
  watchEventSchema,
  watchProgressSchema,
} from "../lib/validation.js";
import { refuseDeviceTokens, requireAuth } from "../middleware/auth.js";
import { requireDeviceOrSession } from "../middleware/deviceAuth.js";
import { writeLog } from "../services/serverLogService.js";
import {
  bulkWatches,
  discardWatch,
  getInbox,
  getWatch,
  getWatchHealth,
  receiveWatch,
  recordPluginReport,
  recordProgress,
  resolveWatch,
  sendWatchPrompt,
  watchPosterPath,
} from "../services/watchService.js";
import { logRefusedReport } from "../services/watchMonitor.js";
import type { PushOptions } from "./notifications.js";

/**
 * `/api/watches` (docs/jellyfin.md).
 *
 * Guards go on each route, never on the router: the intake routes (`POST /`, `PUT /progress`, `POST /ping`) take
 * `requireDeviceOrSession(db, "jellyfin")`; the inbox routes (list, health, bulk, get, poster,
 * resolve, discard) take `requireAuth` plus `refuseDeviceTokens`, so the plugin's token can't
 * resolve watches even with auth off. The intake answers 201/200 first, then sends the phone
 * prompt without awaiting it. `/api/watches` gets its own 1 MB JSON parser in app.ts, mounted
 * ahead of the global one.
 */
export function createWatchesRouter(db: AppDb, photosDir: string, getPush: () => PushOptions): Router {
  const router = Router();
  const plugin = requireDeviceOrSession(db, "jellyfin");
  const browser = [requireAuth, refuseDeviceTokens];

  /** Parses a plugin report; a refused one is logged (the plugin won't retry it), then still a 400. */
  function parseIntake<T>(schema: ZodType<T>, what: "watch" | "progress report", body: unknown): T {
    const result = schema.safeParse(body);
    if (!result.success) {
      logRefusedReport(db, what, body, result.error);
      throw result.error;
    }
    return result.data;
  }

  router.post("/", plugin, (req, res, next) => {
    const input = parseIntake(watchEventSchema, "watch", req.body);
    receiveWatch(db, photosDir, input)
      .then(({ created, watch }) => {
        res.status(created ? 201 : 200).json({ id: watch.id, status: watch.status });
        // After the response, and never awaited: a slow or silent push service must not hold the
        // plugin's outbox. Only a new, live watch is announced.
        if (created && !watch.backfill) {
          Promise.resolve()
            .then(() => sendWatchPrompt(db, watch, getPush().sendPush))
            .catch((err: unknown) => {
              writeLog(db, {
                level: "warn",
                source: "watches",
                message: `Prompt for watch #${watch.id} couldn't start: ${(err as Error)?.message ?? String(err)}`,
              });
            });
        }
      })
      .catch(next);
  });

  router.post("/ping", plugin, (req, res) => {
    const report = pluginPingSchema.parse(req.body);
    const device = res.locals.device as { id: number } | undefined;
    if (device) recordPluginReport(db, device.id, report);
    res.json({ version: config.appVersion });
  });

  router.put("/progress", plugin, (req, res) => {
    recordProgress(db, parseIntake(watchProgressSchema, "progress report", req.body));
    res.status(204).end();
  });

  // Declared before "/:id" so these aren't read as an id.
  router.get("/", ...browser, (_req, res) => {
    res.json(getInbox(db));
  });

  router.get("/health", ...browser, (_req, res) => {
    res.json(getWatchHealth(db));
  });

  router.post("/bulk", ...browser, (req, res) => {
    res.json(bulkWatches(db, bulkWatchSchema.parse(req.body)));
  });

  router.get("/:id", ...browser, (req, res) => {
    res.json(getWatch(db, idParam(req, "id", "watch id")));
  });

  router.get("/:id/poster", ...browser, (req, res, next) => {
    const file = watchPosterPath(db, photosDir, idParam(req, "id", "watch id"));
    if (!file) throw new NotFoundError("This watch has no poster");
    // `root` keeps sendFile's dotfile rule from looking at the folders above the photos dir. The
    // headers go with the file, so a missing one still answers as JSON. Private: it is the user's
    // own viewing, behind their login.
    const options = {
      root: path.dirname(path.resolve(file)),
      cacheControl: false,
      headers: { "Content-Type": "image/webp", "Cache-Control": "private, no-store" },
    };
    res.sendFile(path.basename(file), options, (err) => {
      if (err) next(new NotFoundError("This watch has no poster"));
    });
  });

  router.post("/:id/resolve", ...browser, (req, res) => {
    const id = idParam(req, "id", "watch id");
    res.json(resolveWatch(db, id, resolveWatchSchema.parse(req.body)));
  });

  router.post("/:id/discard", ...browser, (req, res) => {
    res.json(discardWatch(db, idParam(req, "id", "watch id")));
  });

  return router;
}
