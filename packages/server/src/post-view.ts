import type { Backend } from "./backends/backend.ts";
import type { Db } from "./db.ts";
import { settle } from "./media.ts";
import type { Media, Post, User } from "./types.ts";
import { marks } from "./util.ts";

/** A post row joined to its author with `AUTHOR_COLS`. */
export type PostRow = Post & { author_name: string; author_avatar: string | null };

export const author = (row: {
  author_id: number;
  author_name: string;
  author_avatar: string | null;
}) => ({
  avatar_url: row.author_avatar,
  id: row.author_id,
  name: row.author_name,
});

export const AUTHOR_COLS = "u.name AS author_name, u.avatar_url AS author_avatar";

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
export async function hydrate(db: Db, backend: Backend, rows: PostRow[], user: User) {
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
