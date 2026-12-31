import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, rename, rm, stat, statfs } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { CopyStatus } from "@openbean/shared";
import { type Backend, BackendError, type CopyVariant } from "./backends/backend.ts";
import type { Db } from "./db.ts";
import { extensionFor } from "./media.ts";
import type { MediaType } from "./types.ts";
import { now } from "./util.ts";

/**
 * Keeps a copy on disk of everything in a post, for backends that hold it somewhere else.
 * What to save is worked out from the database each time, so media from before this existed,
 * and versions added to VARIANTS later, are picked up like anything new.
 */

/** The versions kept of each photo and video. */
const VARIANTS: CopyVariant[] = ["original"];

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
/** Between files. Two requests each: 4,320 a day of Google's 10,000, the rest being the app's. */
const PACE = 20 * SECOND;
const IDLE = MINUTE;
const PROCESSING_RETRY = 5 * MINUTE;
/** Never fill the disk: the database is probably on it too. */
const DEFAULT_RESERVE = 2 * 1024 ** 3;
const PARTIAL = ".partial";

const later = (ms: number) => new Date(Date.now() + ms).toISOString();

/** Nothing to do with the file being saved, so every other one would fail too. */
class PausedError extends Error {}

export type Copies = ReturnType<typeof copies>;

export function copies(db: Db, backend: Backend, dir: string, reserve = DEFAULT_RESERVE) {
  const partial = join(dir, PARTIAL);
  let checked = false;
  let failuresInARow = 0;
  let problem: string | null = null;

  /** Brings the rows in line with which media posts use, however that came to change. */
  async function track() {
    const unused = "asset_id NOT IN (SELECT asset_id FROM post_media)";
    await db.run(`DELETE FROM media_copies WHERE path IS NULL AND ${unused}`);
    await db.run(
      `UPDATE media_copies SET trashed_at = ? WHERE trashed_at IS NULL AND ${unused}`,
      now(),
    );
    await db.run(
      `UPDATE media_copies SET trashed_at = NULL
       WHERE trashed_at IS NOT NULL AND asset_id IN (SELECT asset_id FROM post_media)`,
    );
  }

  /** Once per start: files that went missing are saved again. */
  async function check() {
    const saved = await db.all<{ asset_id: string; variant: string; path: string; bytes: number }>(
      "SELECT asset_id, variant, path, bytes FROM media_copies WHERE path IS NOT NULL",
    );
    if (saved.length) {
      // An unmounted disk looks just like an empty one, and must not be filled in again
      // on whatever is underneath.
      await stat(join(dir, VARIANTS[0])).catch(() => {
        throw new PausedError(
          `${dir} has none of the ${saved.length} saved files. Is the disk mounted? To start over there, create an empty "${VARIANTS[0]}" folder in it`,
        );
      });
    }
    await rm(partial, { force: true, recursive: true });
    await mkdir(partial, { recursive: true });
    let missing = 0;
    for (const row of saved) {
      const size = await stat(join(dir, row.path)).then(
        (file) => file.size,
        (err: NodeJS.ErrnoException) => {
          // Only gone means gone; a disk that can't be read is no reason to forget a file.
          if (err.code === "ENOENT") return -1;
          throw err;
        },
      );
      if (size === row.bytes) continue;
      missing++;
      await db.run(
        `UPDATE media_copies SET path = NULL, mime = NULL, bytes = NULL, sha256 = NULL, saved_at = NULL
         WHERE asset_id = ? AND variant = ? AND trashed_at IS NULL`,
        row.asset_id,
        row.variant,
      );
    }
    if (missing) console.warn(`${missing} media copies are missing or damaged on disk`);
    // A restart is often the fix for whatever was failing.
    await db.run("UPDATE media_copies SET next_attempt_at = NULL");
    checked = true;
  }

  /** Newest first, so a backlog doesn't hold up what was just posted. */
  async function next() {
    for (const variant of VARIANTS) {
      const row = await db.first<{ asset_id: string; type: MediaType }>(
        `SELECT m.asset_id, m.type FROM post_media m
         LEFT JOIN media_copies c ON c.asset_id = m.asset_id AND c.variant = ?
         WHERE c.path IS NULL AND (c.next_attempt_at IS NULL OR c.next_attempt_at <= ?)
         ORDER BY m.id DESC LIMIT 1`,
        variant,
        now(),
      );
      if (row) return { ...row, variant };
    }
    return null;
  }

  type Job = NonNullable<Awaited<ReturnType<typeof next>>>;

  async function ensureRoom(bytes: number) {
    const { bavail, bsize } = await statfs(dir);
    if (bavail * bsize - bytes < reserve) throw new PausedError(`The disk with ${dir} is full`);
  }

  /** False while the backend is still processing the file. */
  async function save({ asset_id, type, variant }: Job) {
    await ensureRoom(0);
    const found = await backend.download?.(asset_id, variant);
    if (!found) return false;
    const { response, takenAt } = found;
    try {
      if (!response.ok) throw new BackendError(response.status, `Responded ${response.status}`);
      const mime = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase() ?? "";
      // An error page with a 200 must not pass for a photo.
      if (!mime.startsWith(`${type}/`)) throw new Error(`Expected ${type}, got "${mime}"`);
      if (!response.body) throw new Error("Empty response");
      const length = Number(response.headers.get("content-length")) || undefined;
      await ensureRoom(length ?? 0);

      // Named after the asset, not the contents, so that no two rows share a file.
      const name = createHash("sha256").update(asset_id).digest("hex").slice(0, 16);
      const day = /^\d{4}-\d{2}-\d{2}/.exec(takenAt ?? "")?.[0];
      const path = join(
        variant,
        day?.slice(0, 4) ?? "undated",
        `${day ?? "undated"}_${name}${extensionFor(mime)}`,
      );
      const hash = createHash("sha256");
      let bytes = 0;
      const temporary = join(partial, name);
      await pipeline(
        Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]),
        new Transform({
          transform(chunk: Buffer, _, done) {
            hash.update(chunk);
            bytes += chunk.length;
            done(null, chunk);
          },
        }),
        createWriteStream(temporary, { flush: true }),
      );
      if (!bytes || (length && bytes !== length)) {
        throw new Error(`Got ${bytes} of ${length ?? "unknown"} bytes`);
      }
      await mkdir(dirname(join(dir, path)), { recursive: true });
      await rename(temporary, join(dir, path));
      await db.run(
        `INSERT OR REPLACE INTO media_copies
           (asset_id, variant, type, path, mime, bytes, sha256, saved_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        asset_id,
        variant,
        type,
        path,
        mime,
        bytes,
        hash.digest("hex"),
        now(),
      );
      return true;
    } finally {
      if (!response.bodyUsed) await response.body?.cancel().catch(() => {});
    }
  }

  async function postpone(job: Job, ms: number, error?: string) {
    await db.run(
      `INSERT INTO media_copies (asset_id, variant, type, attempts, next_attempt_at, last_error)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6)
       ON CONFLICT DO UPDATE SET attempts = attempts + ?4, next_attempt_at = ?5, last_error = ?6`,
      job.asset_id,
      job.variant,
      job.type,
      error ? 1 : 0,
      later(ms),
      error,
    );
  }

  /** Saves at most one file, and says how long to wait before the next. */
  async function step(): Promise<number> {
    try {
      await track();
      if (!checked) await check();
      if (backend.library && !(await backend.library.account())) return IDLE;
      const job = await next();
      if (!job) {
        problem = null;
        return IDLE;
      }
      try {
        if (!(await save(job))) await postpone(job, PROCESSING_RETRY);
        failuresInARow = 0;
        problem = null;
        return PACE;
      } catch (err) {
        if (err instanceof PausedError) throw err;
        const message = (err as Error).message;
        if (err instanceof BackendError && err.status === 429) {
          throw new PausedError("The daily request limit is used up");
        }
        const row = await db.first<{ attempts: number }>(
          "SELECT attempts FROM media_copies WHERE asset_id = ? AND variant = ?",
          job.asset_id,
          job.variant,
        );
        // 1 minute, 4, 16, … up to a day.
        await postpone(job, Math.min(MINUTE * 4 ** (row?.attempts ?? 0), 24 * HOUR), message);
        console.warn(`Could not save a copy of ${job.asset_id}:`, message);
        // Several different files failing is about the backend or the disk, not the files.
        if (++failuresInARow < 3) return PACE;
        problem = message;
        return 15 * MINUTE;
      }
    } catch (err) {
      const message = (err as Error).message;
      if (message !== problem) console.warn("Saving media copies is paused:", message);
      problem = message;
      return HOUR;
    }
  }

  return {
    /** Runs until the process ends. */
    start() {
      const run = async () => {
        const wait = await step();
        setTimeout(run, wait).unref();
      };
      void run();
    },

    async status(): Promise<CopyStatus> {
      const total = await db.first<{ n: number }>(
        "SELECT COUNT(DISTINCT asset_id) AS n FROM post_media",
      );
      const row = await db.first<Omit<CopyStatus, "problem" | "total">>(
        `SELECT COUNT(CASE WHEN path IS NOT NULL AND used THEN 1 END) AS saved,
                COUNT(CASE WHEN path IS NULL AND attempts > 0 AND used THEN 1 END) AS failing,
                COUNT(CASE WHEN path IS NOT NULL AND NOT used THEN 1 END) AS trashed,
                COALESCE(SUM(bytes), 0) AS bytes
         FROM (SELECT *, asset_id IN (SELECT asset_id FROM post_media) AS used
               FROM media_copies WHERE variant = ?)`,
        "original" satisfies CopyVariant,
      );
      return {
        bytes: row?.bytes ?? 0,
        failing: row?.failing ?? 0,
        problem,
        saved: row?.saved ?? 0,
        total: total?.n ?? 0,
        trashed: row?.trashed ?? 0,
      };
    },

    step,
  };
}
