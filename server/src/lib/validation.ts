import { z } from "zod";
import { CATEGORIES, LOGGABLE_CATEGORIES, NOTE_CATEGORIES } from "@logger/shared";
import { daysInMonth, daysBetween } from "@logger/shared";
import { LIST_ITEM_PRIORITIES, LIST_KINDS, LIST_ITEM_MAX_LENGTH, LIST_NAME_MAX_LENGTH } from "@logger/shared";
import { MAX_SHOP_RADIUS_M, MIN_SHOP_RADIUS_M } from "@logger/shared";
import { DEVICE_NAME_MAX_LENGTH, DEVICE_TOKEN_SCOPES, VOICE_TEXT_MAX_LENGTH } from "@logger/shared";
import { SERVER_LOG_LEVELS, SERVER_LOG_SOURCES } from "@logger/shared";
import { TIME_OF_DAY_PATTERN, WATCH_KINDS } from "@logger/shared";
import { MIN_PASSWORD_LENGTH, MAX_PASSWORD_LENGTH } from "./passwordHash.js";

export const categorySchema = z.enum(CATEGORIES);
export const loggableCategorySchema = z.enum(LOGGABLE_CATEGORIES);
export const noteCategorySchema = z.enum(NOTE_CATEGORIES);

export const personTagSchema = z.object({
  id: z.number().int().positive().optional(),
  name: z.string().trim().min(1).optional(),
});

/** A TV log's season: a whole number of 1 or more. */
const seasonSchema = z.number().int().min(1);

/** An appointment's local time of day, 24-hour `HH:MM`. */
const timeOfDaySchema = z.string().regex(TIME_OF_DAY_PATTERN, "Time must be HH:MM (24-hour)");

export const createEntitySchema = z.object({
  category: categorySchema,
  title: z.string().trim().min(1),
  releaseYear: z.number().int().min(1800).max(2200).nullable().optional(),
  author: z.string().trim().min(1).nullable().optional(),
});

export const createLogSchema = z
  .object({
    entityId: z.number().int().positive().optional(),
    category: loggableCategorySchema.optional(),
    title: z.string().trim().min(1).optional(),
    releaseYear: z.number().int().min(1800).max(2200).nullable().optional(),
    author: z.string().trim().min(1).nullable().optional(),
    rating: z.number().int().min(1).max(5).nullable().optional().default(null),
    date: z.string().min(1),
    notes: z.string().nullable().optional().default(null),
    people: z.array(personTagSchema).default([]),
    autoDelete: z.boolean().optional().default(false),
    time: timeOfDaySchema.nullable().optional(),
    season: seasonSchema.nullable().optional(),
  })
  .refine((data) => data.entityId != null || (data.category && data.title), {
    message: "Either entityId or category+title is required",
  });

export const updateLogSchema = z.object({
  rating: z.number().int().min(1).max(5).nullable().optional().default(null),
  date: z.string().min(1),
  notes: z.string().nullable().optional().default(null),
  people: z.array(personTagSchema).default([]),
  autoDelete: z.boolean().optional().default(false),
  // Absent (not null) keeps the log's time; see UpdateLogRequest.
  time: timeOfDaySchema.nullable().optional(),
  // Absent (not null) keeps the log's season; see UpdateLogRequest.
  season: seasonSchema.nullable().optional(),
});

export const createAlbumSchema = z.object({
  title: z.string().trim().min(1),
  notes: z.string().trim().nullable().optional().default(null),
  dateStart: z.string().trim().min(1).nullable().optional().default(null),
  dateEnd: z.string().trim().min(1).nullable().optional().default(null),
  people: z.array(personTagSchema).default([]),
  eventLogIds: z.array(z.number().int().positive()).default([]),
});

export const updateAlbumSchema = z.object({
  title: z.string().trim().min(1),
  notes: z.string().trim().nullable().optional().default(null),
  dateStart: z.string().trim().min(1).nullable().optional().default(null),
  dateEnd: z.string().trim().min(1).nullable().optional().default(null),
});

export const albumEventSchema = z.object({
  logId: z.number().int().positive(),
});

const listNameSchema = z.string().trim().min(1).max(LIST_NAME_MAX_LENGTH);

export const listKindSchema = z.enum(LIST_KINDS);

export const createListSchema = z.object({
  kind: listKindSchema.optional().default("shopping"),
  name: listNameSchema,
});

export const listLocationSchema = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  radiusM: z.number().int().min(MIN_SHOP_RADIUS_M).max(MAX_SHOP_RADIUS_M),
});

export const updateListSchema = z
  .object({
    name: listNameSchema.optional(),
    isDefault: z.literal(true).optional(),
    location: listLocationSchema.nullable().optional(),
  })
  .refine((v) => v.name != null || v.isDefault != null || v.location !== undefined, {
    message: "Nothing to update — pass name, isDefault and/or location",
  });

/** PUT /api/device/lists/:id/location. Wrapped: a bare JSON null isn't a body express.json() accepts. */
export const deviceListLocationSchema = z.object({
  location: listLocationSchema.nullable(),
});

export const listItemPrioritySchema = z.enum(LIST_ITEM_PRIORITIES);

export const createListItemSchema = z.object({
  text: z.string().trim().min(1).max(LIST_ITEM_MAX_LENGTH),
  priority: listItemPrioritySchema.optional(),
});

export const updateListItemSchema = z.object({
  priority: listItemPrioritySchema,
});

/** `POST /api/todo/today/done` and `/skip`. */
export const todayTodoActionSchema = z.object({
  itemId: z.number().int().positive(),
});

export const createDeviceTokenSchema = z.object({
  name: z.string().trim().min(1).max(DEVICE_NAME_MAX_LENGTH),
  scope: z.enum(DEVICE_TOKEN_SCOPES).default("device"),
});

/** `GET /api/device/logs` — see serverLogService.listLogs. */
export const serverLogsQuerySchema = z.object({
  since: z.string().trim().min(1).optional(),
  level: z.enum(SERVER_LOG_LEVELS).optional(),
  source: z.enum(SERVER_LOG_SOURCES).optional(),
  limit: z.coerce.number().int().min(1).max(5000).optional(),
  format: z.enum(["json", "text"]).default("json"),
});

export const voiceCommandSchema = z.object({
  text: z.string().trim().min(1).max(VOICE_TEXT_MAX_LENGTH),
});

export const listsQuerySchema = z.object({
  kind: listKindSchema.optional().default("shopping"),
});

export const searchQuerySchema = z.object({
  q: z.string().trim().min(1).optional(),
  qMode: z.enum(["all", "any"]).optional(),
  // "album" is not a real Category — the Search filter tab sends it to select searchAlbums().
  category: z.union([categorySchema, z.literal("album")]).optional(),
  dateFrom: z.string().optional(),
  dateTo: z.string().optional(),
  ratingMin: z.coerce.number().int().min(1).max(5).optional(),
  ratingMax: z.coerce.number().int().min(1).max(5).optional(),
  authorContains: z.string().trim().min(1).optional(),
  releaseYearMin: z.coerce.number().int().min(1800).max(2200).optional(),
  releaseYearMax: z.coerce.number().int().min(1800).max(2200).optional(),
  sortBy: z.enum(["date", "title", "rating", "person"]).optional(),
  sortOrder: z.enum(["asc", "desc"]).optional(),
  groupBy: z.enum(["entity", "log"]).optional(),
  visitSortBy: z.enum(["date", "rating", "person"]).optional(),
  visitSortOrder: z.enum(["asc", "desc"]).optional(),
});

export const galleryQuerySchema = z.object({
  cursor: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(100).optional().default(50),
});

export const syncChangesQuerySchema = z.object({
  /** rowSeq high-watermark; 0 (the default) bootstraps the whole dataset. Opaque to clients. */
  since: z.coerce.number().int().min(0).optional().default(0),
  limit: z.coerce.number().int().min(1).max(1000).optional().default(500),
});

const isoDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Expected YYYY-MM-DD")
  .refine((s) => {
    const [y, m, d] = s.split("-").map(Number);
    return y >= 1900 && y <= 2200 && m >= 1 && m <= 12 && d >= 1 && d <= daysInMonth(y, m);
  }, "Invalid date");

export const calendarRangeQuerySchema = z
  .object({ from: isoDateSchema, to: isoDateSchema })
  .refine((q) => q.from <= q.to, { message: "from must be on or before to", path: ["from"] })
  .refine((q) => daysBetween(q.from, q.to) <= 45, { message: "range too large", path: ["to"] });

export const loginSchema = z.object({
  password: z.string().min(1),
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1),
  // The upper bound is bcrypt's: it hashes only the first 72 bytes, so a longer password would be
  // silently truncated and a different long password could log in.
  newPassword: z.string().min(MIN_PASSWORD_LENGTH).max(MAX_PASSWORD_LENGTH),
});

/**
 * A push endpoint is a URL on a browser vendor's push service, which the server will POST to. Every
 * real one is https; refusing anything else keeps a bogus subscription from pointing the scheduler
 * at plain-HTTP or internal addresses.
 */
const pushEndpointUrlSchema = z
  .string()
  .max(2048)
  .url()
  .refine((u) => u.startsWith("https://"), "endpoint must be an https URL");

export const pushEndpointSchema = z.object({ endpoint: pushEndpointUrlSchema });

/** The browser's `PushSubscription.toJSON()`, less the fields the server has no use for. */
export const pushSubscriptionSchema = z.object({
  endpoint: pushEndpointUrlSchema,
  keys: z.object({
    p256dh: z.string().min(1).max(512),
    auth: z.string().min(1).max(512),
  }),
});

/**
 * An `important_date` note carries the recurrence instead of prose, so it needs a tag and a
 * date and may have an empty body; every other note needs a body. Create and update state the
 * same rule, so it is written once here.
 */
function refineNoteShape(
  data: { category?: string; body?: string; tag?: string; eventDate?: string },
  ctx: z.RefinementCtx,
): void {
  if (data.category === "important_date") {
    if (!data.tag) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "tag is required for important_date notes",
        path: ["tag"],
      });
    }
    if (!data.eventDate) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "eventDate is required for important_date notes",
        path: ["eventDate"],
      });
    }
  } else if (!data.body) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "body is required", path: ["body"] });
  }
}

export const createEntityNoteSchema = z
  .object({
    category: noteCategorySchema.optional().default("general"),
    body: z.string().trim().optional().default(""),
    tag: z.string().trim().min(1).optional(),
    eventDate: z.string().trim().min(1).optional(),
  })
  .superRefine(refineNoteShape);

export const updateEntityNoteSchema = z
  .object({
    category: noteCategorySchema.optional(),
    body: z.string().trim().optional().default(""),
    tag: z.string().trim().min(1).optional(),
    eventDate: z.string().trim().min(1).optional(),
  })
  .superRefine(refineNoteShape);


/** Any string or null: a blank one is accepted and ignored later (`presentExternalIds`), never a 400. */
const providerIdSchema = z.string().nullable().optional();

/** `POST /api/watches` (docs/jellyfin.md). Unknown fields are ignored: no `.strict()`. */
const watchEventShape = z.object({
  eventKey: z.string().min(1).max(200),
  kind: z.enum(WATCH_KINDS),
  watchedAt: z.string().datetime({ offset: true }),
  backfill: z.boolean().optional().default(false),
  title: z.string().trim().min(1).max(300),
  year: z.number().int().min(1850).max(2200).nullable().optional(),
  // Only a season uses these (a `tv_season` needs `season >= 1`, checked below): a movie's are
  // ignored and stored null, whatever they hold, `0` included.
  season: z.number().int().nullable().optional(),
  episodeCount: z.number().int().nullable().optional(),
  runtimeMinutes: z.number().int().min(0).nullable().optional(),
  externalIds: z
    .object({ tmdb: providerIdSchema, imdb: providerIdSchema, tvdb: providerIdSchema })
    .optional(),
  jellyfin: z
    .object({
      itemId: z.string().optional(),
      seriesId: z.string().nullable().optional(),
      userName: z.string().optional(),
    })
    .optional(),
  poster: z
    .object({ contentType: z.enum(["image/jpeg", "image/png", "image/webp"]), base64: z.string() })
    .optional(),
});

/**
 * `POST /api/watches` (docs/jellyfin.md). A season needs its number and its series' Jellyfin id:
 * the id is what progress and "already logged" key on, and a season without one is half-understood.
 */
export const watchEventSchema = watchEventShape.superRefine((event, ctx) => {
  if (event.kind !== "tv_season") return;
  if (event.season == null || event.season < 1) {
    ctx.addIssue({ code: "custom", path: ["season"], message: "A tv_season needs a season of 1 or more" });
  }
  if (!event.jellyfin?.seriesId) {
    ctx.addIssue({ code: "custom", path: ["jellyfin", "seriesId"], message: "A tv_season needs jellyfin.seriesId" });
  }
});

/** `PUT /api/watches/progress`: how far through a season (docs/jellyfin.md). Unknown fields are ignored. */
export const watchProgressSchema = z.object({
  jellyfin: z.object({ seriesId: z.string().min(1) }),
  seriesTitle: z.string().trim().min(1).max(300),
  season: z.number().int().min(1),
  watched: z.number().int().min(0),
  total: z.number().int().min(1),
  externalIds: z
    .object({ tmdb: providerIdSchema, imdb: providerIdSchema, tvdb: providerIdSchema })
    .optional(),
  updatedAt: z.string().datetime({ offset: true }),
});

/** `POST /api/watches/ping`: the plugin's outbox, for the health view. */
export const pluginPingSchema = z.object({
  outboxQueued: z.number().int().min(0),
  deadLetters: z.number().int().min(0),
  lastError: z.string().max(2000).nullable(),
});

export const resolveWatchSchema = z.object({
  rating: z.number().int().min(1).max(5).nullable(),
  target: z
    .discriminatedUnion("type", [
      z.object({ type: z.literal("suggested") }),
      z.object({ type: z.literal("entity"), entityId: z.number().int().positive() }),
      z.object({ type: z.literal("new"), title: z.string().trim().min(1).max(300).optional() }),
    ])
    .optional(),
});

export const bulkWatchSchema = z.object({
  action: z.enum(["log", "discard"]),
  ids: z.array(z.number().int().positive()).max(5000).optional(),
});
