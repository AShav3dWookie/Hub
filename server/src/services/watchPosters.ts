import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import sharp from "sharp";

/**
 * A watch's poster on disk: `<photosDir>/watches/watch-<uuid>.webp`. Separate from the log
 * photos' folder and naming so a poster is never mistaken for one of them (their thumbnails end in
 * `_thumb.webp`), and so pruning a watch's poster can't touch a photo.
 */

/** The longest side a stored poster keeps. The plugin sends about 600 px; this is only a ceiling. */
const POSTER_MAX_PX = 800;

const WATCH_POSTERS_DIR = "watches";

export function watchPosterDir(photosDir: string): string {
  return path.join(photosDir, WATCH_POSTERS_DIR);
}

export function watchPosterFile(photosDir: string, filename: string): string {
  return path.join(watchPosterDir(photosDir), filename);
}

/**
 * Decode the plugin's base64 image and store it as webp. Returns the filename, or null when the
 * bytes are not an image the hub can decode (the watch is still kept, without a poster).
 */
export async function storeWatchPoster(photosDir: string, base64: string): Promise<string | null> {
  const bytes = Buffer.from(base64, "base64");
  if (bytes.length === 0) return null;
  const filename = `watch-${randomUUID()}.webp`;
  try {
    fs.mkdirSync(watchPosterDir(photosDir), { recursive: true });
    await sharp(bytes)
      .rotate()
      .resize(POSTER_MAX_PX, POSTER_MAX_PX, { fit: "inside", withoutEnlargement: true })
      .webp({ quality: 80 })
      .toFile(watchPosterFile(photosDir, filename));
    return filename;
  } catch {
    removeWatchPoster(photosDir, filename);
    return null;
  }
}

/** Delete a stored poster; one that is already gone is fine. */
export function removeWatchPoster(photosDir: string, filename: string): void {
  fs.rmSync(watchPosterFile(photosDir, filename), { force: true });
}
