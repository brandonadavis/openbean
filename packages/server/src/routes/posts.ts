import type { Hono } from "hono";
import type { Backend } from "../backends/backend.ts";
import { deletePost } from "../content.ts";
import type { Db } from "../db.ts";
import { settle } from "../media.ts";
import { canSee, editablePost, feedWhere } from "../perms.ts";
import type { AppEnv, Comment, Media, Post, User } from "../types.ts";
import { isDate, marks, now, text } from "../util.ts";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
const BODY_MAX = 10_000;

/** Longer than a phone's timers get delayed, short enough not to wait on one that's gone. */
const UPLOADING_FOR = 60_000;

type PostRow = Post & { author_name: string; author_avatar: string | null };

const today = () => new Date().toISOString().slice(0, 10);
const cursorOf = (p: Post) => `${p.post_date}|${p.id}`;

const author = (row: { author_id: number; author_name: string; author_avatar: string | null }) => ({
  avatar_url: row.author_avatar,
  id: row.author_id,
  name: row.author_name,
});

const AUTHOR_COLS = "u.name AS author_name, u.avatar_url AS author_avatar";

/**
 * Media URLs never change, so browsers keep the images for good. `v` is there for the day
 * the database is recreated and hands the same ids to different photos.
 */
function mediaView(m: Media) {
  const url = (kind: string) => `/api/media/${m.id}/${kind}?v=${m.asset_id.slice(-12)}`;
  return {
    display_url: m.ready ? url("preview") : null,
    duration_ms: m.duration_ms,
    height: m.height,
    id: m.id,
    ready: !!m.ready,
    sort_order: m.sort_order,
    thumb_url: m.ready ? url("thumb") : null,
    type: m.type,
    video_url: m.type === "video" ? url("video") : null,
    width: m.width,
  };
}

/** Attach author, media, tagged people and liked-by-me to a page of post rows. */
async function hydrate(db: Db, backend: Backend, rows: PostRow[], user: User) {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const [media, people, likes] = await Promise.all([
    db.all<Media>(
      `SELECT * FROM post_media WHERE post_id IN (${marks(ids)}) ORDER BY sort_order, id`,
      ...ids,
    ),
    db.all<{ post_id: number; id: number; name: string }>(
      `SELECT pp.post_id, pe.id, pe.name FROM post_people pp JOIN people pe ON pe.id = pp.person_id
       WHERE pp.post_id IN (${marks(ids)}) ORDER BY pe.sort_order, pe.id`,
      ...ids,
    ),
    db.all<{ likeable_id: number }>(
      `SELECT likeable_id FROM likes
       WHERE user_id = ? AND likeable_type = 'post' AND likeable_id IN (${marks(ids)})`,
      user.id,
      ...ids,
    ),
  ]);
  await settle(db, backend, media);
  const liked = new Set(likes.map((l) => l.likeable_id));

  return rows.map(({ author_name, author_avatar, ...post }) => ({
    ...post,
    author: author({ author_avatar, author_id: post.author_id, author_name }),
    liked_by_me: liked.has(post.id),
    people: people.filter((p) => p.post_id === post.id).map(({ id, name }) => ({ id, name })),
    photos: media.filter((m) => m.post_id === post.id).map(mediaView),
  }));
}

/** Replaces a post's tags. Ids that name nobody are dropped by the SELECT. */
async function setPeople(db: Db, postId: number, ids: number[]) {
  await db.run("DELETE FROM post_people WHERE post_id = ?", postId);
  if (ids.length === 0) return;
  await db.run(
    `INSERT INTO post_people (post_id, person_id)
     SELECT ?, id FROM people WHERE id IN (${marks(ids)})`,
    postId,
    ...ids,
  );
}

const isIds = (v: unknown): v is number[] =>
  Array.isArray(v) && v.length <= 200 && v.every((id) => Number.isSafeInteger(id));

type PostBody = {
  body?: string;
  post_date?: string;
  is_private?: boolean;
  person_ids?: number[];
};

/** The `?person=` filter as a WHERE fragment on alias `p`; no filter matches everything. */
const personWhere = (person: string | undefined): [sql: string, params: unknown[]] =>
  person
    ? ["p.id IN (SELECT post_id FROM post_people WHERE person_id = ?)", [Number(person) || 0]]
    : ["1 = 1", []];

export function postRoutes(app: Hono<AppEnv>) {
  /**
   * Post id → when a device last said it was uploading to it. Only in memory: after a
   * restart, a draft still being uploaded is listed until its device next says so.
   */
  const uploading = new Map<number, number>();

  /** One's own unpublished posts. */
  app.get("/api/drafts", async (c) => {
    const user = c.get("user");
    const rows = await c.env.db.all<PostRow>(
      `SELECT p.*, ${AUTHOR_COLS} FROM posts p JOIN users u ON u.id = p.author_id
       WHERE p.published_at IS NULL AND p.author_id = ? ORDER BY p.id DESC`,
      user.id,
    );
    const since = Date.now() - UPLOADING_FOR;
    for (const [id, at] of uploading) if (at < since) uploading.delete(id);
    const posts = await hydrate(c.env.db, c.env.backend, rows, user);
    return c.json(posts.map((post) => ({ ...post, uploading: uploading.has(post.id) })));
  });

  /** Sent every so often by a device while it uploads, and once when it stops. */
  app.put("/api/posts/:id/uploading", async (c) => {
    const post = await editablePost(c);
    if (!post) return c.json({ error: "Not found" }, 404);
    const { active } = await c.req.json<{ active?: boolean }>();
    if (active) uploading.set(post.id, Date.now());
    else uploading.delete(post.id);
    return c.json({ ok: true });
  });

  // Feed (cursor) and calendar (from/to) share one query — same filters, different window.
  app.get("/api/posts", async (c) => {
    const user = c.get("user");
    const [visible, params] = feedWhere(user);
    const [tagged, personParams] = personWhere(c.req.query("person"));
    const where = ["p.published_at IS NOT NULL", visible, tagged];
    const visibleParams = [...params];
    params.push(...personParams);
    const from = c.req.query("from");
    const to = c.req.query("to");
    const cursor = c.req.query("cursor");

    if (from || to) {
      if (!isDate(from) || !isDate(to)) return c.json({ error: "Invalid date range" }, 400);
      where.push("p.post_date >= ?", "p.post_date <= ?");
      params.push(from, to);
    } else if (cursor) {
      const [date, id] = cursor.split("|");
      if (!isDate(date) || !Number.isInteger(Number(id))) {
        return c.json({ error: "Invalid cursor" }, 400);
      }
      where.push("(p.post_date < ? OR (p.post_date = ? AND p.id < ?))");
      params.push(date, date, Number(id));
    }

    // Clamp: a negative LIMIT means "no limit" to SQLite.
    const limit = Math.min(
      Math.max(Math.floor(Number(c.req.query("limit"))) || DEFAULT_LIMIT, 1),
      MAX_LIMIT,
    );
    const rows = await c.env.db.all<PostRow>(
      `SELECT p.*, ${AUTHOR_COLS} FROM posts p JOIN users u ON u.id = p.author_id
       WHERE ${where.join(" AND ")} ORDER BY p.post_date DESC, p.id DESC LIMIT ?`,
      ...params,
      limit,
    );
    const last = rows.at(-1);
    // The calendar pages backwards a month at a time and has no cursor to run out of, so
    // it gets the floor instead: the oldest date it could ever reach. It's a scan of every
    // post, and only the calendar (which always asks by date range) reads it — the feed's
    // cursor pages have no business paying for it.
    const oldest =
      from || to
        ? ((
            await c.env.db.first<{ d: string | null }>(
              `SELECT MIN(p.post_date) AS d FROM posts p WHERE ${["p.published_at IS NOT NULL", visible].join(" AND ")}`,
              ...visibleParams,
            )
          )?.d ?? null)
        : null;
    return c.json({
      cursor: last && rows.length === limit ? cursorOf(last) : null,
      oldest,
      posts: await hydrate(c.env.db, c.env.backend, rows, user),
    });
  });

  // Always creates a draft. Media is added afterwards, so composing and editing
  // a post run through exactly the same endpoints.
  app.post("/api/posts", async (c) => {
    const body = await c.req.json<PostBody>();
    const post_date = body.post_date ?? today();
    if (!isDate(post_date)) return c.json({ error: "Invalid post_date" }, 400);
    if (body.person_ids !== undefined && !isIds(body.person_ids)) {
      return c.json({ error: "Invalid person_ids" }, 400);
    }
    const { id } = await c.env.db.run(
      "INSERT INTO posts (author_id, body, post_date, is_private, created_at) VALUES (?, ?, ?, ?, ?)",
      c.get("user").id,
      text(body.body, BODY_MAX),
      post_date,
      !!body.is_private,
      now(),
    );
    if (body.person_ids) await setPeople(c.env.db, id, body.person_ids);
    return c.json(await c.env.db.first<Post>("SELECT * FROM posts WHERE id = ?", id), 201);
  });

  app.get("/api/posts/:id", async (c) => {
    const user = c.get("user");
    const row = await c.env.db.first<PostRow>(
      `SELECT p.*, ${AUTHOR_COLS} FROM posts p JOIN users u ON u.id = p.author_id WHERE p.id = ?`,
      c.req.param("id"),
    );
    if (!row || !canSee(row, user)) return c.json({ error: "Not found" }, 404);
    const [post] = await hydrate(c.env.db, c.env.backend, [row], user);
    const [comments, prev, next] = await Promise.all([
      listComments(c.env.db, row.id, user),
      sibling(c.env.db, row, user, "older", c.req.query("person")),
      sibling(c.env.db, row, user, "newer", c.req.query("person")),
    ]);
    return c.json({ ...post, comments, next_id: next, prev_id: prev });
  });

  app.patch("/api/posts/:id", async (c) => {
    const post = await editablePost(c);
    if (!post) return c.json({ error: "Not found" }, 404);
    const body = await c.req.json<PostBody>();
    if (body.post_date !== undefined && !isDate(body.post_date)) {
      return c.json({ error: "Invalid post_date" }, 400);
    }
    if (body.person_ids !== undefined && !isIds(body.person_ids)) {
      return c.json({ error: "Invalid person_ids" }, 400);
    }
    await c.env.db.run(
      "UPDATE posts SET body = ?, post_date = ?, is_private = ?, updated_at = ? WHERE id = ?",
      body.body === undefined ? post.body : text(body.body, BODY_MAX),
      body.post_date ?? post.post_date,
      body.is_private === undefined ? post.is_private : !!body.is_private,
      now(),
      post.id,
    );
    if (body.person_ids) await setPeople(c.env.db, post.id, body.person_ids);
    return c.json(await c.env.db.first<Post>("SELECT * FROM posts WHERE id = ?", post.id));
  });

  app.delete("/api/posts/:id", async (c) => {
    const post = await editablePost(c);
    if (!post) return c.json({ error: "Not found" }, 404);
    await deletePost(c.env.db, c.env.backend, post.id);
    return c.json({ ok: true });
  });

  app.post("/api/posts/:id/publish", async (c) => {
    const post = await editablePost(c);
    if (!post) return c.json({ error: "Not found" }, 404);
    if (!post.published_at) {
      await c.env.db.run("UPDATE posts SET published_at = ? WHERE id = ?", now(), post.id);
    }
    uploading.delete(post.id);
    return c.json(await c.env.db.first<Post>("SELECT * FROM posts WHERE id = ?", post.id));
  });
}

/**
 * The published post one step older or newer than `post`, in the same order the feed
 * uses — so paging through the modal walks the feed without holes.
 */
async function sibling(
  db: Db,
  post: Post,
  user: User,
  dir: "older" | "newer",
  person: string | undefined,
) {
  const [cmp, order] = dir === "older" ? ["<", "DESC"] : [">", "ASC"];
  const [visible, params] = feedWhere(user);
  const [tagged, personParams] = personWhere(person);
  const row = await db.first<{ id: number }>(
    `SELECT p.id FROM posts p
     WHERE p.published_at IS NOT NULL AND ${visible} AND ${tagged}
       AND (p.post_date ${cmp} ? OR (p.post_date = ? AND p.id ${cmp} ?))
     ORDER BY p.post_date ${order}, p.id ${order} LIMIT 1`,
    ...params,
    ...personParams,
    post.post_date,
    post.post_date,
    post.id,
  );
  return row?.id ?? null;
}

async function listComments(db: Db, postId: number, user: User) {
  const rows = await db.all<Comment & { author_name: string; author_avatar: string | null }>(
    `SELECT c.*, ${AUTHOR_COLS} FROM comments c JOIN users u ON u.id = c.author_id
     WHERE c.post_id = ? ORDER BY c.id`,
    postId,
  );
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const likes = await db.all<{ likeable_id: number }>(
    `SELECT likeable_id FROM likes
     WHERE user_id = ? AND likeable_type = 'comment' AND likeable_id IN (${marks(ids)})`,
    user.id,
    ...ids,
  );
  const liked = new Set(likes.map((l) => l.likeable_id));
  return rows.map(({ author_name, author_avatar, ...comment }) => ({
    ...comment,
    author: author({ author_avatar, author_id: comment.author_id, author_name }),
    liked_by_me: liked.has(comment.id),
  }));
}
