import express, { type Express } from "express";
import cors from "cors";
import cookieSession from "cookie-session";
import path from "node:path";
import fs from "node:fs";
import type { AppDb } from "./db/client.js";
import { config } from "./config.js";
import { healthRouter } from "./routes/health.js";
import { createEntitiesRouter } from "./routes/entities.js";
import { createLogsRouter } from "./routes/logs.js";
import { createSearchRouter } from "./routes/search.js";
import { createImportantDatesRouter } from "./routes/importantDates.js";
import { createEventsRouter } from "./routes/events.js";
import { createCalendarRouter } from "./routes/calendar.js";
import { createLogPhotosRouter } from "./routes/logPhotos.js";
import { createGalleryRouter } from "./routes/gallery.js";
import { createAlbumsRouter } from "./routes/albums.js";
import { createSyncRouter } from "./routes/sync.js";
import { createListsRouter } from "./routes/lists.js";
import { createTodoRouter } from "./routes/todo.js";
import { createDeviceTokensRouter } from "./routes/deviceTokens.js";
import { createVoiceRouter } from "./routes/voice.js";
import { createDeviceRouter } from "./routes/device.js";
import { createServerLogsRouter } from "./routes/serverLogs.js";
import { requireDeviceOrSession } from "./middleware/deviceAuth.js";
import type { VoiceParser } from "./lib/voiceModel.js";
import { createAuthRouter } from "./routes/auth.js";
import { createNotificationsRouter, createPushResolver, type PushOptions } from "./routes/notifications.js";
import { createWatchesRouter } from "./routes/watches.js";
import { requireAuth } from "./middleware/auth.js";
import { createErrorHandler } from "./middleware/errorHandler.js";

export function createApp(
  db: AppDb,
  photosDir: string = config.photosDir,
  push?: PushOptions,
  /**
   * How voice commands are understood. Omitted: built from config on first use (the real model
   * when ANTHROPIC_API_KEY is set, otherwise none). `null`: no model, so voice commands are
   * refused. Tests pass a fake.
   */
  voiceParser?: VoiceParser | null,
): Express {
  const app = express();

  // Ensure the uploaded-photos directory exists (shares the DB's persistent volume).
  fs.mkdirSync(photosDir, { recursive: true });

  // Behind nginx/Cloudflare the app receives plain HTTP; trusting the proxy's X-Forwarded-Proto
  // is what makes req.protocol / req.secure — and therefore the session cookie's Secure flag —
  // reflect the real external scheme.
  if (config.trustProxy !== false) {
    app.set("trust proxy", config.trustProxy);
  }

  app.use(cors());
  // The Jellyfin plugin's poster rides in the body, so /api/watches takes 1 MB, not the global
  // 100 kB. This must come first: the global parser would answer a 413 before this one ran.
  app.use("/api/watches", express.json({ limit: "1mb" }));
  app.use(express.json());
  app.use(
    cookieSession({
      name: "logger.sid",
      secret: config.sessionSecret,
      maxAge: config.sessionMaxAgeDays * 24 * 60 * 60 * 1000,
      httpOnly: true,
      sameSite: "lax",
      // undefined => cookie-session derives Secure per request from req.protocol.
      secure: config.cookieSecure,
    }),
  );

  // Slide the session expiry forward on activity. cookie-session re-emits Set-Cookie (with a fresh
  // Expires = now + maxAge) only when the session value changes, so stamp a day number at most
  // once per day on authenticated API traffic. A regular visitor never has to log in again; someone
  // away longer than sessionMaxAgeDays comes back to an expired cookie.
  app.use((req, _res, next) => {
    if (req.path.startsWith("/api") && req.session?.authenticated) {
      const today = Math.floor(Date.now() / 86_400_000);
      if (req.session.t !== today) {
        req.session.t = today;
      }
    }
    next();
  });

  app.use("/api", healthRouter);
  app.use("/api/auth", createAuthRouter(db));
  app.use("/api/entities", requireAuth, createEntitiesRouter(db));
  app.use("/api/logs", requireAuth, createLogsRouter(db, photosDir));
  app.use("/api/logs", requireAuth, createLogPhotosRouter(db, photosDir));
  app.use("/api/search", requireAuth, createSearchRouter(db));
  app.use("/api/important-dates", requireAuth, createImportantDatesRouter(db));
  app.use("/api/events", requireAuth, createEventsRouter(db));
  app.use("/api/calendar", requireAuth, createCalendarRouter(db));
  app.use("/api/gallery", requireAuth, createGalleryRouter(db, photosDir));
  app.use("/api/albums", requireAuth, createAlbumsRouter(db, photosDir));
  app.use("/api/lists", requireAuth, createListsRouter(db));
  app.use("/api/todo", requireAuth, createTodoRouter(db));
  app.use("/api/device-tokens", requireAuth, createDeviceTokensRouter(db));
  // A device token or a session: the companion app's widget calls this, not a browser.
  app.use("/api/voice", requireDeviceOrSession(db), createVoiceRouter(db, voiceParser));
  // The hub's own log, for a logs token or a session (docs/logs.md). Ahead of /api/device, whose
  // guard would refuse a logs token; under it so it shares the companion app's Authelia bypass.
  app.use("/api/device/logs", requireDeviceOrSession(db, "logs"), createServerLogsRouter(db));
  // The companion app's list cache and shop tagging (#5). Narrow on purpose — see routes/device.ts.
  app.use("/api/device", requireDeviceOrSession(db), createDeviceRouter(db));
  const getPush = createPushResolver(db, push);
  // Not behind a router-level guard: the plugin's intake takes a jellyfin token, the inbox a session.
  app.use("/api/watches", createWatchesRouter(db, photosDir, getPush));
  app.use("/api/sync", requireAuth, createSyncRouter(db, photosDir));
  app.use("/api/notifications", requireAuth, createNotificationsRouter(db, push, getPush));
  app.use("/api/photos", requireAuth, express.static(photosDir));

  const clientDist = path.resolve(process.cwd(), "public");
  if (fs.existsSync(clientDist)) {
    app.use(
      express.static(clientDist, {
        setHeaders(res, filePath) {
          // The service worker, its Workbox chunks, the manifest and the HTML entry must
          // always revalidate or PWA updates never land. Content-hashed assets are immutable.
          if (/(sw\.js|workbox-[^/\\]+\.js|manifest\.webmanifest|index\.html)$/.test(filePath)) {
            res.setHeader("Cache-Control", "no-cache");
          } else if (/[/\\]assets[/\\]/.test(filePath)) {
            res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
          }
        },
      }),
    );
    app.get(/^(?!\/api).*/, (_req, res) => {
      res.setHeader("Cache-Control", "no-cache");
      res.sendFile(path.join(clientDist, "index.html"));
    });
  }

  app.use(createErrorHandler(db));

  return app;
}
