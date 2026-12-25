import type { Db } from "./db.ts";
import type { Immich } from "./immich.ts";
import { trashUnused } from "./media.ts";

/** Delete a post and everything hanging off it. Its media goes to Immich's trash. */
export async function deletePost(db: Db, immich: Immich, postId: number) {
  const media = await db.all<{ asset_id: string }>(
    "SELECT asset_id FROM post_media WHERE post_id = ?",
    postId,
  );
  // Likes point at two tables, so there is no foreign key to cascade them; the rest has one.
  await db.run(
    `DELETE FROM likes WHERE (likeable_type = 'post' AND likeable_id = ?1)
       OR (likeable_type = 'comment' AND likeable_id IN (SELECT id FROM comments WHERE post_id = ?1))`,
    postId,
  );
  await db.run("DELETE FROM posts WHERE id = ?", postId);
  await trashUnused(
    db,
    immich,
    media.map((m) => m.asset_id),
  );
}

/** Delete a comment, its likes, and fix the post's denormalised counter. */
export async function deleteComment(db: Db, comment: { id: number; post_id: number }) {
  await db.run("DELETE FROM likes WHERE likeable_type = 'comment' AND likeable_id = ?", comment.id);
  await db.run("DELETE FROM comments WHERE id = ?", comment.id);
  await db.run(
    "UPDATE posts SET comment_count = MAX(comment_count - 1, 0) WHERE id = ?",
    comment.post_id,
  );
}
