import type { Comment, CommentView, Post, PostDetail, PostView } from "@openbean/shared";
import { reactive } from "vue";
import { api, uploadToBucket } from "../api.ts";
import type { Prepared } from "../thumbnail.ts";
import { currentUser } from "./session.ts";

/** A feed row upgraded in place by the detail fetch, so the extras are optional. */
export type CachedPost = PostView & Partial<PostDetail>;

/**
 * One reactive object per post id. The feed and the detail modal both render the
 * same instance, so a like or a comment in one is immediately visible in the other.
 */
const cache = reactive(new Map<number, CachedPost>());

function cachePost(post: PostView | PostDetail): CachedPost {
  const existing = cache.get(post.id);
  if (!existing) {
    cache.set(post.id, post as CachedPost);
    return post as CachedPost;
  }
  Object.assign(existing, post);
  return existing;
}

export const getPost = (id: number) => cache.get(id);

export const feed = reactive({
  cursor: null as string | null,
  done: false,
  error: "",
  ids: [] as number[],
  loading: false,
});

/**
 * Both feed loads share one slot, but only the one the reader is waiting on says so:
 * `loading` drives the on-screen indicator, so a background refresh leaves it alone.
 */
let feedBusy = false;

export async function loadMore() {
  if (feedBusy || feed.done) return;
  feedBusy = true;
  feed.loading = true;
  feed.error = "";
  try {
    const query = feed.cursor ? `?cursor=${encodeURIComponent(feed.cursor)}` : "";
    const page = await api.get<{ cursor: string | null; posts: PostView[] }>(`/posts${query}`);
    for (const post of page.posts) {
      cachePost(post);
      if (!feed.ids.includes(post.id)) feed.ids.push(post.id);
    }
    feed.cursor = page.cursor;
    feed.done = page.cursor === null;
  } catch (err) {
    feed.error = (err as Error).message;
  } finally {
    feed.loading = false;
    feedBusy = false;
  }
}

/**
 * Refetches page one and replaces the feed with it. Nothing is cleared until the
 * response lands, so a revisit re-reads the feed without blanking what's on screen —
 * and with rows already up there's nothing to wait for, so no indicator either.
 */
export async function refreshFeed() {
  if (feedBusy) return;
  feedBusy = true;
  feed.loading = feed.ids.length === 0;
  try {
    const page = await api.get<{ cursor: string | null; posts: PostView[] }>("/posts");
    feed.ids = page.posts.map((post) => cachePost(post).id);
    feed.cursor = page.cursor;
    feed.done = page.cursor === null;
    feed.error = "";
  } catch (err) {
    feed.error = (err as Error).message;
  } finally {
    feed.loading = false;
    feedBusy = false;
  }
}

/** Next visit to the feed refetches from the top — used after publishing. */
export function invalidateFeed() {
  feed.ids = [];
  feed.cursor = null;
  feed.done = false;
  feed.error = "";
  calendar.months = [];
  calendar.byDate.clear();
  calendar.error = "";
  calendar.done = false;
}

/** The API's per-request ceiling; a response this long may have been cut off. */
const MAX_ROWS = 100;

export const calendar = reactive({
  /** "YYYY-MM-DD" → the post shown on that square. */
  byDate: new Map<string, number>(),
  /** Reached the month of the oldest post there is — nothing older to load. */
  done: false,
  error: "",
  loading: false,
  /** Newest first, the order the calendar renders them in. */
  months: [] as string[],
});

/** Same slot-vs-indicator split as the feed: a refresh never sets `loading`. */
let calendarBusy = false;

/**
 * Re-reads every month already on screen in one request, swapping the squares only when
 * it lands. The loaded months are left in place, so nothing re-pages and the "Loading…"
 * sentinel stays where it was — below the fold.
 */
export async function refreshCalendar() {
  const newest = calendar.months[0];
  const oldest = calendar.months.at(-1);
  if (!newest || !oldest || calendarBusy) return;
  calendarBusy = true;
  try {
    const end = new Date(Number(newest.slice(0, 4)), Number(newest.slice(5)), 0).getDate();
    const { posts } = await api.get<{ posts: PostView[] }>(
      `/posts?from=${oldest}-01&to=${newest}-${end}&limit=${MAX_ROWS}`,
    );
    // Rows come back newest-first, so a range dense enough to hit the cap is cut off at
    // the bottom. Everything from the last row up is authoritative and gets replaced;
    // older squares keep what they already had rather than being wrongly cleared.
    const covered =
      posts.length < MAX_ROWS ? `${oldest}-01` : (posts.at(-1)?.post_date ?? `${oldest}-01`);
    for (const date of calendar.byDate.keys()) {
      if (date >= covered) calendar.byDate.delete(date);
    }
    for (const post of posts) {
      cachePost(post);
      if (!calendar.byDate.has(post.post_date)) calendar.byDate.set(post.post_date, post.id);
    }
    calendar.error = "";
  } catch (err) {
    calendar.error = (err as Error).message;
  } finally {
    calendarBusy = false;
  }
}

/** Appends the month before the oldest one loaded — or the current month, first time. */
export async function loadMonth() {
  if (calendarBusy || calendar.done) return;
  const oldest = calendar.months.at(-1);
  const start = oldest
    ? new Date(Number(oldest.slice(0, 4)), Number(oldest.slice(5)) - 2, 1)
    : new Date();
  const month = `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, "0")}`;
  const last = new Date(start.getFullYear(), start.getMonth() + 1, 0).getDate();
  calendarBusy = true;
  calendar.loading = true;
  calendar.error = "";
  try {
    // ponytail: one request per month, capped at MAX_ROWS — a month with more posts
    // than that loses the overflow. Paginate if that ever happens.
    const { oldest, posts } = await api.get<{ oldest: string | null; posts: PostView[] }>(
      `/posts?from=${month}-01&to=${month}-${last}&limit=${MAX_ROWS}`,
    );
    // An empty feed has no floor, so the first month loaded is also the last.
    calendar.done = month <= (oldest?.slice(0, 7) ?? month);
    for (const post of posts) {
      cachePost(post);
      // Rows come back newest-first, so the first one seen for a day is the one shown.
      if (!calendar.byDate.has(post.post_date)) calendar.byDate.set(post.post_date, post.id);
    }
    calendar.months.push(month);
  } catch (err) {
    calendar.error = (err as Error).message;
  } finally {
    calendar.loading = false;
    calendarBusy = false;
  }
}

export async function fetchPost(id: number) {
  return cachePost(await api.get<PostDetail>(`/posts/${id}`));
}

export async function deletePost(id: number) {
  await api.del(`/posts/${id}`);
  cache.delete(id);
  feed.ids = feed.ids.filter((postId) => postId !== id);
  for (const [date, postId] of calendar.byDate) {
    if (postId === id) calendar.byDate.delete(date);
  }
}

export async function toggleLike(post: CachedPost) {
  const liked = !post.liked_by_me;
  post.liked_by_me = liked;
  post.like_count += liked ? 1 : -1;
  try {
    await (liked ? api.post(`/posts/${post.id}/like`) : api.del(`/posts/${post.id}/like`));
  } catch (err) {
    post.liked_by_me = !liked;
    post.like_count += liked ? -1 : 1;
    throw err;
  }
}

export async function addComment(post: CachedPost, body: string) {
  const comment = await api.post<Comment>(`/posts/${post.id}/comments`, { body });
  const user = currentUser.value;
  post.comments ??= [];
  post.comments.push({
    ...comment,
    author: user
      ? { avatar_url: user.avatar_url, id: user.id, name: user.name }
      : { avatar_url: null, id: comment.author_id, name: "You" },
    liked_by_me: false,
  });
  post.comment_count += 1;
}

export async function deleteComment(post: CachedPost, comment: CommentView) {
  await api.del(`/comments/${comment.id}`);
  post.comments = post.comments?.filter((c) => c.id !== comment.id);
  post.comment_count -= 1;
}

export async function toggleCommentLike(comment: CommentView) {
  const liked = !comment.liked_by_me;
  comment.liked_by_me = liked;
  comment.like_count += liked ? 1 : -1;
  try {
    await (liked
      ? api.post(`/comments/${comment.id}/like`)
      : api.del(`/comments/${comment.id}/like`));
  } catch (err) {
    comment.liked_by_me = !liked;
    comment.like_count += liked ? -1 : 1;
    throw err;
  }
}

export type Draft = { body: string; post_date: string; is_private: boolean };

type UploadTarget = {
  id: number;
  uploadUrl: string;
  thumbUploadUrl: string | null;
  displayUploadUrl: string | null;
};

type Progress = (fraction: number) => void;

/**
 * Uploads already-prepared photos onto a post that exists, appended after any it already
 * has. Preparing happens in the editor, at pick time, so what it previews is exactly what
 * gets uploaded. Returns how many were lost: a photo whose direct PUT fails deletes its
 * own row, so the post is still consistent and the caller can say so.
 */
async function uploadPhotos(postId: number, prepared: Prepared[], onProgress?: Progress) {
  if (prepared.length === 0) return 0;
  let failed = 0;

  const { photos } = await api.post<{ photos: UploadTarget[] }>(
    `/posts/${postId}/photos`,
    prepared.map((p) => ({
      contentType: p.file.type,
      // The rendition's own type, so the key gets the right extension even on a browser
      // whose canvas fell back to JPEG.
      display: p.display?.type ?? null,
      height: p.height,
      thumb: p.thumb !== null,
      width: p.width,
    })),
  );

  // Progress is tracked in original bytes only — the renditions are a fraction of the
  // size and best-effort, not worth the extra bookkeeping.
  const totalBytes = prepared.reduce((sum, p) => sum + p.file.size, 0);
  const loaded = new Array(prepared.length).fill(0);
  const report = () =>
    onProgress?.(totalBytes ? loaded.reduce((a, b) => a + b, 0) / totalBytes : 1);

  await Promise.all(
    photos.map(async (photo, i) => {
      const item = prepared[i];
      try {
        await uploadToBucket(photo.uploadUrl, item.file, (n) => {
          loaded[i] = n;
          report();
        });
      } catch {
        failed += 1;
        loaded[i] = item.file.size;
        report();
        await api.del(`/posts/${postId}/photos/${photo.id}`).catch(() => {});
        return;
      }
      // Renditions are derived from an original that is already safely in the bucket —
      // losing one costs a blurry placeholder or a fat feed image, not the photo, so
      // neither ever fails the upload. The backfill script can regenerate them.
      await Promise.all([
        photo.thumbUploadUrl && item.thumb
          ? uploadToBucket(photo.thumbUploadUrl, item.thumb).catch(() => {})
          : null,
        photo.displayUploadUrl && item.display
          ? uploadToBucket(photo.displayUploadUrl, item.display).catch(() => {})
          : null,
      ]);
    }),
  );
  return failed;
}

/** Create → upload photos → publish, the flow the API is built around. */
export async function createPost(draft: Draft, photos: Prepared[], onProgress?: Progress) {
  const post = await api.post<Post>("/posts", draft);
  const failed = await uploadPhotos(post.id, photos, onProgress);
  await api.post<Post>(`/posts/${post.id}/publish`);
  invalidateFeed();
  return { failed, id: post.id };
}

/** Edit: patch the fields, drop the photos the editor removed, upload the new ones. */
export async function savePost(
  post: CachedPost,
  draft: Draft,
  photos: Prepared[],
  removedPhotoIds: number[],
  onProgress?: Progress,
) {
  await api.patch<Post>(`/posts/${post.id}`, draft);
  await Promise.all(removedPhotoIds.map((id) => api.del(`/posts/${post.id}/photos/${id}`)));
  const failed = await uploadPhotos(post.id, photos, onProgress);
  // Feed and calendar are ordered and keyed by post_date; everything else is the same
  // reactive object they already render, so only a moved post needs them refetched.
  const moved = post.post_date !== draft.post_date;
  await fetchPost(post.id);
  if (moved) invalidateFeed();
  return { failed, id: post.id };
}
