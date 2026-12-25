import type { Db } from "./db.ts";
import type { Immich } from "./immich.ts";
import type { Media, MediaType } from "./types.ts";
import { marks } from "./util.ts";

/**
 * Upload formats and the extension each is sent to Immich under. An allowlist: Immich
 * would also take SVG, RAW and sidecars, none of which belong in a feed.
 */
const EXT: Record<string, string> = {
  "image/avif": ".avif",
  "image/gif": ".gif",
  "image/heic": ".heic",
  "image/heif": ".heif",
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "video/3gpp": ".3gp",
  "video/mp4": ".mp4",
  "video/quicktime": ".mov",
  "video/webm": ".webm",
  "video/x-m4v": ".m4v",
};
const TYPES = Object.fromEntries(Object.entries(EXT).map(([type, ext]) => [ext, type]));
TYPES[".jpeg"] = "image/jpeg";

/**
 * What a picked file is and what to call it, or null if it isn't something we accept.
 * Falls back to the name because desktop browsers report no type at all for .heic.
 */
export function classify(
  contentType: string | undefined,
  name: string,
): { type: MediaType; filename: string } | null {
  // Control characters would let a crafted name forge multipart headers.
  // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping them is the point
  const clean = name.replace(/[\u0000-\u001f\u007f]/g, "").replace(/^.*[\\/]/, "");
  const dot = clean.lastIndexOf(".");
  const stem = (dot > 0 ? clean.slice(0, dot) : clean).slice(0, 150) || "upload";
  const given = contentType?.split(";")[0].trim().toLowerCase() ?? "";
  const mime = EXT[given] ? given : TYPES[dot > 0 ? clean.slice(dot).toLowerCase() : ""];
  if (!mime) return null;
  return { filename: stem + EXT[mime], type: mime.startsWith("video/") ? "video" : "image" };
}

/**
 * Asks Immich about media it was still working on last time, updating the rows in place.
 * Runs on read instead of in a background job: a post nobody looks at needs no thumbnails.
 */
export async function settle(db: Db, immich: Immich, rows: Media[]) {
  await Promise.all(
    rows
      .filter((row) => !row.ready)
      .map(async (row) => {
        try {
          const asset = await immich.asset(row.asset_id);
          // The thumbhash lands with the thumbnails, the size in an update of its own.
          if (!asset.thumbhash || !asset.width || !asset.height) return;
          Object.assign(row, {
            checksum: asset.checksum,
            duration_ms: asset.duration,
            height: asset.height,
            ready: 1,
            width: asset.width,
          });
          await db.run(
            `UPDATE post_media SET ready = 1, width = ?, height = ?, duration_ms = ?, checksum = ?
             WHERE id = ?`,
            row.width,
            row.height,
            row.duration_ms,
            row.checksum,
            row.id,
          );
        } catch {
          // Immich is slow or down: the post still reads, its media just stays pending.
        }
      }),
  );
}

/**
 * Trashes the assets no post uses any more. Call it after the rows are gone: failing here
 * leaves a stray photo in Immich, whereas the other order could leave a post without one.
 */
export async function trashUnused(db: Db, immich: Immich, assetIds: string[]) {
  if (assetIds.length === 0) return;
  const used = new Set(
    (
      await db.all<{ asset_id: string }>(
        `SELECT DISTINCT asset_id FROM post_media WHERE asset_id IN (${marks(assetIds)})`,
        ...assetIds,
      )
    ).map((r) => r.asset_id),
  );
  const unused = [...new Set(assetIds)].filter((id) => !used.has(id));
  if (unused.length === 0) return;
  await immich.trash(unused).catch((err) => console.error("Could not trash", unused, err));
}
