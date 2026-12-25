/**
 * One-time backfill, two passes:
 *
 *  1. gives every pre-existing photo the 1600px display rendition that new uploads now
 *     make in the browser;
 *  2. re-encodes any thumbnail that isn't actually WebP.
 *
 * Pass 2 exists because `canvas.convertToBlob({type:"image/webp"})` silently returns a
 * PNG on a browser that can't encode WebP, and rows uploaded before `encode()` grew a
 * guard for that went to the bucket as PNGs under a `.thumb.webp` key. Measured: 110KB
 * for a 180x240 thumb that should be ~6KB. That is worth fixing twice over — the feed
 * pulls one per photo, and the thumbnail only works as a placeholder while it loads far
 * faster than the photo it stands in for. At 110KB that head start is a quarter of what
 * it should be.
 *
 *   cd packages/server
 *   wrangler d1 migrations apply openbean-db --remote     # 0003 must be applied first
 *   node --env-file=.env scripts/backfill-display.ts            # prod: remote D1 + the real bucket
 *   node --env-file=.env scripts/backfill-display.ts --local    # the local dev D1
 *   node --env-file=.env scripts/backfill-display.ts --dry-run
 *
 * Needs ImageMagick (`brew install imagemagick`) — the encoder the browser has built in
 * and node does not. Everything else is wrangler (already a dependency) and node's own
 * fetch + crypto, reusing the Worker's presigner so there is one signing implementation.
 *
 * Safe to interrupt and re-run: it only ever adds objects, and picks up where it left off
 * — a re-run sees the WebP it just wrote and skips the row. Originals are never touched.
 * A replaced thumbnail's old object is left in the bucket rather than deleted: the delete
 * would have to land after the batched UPDATE flushes or an interrupt between the two
 * leaves the column pointing at nothing, and orphaned placeholders are the cheaper problem.
 */

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { s3 } from "../src/s3.ts";

const DISPLAY_WIDTH = 1600;
/** Matches THUMB_WIDTH in client/src/thumbnail.ts — the placeholder the feed renders. */
const THUMB_WIDTH = 180;
const QUALITY = 80;
/** Rows per wrangler round-trip. Progress is saved after each batch. */
const BATCH = 25;

const local = process.argv.includes("--local");
const dryRun = process.argv.includes("--dry-run");

const env = {
  S3_ACCESS_KEY_ID: process.env.S3_ACCESS_KEY_ID as string,
  S3_BUCKET: process.env.S3_BUCKET as string,
  S3_ENDPOINT: process.env.S3_ENDPOINT as string,
  S3_REGION: process.env.S3_REGION as string,
  S3_SECRET_ACCESS_KEY: process.env.S3_SECRET_ACCESS_KEY as string,
};
for (const [key, value] of Object.entries(env)) {
  if (!value) throw new Error(`Missing ${key} — run with --env-file=.env`);
}
const storage = s3(env);

/** wrangler is the only D1 client that works against both the local and remote copies. */
function d1<T>(sql: string): T[] {
  const out = execFileSync(
    "npx",
    [
      "wrangler",
      "d1",
      "execute",
      "openbean-db",
      local ? "--local" : "--remote",
      "--json",
      "--command",
      sql,
    ],
    { encoding: "utf8", maxBuffer: 64 << 20 },
  );
  // --json still prints wrangler's banner on some versions; take the JSON that follows.
  const parsed = JSON.parse(out.slice(out.indexOf("[")));
  return parsed[0]?.results ?? [];
}

const sqlString = (s: string) => `'${s.replaceAll("'", "''")}'`;
/** `posts/1/<uuid>.jpg` → `posts/1/<uuid>`, the stem every rendition hangs off. */
const stem = (key: string) => key.replace(/\.[^./]+$/, "");

const work = mkdtempSync(join(tmpdir(), "openbean-backfill-"));
const updates: string[] = [];
let done = 0;
let skipped = 0;
let failed = 0;

/** Flush what's converted so an interrupted run doesn't redo it. */
function flush() {
  if (updates.length === 0 || dryRun) return;
  d1(updates.join("; "));
  updates.length = 0;
}

/** Fetch the original, resize it to `width`, PUT it as WebP. Returns the bytes written. */
async function render(sourceKey: string, outKey: string, width: number) {
  const src = join(work, "in");
  const out = join(work, "out.webp");
  const res = await fetch(await storage.readUrl(sourceKey, 600));
  if (!res.ok) throw new Error(`GET ${res.status}`);
  writeFileSync(src, Buffer.from(await res.arrayBuffer()));

  // `>` means shrink-only. -auto-orient bakes in the EXIF rotation, which a stripped
  // derivative would otherwise lose; -strip drops the rest of the metadata (GPS
  // included) from the copy that gets served.
  execFileSync("magick", [
    src,
    "-auto-orient",
    "-resize",
    `${width}x>`,
    "-quality",
    String(QUALITY),
    "-strip",
    out,
  ]);

  const body = readFileSync(out);
  const put = await fetch(await storage.uploadUrl(outKey), {
    body,
    headers: {
      "Cache-Control": "public, max-age=31536000, immutable",
      "Content-Type": "image/webp",
    },
    method: "PUT",
  });
  if (!put.ok) throw new Error(`PUT ${put.status}`);
  return body.length;
}

/** One unreadable object shouldn't stop the run — the row is left for a later retry. */
function fail(key: string, err: unknown) {
  failed++;
  console.error(`FAILED ${key}: ${(err as Error).message}`);
}

try {
  // ---- Pass 1: the 1600px display rendition, for rows that have none ----
  const noDisplay = d1<{ id: number; storage_key: string; width: number | null }>(
    "SELECT id, storage_key, width FROM post_photos WHERE display_key IS NULL ORDER BY id",
  );
  console.log(`${noDisplay.length} photo(s) without a display rendition${dryRun ? " (dry run)" : ""}`);

  for (const row of noDisplay) {
    // A photo already narrower than the target is its own display copy — same rule the
    // browser applies, and the client falls back to the original when the column is NULL.
    if (row.width !== null && row.width <= DISPLAY_WIDTH) {
      skipped++;
      continue;
    }
    const key = `${stem(row.storage_key)}.display.webp`;
    try {
      if (dryRun) {
        console.log(`would write ${key}`);
        done++;
        continue;
      }
      const bytes = await render(row.storage_key, key, DISPLAY_WIDTH);
      updates.push(`UPDATE post_photos SET display_key = ${sqlString(key)} WHERE id = ${row.id}`);
      done++;
      console.log(`display ${key} ${bytes >> 10}KB`);
      if (updates.length >= BATCH) flush();
    } catch (err) {
      fail(row.storage_key, err);
    }
  }

  // ---- Pass 2: thumbnails that went up as PNG under a .webp key ----
  const thumbs = d1<{ id: number; storage_key: string; thumb_key: string }>(
    "SELECT id, storage_key, thumb_key FROM post_photos WHERE thumb_key IS NOT NULL ORDER BY id",
  );
  console.log(`${thumbs.length} thumbnail(s) to check`);

  for (const row of thumbs) {
    try {
      // A ranged GET, not a HEAD: the method is part of the SigV4 signature and readUrl
      // signs for GET, so a HEAD against that URL is a 403. One byte is enough — the
      // Content-Type comes back on the 206 and the bytes are thrown away either way,
      // since a mislabelled thumb is re-rendered from the original, not transcoded.
      const probe = await fetch(await storage.readUrl(row.thumb_key, 600), {
        headers: { Range: "bytes=0-0" },
      });
      if (!probe.ok) throw new Error(`GET ${probe.status}`);
      const type = probe.headers.get("content-type");
      if (type === "image/webp") {
        skipped++;
        continue;
      }
      // A new key rather than an overwrite: the old object is served `immutable` with a
      // year's max-age, so a browser that already has it would never see a replacement.
      const key = `${stem(row.storage_key)}.thumb.v2.webp`;
      if (dryRun) {
        console.log(`would rewrite ${row.thumb_key} (${type}) as ${key}`);
        done++;
        continue;
      }
      const bytes = await render(row.storage_key, key, THUMB_WIDTH);
      updates.push(`UPDATE post_photos SET thumb_key = ${sqlString(key)} WHERE id = ${row.id}`);
      done++;
      console.log(`thumb ${key} ${bytes}B (was ${type})`);
      if (updates.length >= BATCH) flush();
    } catch (err) {
      fail(row.thumb_key, err);
    }
  }
} finally {
  flush();
  rmSync(work, { force: true, recursive: true });
}

console.log(`done: ${done} written, ${skipped} skipped, ${failed} failed`);
