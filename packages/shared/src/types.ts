/**
 * Row shapes shared between the server (DB results) and the client (API responses).
 * No build step — both sides consume this .ts file directly (Node's native TS support
 * and Vite's esbuild both strip types from source on the fly).
 */

export type Role = "admin" | "member" | "disabled";

export type User = {
  id: number;
  external_id: string;
  name: string;
  email: string;
  avatar_url: string | null;
  role: Role;
  has_private_feed_access: number;
  created_at: string;
};

export type Post = {
  id: number;
  author_id: number;
  body: string | null;
  post_date: string;
  is_private: number;
  published_at: string | null;
  like_count: number;
  comment_count: number;
  created_at: string;
  updated_at: string | null;
};

export type MediaType = "image" | "video";

export type Media = {
  id: number;
  post_id: number;
  asset_id: string;
  type: MediaType;
  sort_order: number;
  ready: number;
  width: number | null;
  height: number | null;
  duration_ms: number | null;
  checksum: string | null;
  created_at: string;
};

export type Comment = {
  id: number;
  post_id: number;
  author_id: number;
  body: string;
  like_count: number;
  created_at: string;
  updated_at: string | null;
};

export type Invite = {
  id: number;
  code: string;
  email: string;
  name: string;
  created_by: number;
  redeemed_by: number | null;
  redeemed_at: string | null;
  expires_at: string;
  created_at: string;
};

/** Someone a post can be tagged with. Not a User — most of them are too young for one. */
export type Person = { id: number; name: string; sort_order: number };

/** The `author` shape every API response attaches in place of a bare author_id. */
export type Author = { id: number; name: string; avatar_url: string | null };

/** A photo or video as returned to clients. Every URL is same-origin and permanent. */
export type PhotoView = {
  id: number;
  type: MediaType;
  sort_order: number;
  /** False while Immich is still making thumbnails; the image URLs are null until then. */
  ready: boolean;
  /** ~360px, for placeholders and the calendar. */
  thumb_url: string | null;
  /** ~1440px — what the app renders, and a video's poster frame. */
  display_url: string | null;
  /** Set for videos only. */
  video_url: string | null;
  width: number | null;
  height: number | null;
  duration_ms: number | null;
};

export type PostView = Post & {
  author: Author;
  liked_by_me: boolean;
  people: Pick<Person, "id" | "name">[];
  photos: PhotoView[];
};
/** Copies of posts' media on openbean's own disk. */
export type CopyStatus = {
  /** Photos and videos in posts, and how many of them have a copy. */
  total: number;
  saved: number;
  /** Tried and not saved yet; these are retried. */
  failing: number;
  /** Copies kept of what has since been deleted. */
  trashed: number;
  /** On disk, `trashed` included. */
  bytes: number;
  /** Why nothing is being saved right now. */
  problem: string | null;
};
/** Where media is stored. `copies` is null when none are made. */
export type LibraryView = { account: string | null; backend: string; copies: CopyStatus | null };

/** An unpublished post of one's own. `uploading` while some device is still sending its media. */
export type DraftView = PostView & { uploading: boolean };
export type CommentView = Comment & { author: Author; liked_by_me: boolean };
/** `prev_id`/`next_id` walk the feed order: prev is older, next is newer. */
export type PostDetail = PostView & {
  comments: CommentView[];
  next_id: number | null;
  prev_id: number | null;
};

export type ActivityKind = "post" | "comment" | "post_like" | "comment_like";
/** `kind` and `id` together are unique; `id` is the post's or the comment's. */
export type ActivityItem = {
  kind: ActivityKind;
  id: number;
  post_id: number;
  /** When it happened; for likes, the latest of them. */
  at: string;
  /** Who did it. Everyone who liked it, latest first, or else the one author. */
  actors: Author[];
  /** The comment that was written or liked. */
  comment: { author: Author; body: string } | null;
};
/** `posts` holds each post the items are about, once. */
export type ActivityPage = { cursor: string | null; items: ActivityItem[]; posts: PostView[] };
