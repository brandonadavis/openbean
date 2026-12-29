import type { ActivityKind, ActivityPage } from "@openbean/shared";
import type { Hono } from "hono";
import { feedWhere } from "../perms.ts";
import { AUTHOR_COLS, author, hydrate, type PostRow } from "../post-view.ts";
import type { AppEnv } from "../types.ts";
import { marks } from "../util.ts";

const DEFAULT_LIMIT = 30;
const MAX_LIMIT = 100;

type ActivityRow = { kind: ActivityKind; id: number; post_id: number; at: string };
type AuthorRow = { author_id: number; author_name: string; author_avatar: string | null };
type LikeRow = AuthorRow & { likeable_type: string; likeable_id: number };

const CURSOR = /^(\d{4}-\d\d-\d\dT[\d:.]+Z)\|([a-z_]+)\|(\d+)$/;

/**
 * What everyone has been up to, newest first. Read straight from the posts, comments and
 * likes, so whatever is deleted, unliked or made private is gone from here too.
 */
export function activityRoutes(app: Hono<AppEnv>) {
  app.get("/api/activity", async (c) => {
    const { backend, db } = c.env;
    const user = c.get("user");
    const [visible, params] = feedWhere(user);

    let before = "1 = 1";
    const cursor = c.req.query("cursor");
    if (cursor) {
      const match = CURSOR.exec(cursor);
      if (!match) return c.json({ error: "Invalid cursor" }, 400);
      before = "(at, kind, id) < (?, ?, ?)";
      params.push(match[1], match[2], Number(match[3]));
    }
    // Clamp: a negative LIMIT means "no limit" to SQLite.
    const limit = Math.min(
      Math.max(Math.floor(Number(c.req.query("limit"))) || DEFAULT_LIMIT, 1),
      MAX_LIMIT,
    );

    // Everything is joined to `visible`: nothing about a post may reach someone who can't see it.
    // All the likes on one thing are a single row, which moves up with each new one.
    const rows = await db.all<ActivityRow>(
      `WITH visible AS (
         SELECT p.id, p.published_at FROM posts p WHERE p.published_at IS NOT NULL AND ${visible}
       ), activity AS (
         SELECT 'post' AS kind, id, id AS post_id, published_at AS at FROM visible
         UNION ALL
         SELECT 'comment', c.id, c.post_id, c.created_at
         FROM comments c JOIN visible v ON v.id = c.post_id
         UNION ALL
         SELECT 'post_like', v.id, v.id, MAX(l.created_at)
         FROM likes l JOIN visible v ON v.id = l.likeable_id
         WHERE l.likeable_type = 'post' GROUP BY v.id
         UNION ALL
         SELECT 'comment_like', c.id, c.post_id, MAX(l.created_at)
         FROM likes l JOIN comments c ON c.id = l.likeable_id JOIN visible v ON v.id = c.post_id
         WHERE l.likeable_type = 'comment' GROUP BY c.id
       )
       SELECT * FROM activity WHERE ${before} ORDER BY at DESC, kind DESC, id DESC LIMIT ?`,
      ...params,
      limit,
    );

    const idsOf = (...kinds: ActivityKind[]) =>
      rows.filter((row) => kinds.includes(row.kind)).map((row) => row.id);
    const postIds = [...new Set(rows.map((row) => row.post_id))];
    const commentIds = [...new Set(idsOf("comment", "comment_like"))];
    const likedPosts = idsOf("post_like");
    const likedComments = idsOf("comment_like");

    const [posts, comments, likes] = await Promise.all([
      db.all<PostRow>(
        `SELECT p.*, ${AUTHOR_COLS} FROM posts p JOIN users u ON u.id = p.author_id
         WHERE p.id IN (${marks(postIds)})`,
        ...postIds,
      ),
      db.all<AuthorRow & { id: number; body: string }>(
        `SELECT c.id, c.body, c.author_id, ${AUTHOR_COLS}
         FROM comments c JOIN users u ON u.id = c.author_id WHERE c.id IN (${marks(commentIds)})`,
        ...commentIds,
      ),
      db.all<LikeRow>(
        `SELECT l.likeable_type, l.likeable_id, l.user_id AS author_id, ${AUTHOR_COLS}
         FROM likes l JOIN users u ON u.id = l.user_id
         WHERE (l.likeable_type = 'post' AND l.likeable_id IN (${marks(likedPosts)}))
            OR (l.likeable_type = 'comment' AND l.likeable_id IN (${marks(likedComments)}))
         ORDER BY l.created_at DESC, l.id DESC`,
        ...likedPosts,
        ...likedComments,
      ),
    ]);
    const postById = new Map(posts.map((post) => [post.id, post]));
    const commentById = new Map(comments.map((comment) => [comment.id, comment]));

    const items = rows.flatMap((row) => {
      const onComment = row.kind === "comment" || row.kind === "comment_like";
      const post = postById.get(row.post_id);
      const comment = onComment ? commentById.get(row.id) : undefined;
      // Deleted between the two reads.
      if (!post || (onComment && !comment)) return [];
      const type = onComment ? "comment" : "post";
      const actors =
        row.kind === "post_like" || row.kind === "comment_like"
          ? likes.filter((l) => l.likeable_type === type && l.likeable_id === row.id)
          : [comment ?? post];
      if (actors.length === 0) return [];
      return [
        {
          ...row,
          actors: actors.map(author),
          comment: comment ? { author: author(comment), body: comment.body } : null,
        },
      ];
    });

    const last = rows.at(-1);
    const page: ActivityPage = {
      cursor: last && rows.length === limit ? `${last.at}|${last.kind}|${last.id}` : null,
      items,
      posts: await hydrate(db, backend, posts, user),
    };
    return c.json(page);
  });
}
