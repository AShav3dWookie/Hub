import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import type { WatchEventRequest } from "@logger/shared";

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
