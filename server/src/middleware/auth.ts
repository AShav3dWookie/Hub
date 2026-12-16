import type { Request, Response, NextFunction } from "express";
import { config } from "../config.js";

// Note: @types/cookie-session's `CookieSessionObject` already has a
// `[propertyName: string]: any` index signature, so custom session fields like
// `authenticated` are accessible without further module augmentation.

export function requireAuth(req: Request, res: Response, next: NextFunction) {
  if (!config.authEnabled) {
    next();
    return;
  }
  if (req.session?.authenticated) {
    next();
    return;
  }
  res.status(401).json({ error: "Authentication required" });
}

/**
 * For routes only a signed-in browser may use, next to `requireAuth`: any `Authorization` header
 * is a 403 `{ error: "This needs a signed-in browser" }`, even with auth off, so a device token
 * (e.g. the Jellyfin plugin's) can't reach them on the LAN.
 */
export function refuseDeviceTokens(req: Request, res: Response, next: NextFunction) {
  if (req.get("authorization")) {
    res.status(403).json({ error: "This needs a signed-in browser" });
    return;
  }
  next();
}
