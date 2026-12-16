import type { Router } from "express";
import type { AppDb } from "../db/client.js";
import type { PushOptions } from "./notifications.js";

/**
 * `/api/watches` (docs/jellyfin.md). STUB for slice 1: not yet mounted in app.ts.
 *
 * Guards go on each route, never on the router: the intake routes (`POST /`, `POST /ping`) take
 * `requireDeviceOrSession(db, "jellyfin")`; the inbox routes (list, health, bulk, get, poster,
 * resolve, discard) take `requireAuth` plus `refuseDeviceTokens`, so the plugin's token can't
 * resolve watches even with auth off. The intake answers 201/200 first, then sends the phone
 * prompt without awaiting it. `/api/watches` gets its own 1 MB JSON parser in app.ts, mounted
 * ahead of the global one.
 */
export function createWatchesRouter(db: AppDb, photosDir: string, getPush: () => PushOptions): Router {
  void db;
  void photosDir;
  void getPush;
  throw new Error("not implemented");
}
