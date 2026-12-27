import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import type { WatchEventRequest, WatchProgressRequest } from "@logger/shared";

/**
 * Test data for Jellyfin watch logging (docs/jellyfin.md). The example body is the contract's own,
 * the one the plugin's golden fixture copies.
 */
export const CONTRACT_EXAMPLE: WatchEventRequest = {
  eventKey: "movie:5b1e9f0c2d3a4b5c6d7e8f9a0b1c2d3e:a91c2b3d4e5f60718293a4b5c6d7e8f9:2026-12-15T22:41:07Z",
  kind: "movie",
  watchedAt: "2026-12-15T22:41:07Z",
  backfill: false,
  title: "Dune: Part Two",
  year: 2024,
  season: null,
  episodeCount: null,
  runtimeMinutes: 166,
  externalIds: { tmdb: "693134", imdb: "tt15239678", tvdb: null },
  jellyfin: { itemId: "a91c2b3d4e5f60718293a4b5c6d7e8f9", seriesId: null, userName: "aaron" },
};

/** Slice 4: the contract's season example (docs/jellyfin.md), copied by the plugin's `watch-event.tv_season.json`. */
export const SEASON_CONTRACT_EXAMPLE: WatchEventRequest = {
  eventKey: "tv_season:5b1e9f0c2d3a4b5c6d7e8f9a0b1c2d3e:c3d4e5f60718293a4b5c6d7e8f9a0b1c:2026-12-15T22:41:07Z",
  kind: "tv_season",
  watchedAt: "2026-12-15T22:41:07Z",
  backfill: false,
  title: "Severance",
  year: 2022,
  season: 2,
  episodeCount: 10,
  runtimeMinutes: null,
  externalIds: { tmdb: "95396", imdb: "tt11280740", tvdb: "371980" },
  jellyfin: {
    itemId: "c3d4e5f60718293a4b5c6d7e8f9a0b1c",
    seriesId: "f0e1d2c3b4a5968778695a4b3c2d1e0f",
    userName: "aaron",
  },
};

/** Slice 4: the contract's progress example (docs/jellyfin.md), copied by the plugin's `watch-progress.json`. */
export const PROGRESS_CONTRACT_EXAMPLE: WatchProgressRequest = {
  jellyfin: { seriesId: "f0e1d2c3b4a5968778695a4b3c2d1e0f" },
  seriesTitle: "Severance",
  season: 2,
  watched: 4,
  total: 10,
  externalIds: { tmdb: "95396", imdb: null, tvdb: "371980" },
  updatedAt: "2026-12-15T22:41:07Z",
};

let seasonCounter = 0;

/**
 * A valid `tv_season` event with a fresh eventKey and season id, for series `seriesId` (a fresh one
 * unless given) and no poster; override any field.
 */
export function seasonEvent(
  overrides: Partial<WatchEventRequest> & { seriesId?: string } = {},
): WatchEventRequest {
  seasonCounter += 1;
  const { seriesId = crypto.randomBytes(16).toString("hex"), ...rest } = overrides;
  const seasonId = crypto.randomBytes(16).toString("hex");
  return {
    ...SEASON_CONTRACT_EXAMPLE,
    eventKey: `tv_season:5b1e9f0c2d3a4b5c6d7e8f9a0b1c2d3e:${seasonId}:2026-12-15T22:${String(seasonCounter % 60).padStart(2, "0")}:00Z`,
    externalIds: {},
    jellyfin: { itemId: seasonId, seriesId, userName: "aaron" },
    ...rest,
  };
}

/** A valid progress report; override any field. */
export function progressReport(overrides: Partial<WatchProgressRequest> = {}): WatchProgressRequest {
  return { ...PROGRESS_CONTRACT_EXAMPLE, ...overrides };
}

let counter = 0;

/** A valid movie event with a fresh eventKey and no poster; override any field. */
export function movieEvent(overrides: Partial<WatchEventRequest> = {}): WatchEventRequest {
  counter += 1;
  const itemId = crypto.randomBytes(16).toString("hex");
  return {
    ...CONTRACT_EXAMPLE,
    eventKey: `movie:5b1e9f0c2d3a4b5c6d7e8f9a0b1c2d3e:${itemId}:2026-12-15T22:41:${String(counter % 60).padStart(2, "0")}Z`,
    jellyfin: { itemId, seriesId: null, userName: "aaron" },
    externalIds: {},
    title: `Test Film ${counter}`,
    year: 2020,
    ...overrides,
  };
}

/** A real JPEG poster, `width`×`height`, as the plugin sends it. */
export async function jpegPoster(width = 400, height = 600): Promise<NonNullable<WatchEventRequest["poster"]>> {
  const buffer = await sharp({
    create: { width, height, channels: 3, background: { r: 200, g: 120, b: 40 } },
  })
    .jpeg()
    .toBuffer();
  return { contentType: "image/jpeg", base64: buffer.toString("base64") };
}

/** A "poster" whose bytes are not an image at all, `bytes` long once decoded. */
export function garbagePoster(bytes = 2048): NonNullable<WatchEventRequest["poster"]> {
  return { contentType: "image/jpeg", base64: crypto.randomBytes(bytes).toString("base64") };
}

/** A fresh temp directory for a test's photos. */
export function tempPhotosDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "logger-watches-"));
}

export const DAY_MS = 24 * 60 * 60 * 1000;
