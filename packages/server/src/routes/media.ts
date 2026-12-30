import type { Context, Hono } from "hono";
import { BackendError, type MediaKind, TooLargeError } from "../backends/backend.ts";
import { classify, discardUnused } from "../media.ts";
import { editablePost, visiblePost } from "../perms.ts";
import type { AppEnv, Media, MediaType } from "../types.ts";
import { now } from "../util.ts";

const DEFAULT_MAX_MEDIA = 20;
const DEFAULT_MAX_MB = 2048;

const FORWARD_REQUEST = ["range", "if-range", "if-none-match", "if-modified-since"];
const FORWARD_RESPONSE = [
  "accept-ranges",
  "content-length",
  "content-range",
  "content-type",
  "etag",
  "last-modified",
];

const isKind = (v: string): v is MediaKind => v === "thumb" || v === "preview" || v === "video";

/** The backend's response minus everything about the backend. */
function relay(upstream: Response, cacheControl: string) {
  const headers = new Headers({
    "Cache-Control": cacheControl,
    "X-Content-Type-Options": "nosniff",
  });
  for (const name of FORWARD_RESPONSE) {
    const value = upstream.headers.get(name);
    if (value) headers.set(name, value);
  }
  return new Response(upstream.body, { headers, status: upstream.status });
}

async function unavailable(c: Context, upstream?: Response) {
  await upstream?.body?.cancel();
  // Never cached: the file may only be a minute away from existing.
  c.header("Cache-Control", "no-store");
  // Immich says 400 for "not found or no access", which to a reader is the same as 404.
  return upstream && upstream.status < 500 && upstream.status !== 429
    ? c.json({ error: "Not found" }, 404)
    : c.json({ error: "Media is unavailable right now" }, 502);
}

/** Whether this file may go on this post: the answer if not, else what to do with it. */
async function admit(c: Context<AppEnv>, name: string, type: string | undefined, size?: number) {
  const post = await editablePost(c);
  if (!post) return c.json({ error: "Not found" }, 404);

  const file = classify(type, name);
  if (!file) return c.json({ error: "Unsupported file format" }, 400);

  const maxMb = Number(c.env.MAX_UPLOAD_MB) || DEFAULT_MAX_MB;
  const tooLarge = () => c.json({ error: `Files can be at most ${maxMb} MB` }, 413);
  const maxBytes = maxMb * 1024 * 1024;
  if (size && size > maxBytes) return tooLarge();

  // ponytail: checked before the upload, not at the insert, so uploads in flight together
  // can overshoot by a couple. The limit is there for sanity, not for security.
  const max = Number(c.env.MAX_MEDIA_PER_POST) || DEFAULT_MAX_MEDIA;
  const count = await c.env.db.first<{ n: number }>(
    "SELECT COUNT(*) AS n FROM post_media WHERE post_id = ?",
    post.id,
  );
  if ((count?.n ?? 0) >= max)
    return c.json({ error: `At most ${max} photos and videos per post` }, 400);
  return { file, maxBytes, post, tooLarge };
}

/** Records a stored file on its post. */
async function attach(
  c: Context<AppEnv>,
  postId: number,
  assetId: string,
  type: MediaType,
  order: number,
) {
  // The post can be deleted while a long upload is still running.
  if (!(await c.env.db.first("SELECT id FROM posts WHERE id = ?", postId))) {
    await discardUnused(c.env.db, c.env.backend, [assetId]);
    return c.json({ error: "Not found" }, 404);
  }
  // Same file twice in one post: keep the first.
  await c.env.db.run(
    `INSERT OR IGNORE INTO post_media (post_id, asset_id, type, sort_order, created_at)
     VALUES (?, ?, ?, ?, ?)`,
    postId,
    assetId,
    type,
    order,
    now(),
  );
  const row = await c.env.db.first<Media>(
    "SELECT * FROM post_media WHERE post_id = ? AND asset_id = ?",
    postId,
    assetId,
  );
  void c.env.backend.syncText?.();
  return c.json({ id: row?.id }, 201);
}

function failed(c: Context, err: unknown) {
  console.error("Upload failed", err);
  const reason = err instanceof BackendError && err.status === 400 ? `: ${err.message}` : "";
  return c.json({ error: `Could not store the file${reason}` }, 502);
}

const isOrder = (n: number) => Number.isSafeInteger(n) && n >= 0;

export function mediaRoutes(app: Hono<AppEnv>) {
  /**
   * One file per request, as the raw body, streamed on to the backend. The row is only written
   * once the backend has the file, so an upload that dies leaves nothing behind.
   */
  app.post("/api/posts/:id/media", async (c) => {
    let name = "";
    try {
      name = decodeURIComponent(c.req.header("x-filename") ?? "");
    } catch {
      return c.json({ error: "Invalid file name" }, 400);
    }
    const order = Number(c.req.query("order") ?? 0);
    if (!isOrder(order)) return c.json({ error: "Invalid order" }, 400);
    const size = Number(c.req.header("content-length")) || undefined;
    const ok = await admit(c, name, c.req.header("content-type"), size);
    if (ok instanceof Response) return ok;
    const { file, maxBytes, post, tooLarge } = ok;

    const body = c.req.raw.body;
    if (!body) return c.json({ error: "Empty file" }, 400);
    const modified = new Date(Number(c.req.header("x-modified-at")) || Date.now());

    let assetId: string;
    try {
      const uploaded = await c.env.backend.upload({
        body,
        filename: file.filename,
        maxBytes,
        mime: file.mime,
        modifiedAt: (Number.isNaN(modified.getTime()) ? new Date() : modified).toISOString(),
        size,
      });
      assetId = uploaded.id;
    } catch (err) {
      if (err instanceof TooLargeError) return tooLarge();
      if (c.req.raw.signal.aborted) return c.json({ error: "Upload cancelled" }, 400);
      return failed(c, err);
    }
    return attach(c, post.id, assetId, file.type, order);
  });

  /** Where the browser can send a file itself. A null `url` means send it to openbean. */
  app.post("/api/posts/:id/media/direct", async (c) => {
    const { name, type, size } = await c.req.json();
    const ok = await admit(c, String(name ?? ""), String(type ?? ""), Number(size));
    if (ok instanceof Response) return ok;
    const { direct } = c.env.backend;
    if (!direct || !(Number(size) > 0)) return c.json({ url: null });
    try {
      return c.json({
        url: await direct.start({ mime: ok.file.mime, size: Number(size) }, c.env.APP_ORIGIN),
      });
    } catch (err) {
      return failed(c, err);
    }
  });

  /** The browser has sent the file; `token` is what the storage gave it back. */
  app.post("/api/posts/:id/media/direct/finish", async (c) => {
    const { name, type, token, order } = await c.req.json();
    if (!isOrder(order)) return c.json({ error: "Invalid order" }, 400);
    const ok = await admit(c, String(name ?? ""), String(type ?? ""));
    if (ok instanceof Response) return ok;
    const { direct } = c.env.backend;
    if (!direct || typeof token !== "string" || !token) {
      return c.json({ error: "Not found" }, 404);
    }
    let assetId: string;
    try {
      assetId = (await direct.finish(token, ok.file.filename)).id;
    } catch (err) {
      return failed(c, err);
    }
    console.log(`Stored ${ok.file.filename}, uploaded directly`);
    return attach(c, ok.post.id, assetId, ok.file.type, order);
  });

  app.delete("/api/posts/:id/media/:mediaId", async (c) => {
    const post = await editablePost(c);
    if (!post) return c.json({ error: "Not found" }, 404);
    const media = await c.env.db.first<Media>(
      "DELETE FROM post_media WHERE id = ? AND post_id = ? RETURNING *",
      c.req.param("mediaId"),
      post.id,
    );
    // Already gone counts as done, so an edit that was cut off partway can be retried.
    if (media) await discardUnused(c.env.db, c.env.backend, [media.asset_id]);
    void c.env.backend.syncText?.();
    return c.json({ ok: true });
  });

  /** The only way to a photo: visible to exactly the people its post is visible to. */
  app.get("/api/media/:id/:kind", async (c) => {
    const kind = c.req.param("kind");
    const media = await c.env.db.first<Media>(
      "SELECT * FROM post_media WHERE id = ?",
      c.req.param("id"),
    );
    if (
      !isKind(kind) ||
      !media ||
      (kind === "video" && media.type !== "video") ||
      !(await visiblePost(c.env.db, media.post_id, c.get("user")))
    ) {
      return c.json({ error: "Not found" }, 404);
    }

    const headers: Record<string, string> = {};
    for (const name of FORWARD_REQUEST) {
      const value = c.req.header(name);
      if (value) headers[name] = value;
    }
    const upstream = await c.env.backend
      .fetch(media.asset_id, kind, c.req.method, headers)
      .catch((err) => {
        console.error("Could not fetch media", err.message);
        return undefined;
      });
    // 304 and 416 are answers, not failures.
    if (!upstream || !(upstream.ok || upstream.status === 304 || upstream.status === 416)) {
      return unavailable(c, upstream);
    }
    // A video's URL serves the original until the backend has converted it, so that one is
    // revalidated by ETag. Images never change.
    return relay(
      upstream,
      kind === "video" ? "private, no-cache" : "private, max-age=31536000, immutable",
    );
  });

  app.get("/api/users/:id/avatar", async (c) => {
    const user = await c.env.db.first<{ external_id: string }>(
      "SELECT external_id FROM users WHERE id = ?",
      c.req.param("id"),
    );
    if (!user || !c.env.backend.avatar) return c.json({ error: "Not found" }, 404);
    const upstream = await c.env.backend.avatar(user.external_id).catch(() => undefined);
    return upstream?.ok ? relay(upstream, "private, max-age=86400") : unavailable(c, upstream);
  });
}
