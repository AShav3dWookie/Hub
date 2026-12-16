/**
 * Seeds a fresh SQLite DB with a realistic set of test data for manual testing.
 *
 * Usage (from repo root):
 *   npm run seed:test-data --workspace server
 *
 * Writes to `test-env/logger.db` at the repo root by default (override with
 * DB_PATH). Deletes any existing DB file at that path first, so it's always a
 * clean slate. Reuses the real service layer (createLog / findOrCreateEntity)
 * so all the normal business rules (person dedup, normalized titles, etc.)
 * apply exactly as they would through the API.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { runMigrations } from "../db/migrate.js";
import { createLog } from "../services/logService.js";
import { findOrCreateEntity } from "../services/entityService.js";
import { createEntityNote } from "../services/entityNotesService.js";
import { createLogPhotos } from "../services/logPhotosService.js";
import { receiveWatch } from "../services/watchService.js";
import { addListItem, createList, listLists, setListLocation } from "../services/listService.js";
import type { AppDb } from "../db/client.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..", "..", "..");

const dbPath = process.env.DB_PATH ?? path.join(repoRoot, "test-env", "logger.db");

for (const suffix of ["", "-wal", "-shm"]) {
  const p = dbPath + suffix;
  if (fs.existsSync(p)) fs.rmSync(p);
}

const db: AppDb = runMigrations(dbPath);

function log(
  category: "movie" | "tv" | "eating_out" | "book" | "game",
  title: string,
  date: string,
  rating: number | null,
  notes: string | null,
  people: string[] = [],
  fields: { releaseYear?: number; author?: string } = {},
) {
  createLog(db, {
    category,
    title,
    date,
    rating,
    notes,
    people: people.map((name) => ({ name })),
    releaseYear: fields.releaseYear ?? null,
    author: fields.author ?? null,
  });
}

// --- Movies (day-precision "Date Watched", entity-level Release Year) ---
log(
  "movie",
  "Interstellar",
  "2026-05-02",
  5,
  "Still holds up. Cried at the docking scene.",
  ["Alice", "Bob"],
  { releaseYear: 2014 },
);
log("movie", "Dune: Part Two", "2026-05-16", 5, "Better than the first one.", ["Alice"], {
  releaseYear: 2024,
});
log("movie", "The Grand Budapest Hotel", "2026-06-01", 4, null, ["Carol"], { releaseYear: 2014 });
log(
  "movie",
  "Everything Everywhere All At Once",
  "2026-06-20",
  5,
  "Rewatch, still incredible.",
  ["Bob", "Carol"],
  { releaseYear: 2022 },
);

// --- TV (year-precision "Year Watched", no People, multiple logs per show) ---
log("tv", "The Bear", "2026-01-01", 4, "Season 1.");
log("tv", "The Bear", "2026-01-01", 5, "Season 2, even better.");
log("tv", "Severance", "2026-01-01", 5, "Season 1 binge.");
log("tv", "Slow Horses", "2026-01-01", 4, null);

// --- Eating Out (day-precision "Date Went") ---
log("eating_out", "Chipotle", "2026-05-05", 3, "Quick lunch.", []);
log("eating_out", "Chipotle", "2026-07-18", 4, "Better than last time.", ["Bob"]);
log("eating_out", "Din Tai Fung", "2026-06-08", 5, "Xiao long bao were perfect.", [
  "Carol",
  "Dave",
]);
log("eating_out", "Joe's Pizza", "2026-08-01", 4, null, ["Alice"]);

// --- Books (year-precision "Year Read", entity-level Author, no People) ---
log("book", "Dune", "2026-01-01", 5, "Reread before the movie.", [], { author: "Frank Herbert" });
log("book", "Project Hail Mary", "2026-01-01", 5, "Couldn't put it down.", [], {
  author: "Andy Weir",
});
log("book", "The Hobbit", "2026-01-01", 4, null, [], { author: "J.R.R. Tolkien" });

// --- Games (year-precision "Year Played", entity-level Release Year, no People) ---
log("game", "Hades", "2026-01-01", 5, "Finally beat it.", [], { releaseYear: 2020 });
log("game", "Baldur's Gate 3", "2026-01-01", 5, "Co-op with the usual crew.", [], {
  releaseYear: 2023,
});
log("game", "Stardew Valley", "2026-01-01", 3, null, [], { releaseYear: 2016 });

// A person with no logged appearances yet, to test the "no logs" empty state
// on a person's profile page.
findOrCreateEntity(db, "person", "Eve");

// --- Important dates (annual recurrence by month/day, tagged on person entities) ---
const alice = findOrCreateEntity(db, "person", "Alice");
createEntityNote(db, alice.id, {
  category: "important_date",
  body: "Don't forget the card!",
  tag: "Birthday",
  eventDate: "1990-05-12",
});
const bob = findOrCreateEntity(db, "person", "Bob");
createEntityNote(db, bob.id, {
  category: "important_date",
  body: "",
  tag: "Birthday",
  eventDate: "1988-09-30",
});
const carol = findOrCreateEntity(db, "person", "Carol");
createEntityNote(db, carol.id, {
  category: "important_date",
  body: "5th anniversary this year.",
  tag: "Anniversary",
  eventDate: "2019-11-03",
});

// --- Hang outs & appointments (day-precision, can be future, feed the home "upcoming" widget) ---
function isoInDays(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

// A past hang-out (history) and two future ones (show up under "upcoming").
createLog(db, {
  category: "hang_out",
  title: "Bowling night",
  date: "2026-07-04",
  rating: null,
  notes: "Bob won by one pin.",
  people: [{ name: "Bob" }, { name: "Carol" }],
});
createLog(db, {
  category: "hang_out",
  title: "Mini golf",
  date: isoInDays(3),
  rating: null,
  notes: null,
  people: [{ name: "Alice" }],
});

// A kept appointment and an auto-delete one that has already expired (swept on next server start).
createLog(db, {
  category: "appointment",
  title: "Dentist checkup",
  date: isoInDays(5),
  time: "15:00",
  rating: null,
  notes: "Ask about the night guard.",
  people: [],
  autoDelete: true,
});
createLog(db, {
  category: "appointment",
  title: "Passport renewal",
  date: isoInDays(20),
  rating: null,
  notes: "Bring old passport + photos.",
  people: [],
  autoDelete: false,
});

// --- Shopping lists (the main "Shopping" list is created by the migration) ---
const mainList = listLists(db).find((l) => l.isDefault)!;
for (const text of ["Washing-up liquid", "Bin bags"]) addListItem(db, mainList.id, { text });
const sainsburys = createList(db, { name: "Sainsbury's – Bangor" });
for (const text of ["Eggs", "Semi-skimmed milk", "Sourdough loaf", "Bananas", "Cheddar"]) {
  addListItem(db, sainsburys.id, { text });
}
// Tagged, as if from the companion app in the shop, so the location controls have something to show.
setListLocation(db, sainsburys.id, { latitude: 53.2161, longitude: -4.1529, radiusM: 75 });
createList(db, { name: "M&S – Bangor" });

// --- The to-do list (also created by a migration), one item of each priority and then some ---
const todoList = listLists(db, "todo")[0];
for (const [text, priority] of [
  ["Book the MOT", "high"],
  ["Fix the bike's back brake", "high"],
  ["Tax return", "medium"],
  ["Clear the gutters", "medium"],
  ["Sort the loft", "low"],
] as const) {
  addListItem(db, todoList.id, { text, priority });
}

// --- Photos (on a movie and an eating_out log — the two hasPeople categories) ---
const photosDir = path.join(path.dirname(dbPath), "photos");

async function solidPng(r: number, g: number, b: number): Promise<Buffer> {
  return sharp({ create: { width: 800, height: 600, channels: 3, background: { r, g, b } } })
    .png()
    .toBuffer();
}

async function attachPhotos(
  category: "movie" | "eating_out",
  title: string,
  colors: Array<[number, number, number]>,
) {
  const log = createLog(db, {
    category,
    title,
    date: category === "movie" ? "2026-07-10" : "2026-07-12",
    rating: 5,
    notes: "Has photos for offline testing.",
    people: [{ name: "Alice" }],
    releaseYear: category === "movie" ? 2024 : null,
    author: null,
  });
  await createLogPhotos(
    db,
    photosDir,
    log.id,
    await Promise.all(
      colors.map(async ([r, g, b], i) => ({
        buffer: await solidPng(r, g, b),
        originalname: `${title.toLowerCase().replace(/\W+/g, "-")}-${i + 1}.png`,
        mimetype: "image/png",
        size: 0,
      })),
    ),
  );
}

await attachPhotos("eating_out", "Tartine Bakery", [
  [220, 120, 80],
  [90, 150, 200],
  [140, 200, 120],
]);
await attachPhotos("movie", "Past Lives", [[60, 60, 90]]);

// --- One Jellyfin watch waiting to be rated (the first and only watch, so id 1: the e2e layout
// net opens /watches/1). Not backfill, so Home shows its "to rate" card. ---
const posterPng = await sharp({ create: { width: 300, height: 450, channels: 3, background: { r: 70, g: 90, b: 140 } } })
  .png()
  .toBuffer();
await receiveWatch(db, photosDir, {
  eventKey: "movie:seed00000000000000000000000000:seed-film:2026-07-14T20:00:00Z",
  kind: "movie",
  watchedAt: "2026-07-14T20:00:00Z",
  backfill: false,
  title: "Challengers",
  year: 2024,
  poster: { contentType: "image/png", base64: posterPng.toString("base64") },
});

// eslint-disable-next-line no-console
console.log(`Seeded test data into ${dbPath}`);

