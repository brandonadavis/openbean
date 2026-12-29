import type { Comment, CommentView, Post, PostDetail, PostView } from "@openbean/shared";
import { reactive } from "vue";
import { api, uploadMedia } from "../api.ts";
import { currentUser } from "./session.ts";

/** A feed row upgraded in place by the detail fetch, so the extras are optional. */
export type CachedPost = PostView & Partial<PostDetail>;

/**
 * One reactive object per post id. The feed and the detail modal both render the
 * same instance, so a like or a comment in one is immediately visible in the other.
 */
const cache = reactive(new Map<number, CachedPost>());

export function cachePost(post: PostView | PostDetail): CachedPost {
  const existing = cache.get(post.id);
  if (!existing) {
    cache.set(post.id, post as CachedPost);
    return post as CachedPost;
  }
  Object.assign(existing, post);
  return existing;
}

export const getPost = (id: number) => cache.get(id);

/** Half-typed comments by post id. Outlives the modal, so closing it doesn't lose one. */
export const drafts = reactive(new Map<number, string>());

export const feed = reactive({
  cursor: null as string | null,
  done: false,
  error: "",
  ids: [] as number[],
  loading: false,
  /** Only posts tagged with this person; null for everyone. */
  person: null as number | null,
});

/**
 * Both feed loads share one slot, but only the one the reader is waiting on says so:
 * `loading` drives the on-screen indicator, so a background refresh leaves it alone.
 */
let feedBusy = false;
/** Bumped when the filter changes, so a page still in flight for the old one is dropped. */
let feedVersion = 0;

/** `fresh` replaces the feed with page one; otherwise the next page is appended. */
async function loadFeed(fresh: boolean) {
  if (feedBusy) return;
  const version = feedVersion;
  feedBusy = true;
  feed.loading = !fresh || feed.ids.length === 0;
  if (!fresh) feed.error = "";
  try {
    const query = new URLSearchParams();
    if (feed.person) query.set("person", String(feed.person));
    if (!fresh && feed.cursor) query.set("cursor", feed.cursor);
    const page = await api.get<{ cursor: string | null; posts: PostView[] }>(`/posts?${query}`);
    if (version !== feedVersion) return;
    const ids = page.posts.map((post) => cachePost(post).id);
    feed.ids = fresh ? ids : [...new Set([...feed.ids, ...ids])];
    feed.cursor = page.cursor;
    feed.done = page.cursor === null;
    feed.error = "";
  } catch (err) {
    if (version === feedVersion) feed.error = (err as Error).message;
  } finally {
    if (version === feedVersion) {
      feed.loading = false;
      feedBusy = false;
    }
  }
}

export async function loadMore() {
  if (!feed.done) await loadFeed(false);
}

/**
 * Refetches page one and replaces the feed with it. Nothing is cleared until the
 * response lands, so a revisit re-reads the feed without blanking what's on screen —
 * and with rows already up there's nothing to wait for, so no indicator either.
 */
export const refreshFeed = () => loadFeed(true);

/** Shows the feed for one person, or everyone. Unlike a refresh, the old rows go at once. */
export async function showFeed(person: number | null) {
  if (person !== feed.person) {
    feedVersion += 1;
    feedBusy = false;
    feed.person = person;
    feed.ids = [];
    feed.cursor = null;
    feed.done = false;
  }
  await refreshFeed();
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

/**
 * Puts a post on its day. Rows arrive newest first and the newest wins the square, except
 * that one with a picture beats one without: the thumbnails are what the calendar is for.
 */
function placeOnCalendar(row: PostView) {
  const post = cachePost(row);
  const shown = cache.get(calendar.byDate.get(post.post_date) ?? 0);
  if (!shown || (!shown.photos.length && post.photos.length)) {
    calendar.byDate.set(post.post_date, post.id);
  }
}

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
      placeOnCalendar(post);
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
      placeOnCalendar(post);
    }
    calendar.months.push(month);
  } catch (err) {
    calendar.error = (err as Error).message;
  } finally {
    calendar.loading = false;
    calendarBusy = false;
  }
}

/** `person` keeps the detail's prev/next inside the filtered feed it was opened from. */
export async function fetchPost(id: number, person?: number | null) {
  return cachePost(await api.get<PostDetail>(`/posts/${id}${person ? `?person=${person}` : ""}`));
}

/** Re-reads just the media, for a post that was still being processed. */
export async function refreshMedia(post: CachedPost) {
  post.photos = (await api.get<PostDetail>(`/posts/${post.id}`)).photos;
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

export type Draft = {
  body: string;
  post_date: string;
  is_private: boolean;
  person_ids: number[];
};

type Progress = (fraction: number) => void;

/** Enough to fill the connection without twenty requests fighting over it. */
const PARALLEL_UPLOADS = 3;

type Uploadable = {
  file?: File;
  mediaId?: number;
  sort_order?: number;
};

/**
 * Deletes the media taken out of a post, then uploads what it's still missing: the items with a file and no `mediaId`, which each
 * gets as it lands. One that fails doesn't take the rest down; the caller gets the count
 * and the last reason.
 */
export async function syncMedia<T extends Uploadable>(
  postId: number,
  items: T[],
  removed: number[],
  on: { onProgress?: Progress; onStart?: () => void; onUploaded?: (item: T) => void } = {},
) {
  await Promise.all(removed.map((id) => api.del(`/posts/${postId}/media/${id}`)));
  let failed = 0;
  let reason = "";
  let place = Math.max(-1, ...items.map((item) => item.sort_order ?? -1));
  for (const item of items) item.sort_order ??= ++place;
  on.onStart?.();

  const queue = items.flatMap((item) =>
    item.file && !item.mediaId ? [{ file: item.file, item }] : [],
  );
  const total = queue.reduce((sum, { file }) => sum + file.size, 0) || 1;
  const loaded = new Map<T, number>();
  const report = (item: T, bytes: number) => {
    loaded.set(item, bytes);
    on.onProgress?.([...loaded.values()].reduce((a, b) => a + b, 0) / total);
  };

  const work = async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const { file, item } = next;
      try {
        item.mediaId = await uploadMedia(postId, file, item.sort_order ?? 0, (n) =>
          report(item, n),
        );
        on.onUploaded?.(item);
      } catch (err) {
        failed += 1;
        reason = (err as Error).message;
      }
      report(item, file.size);
    }
  };
  await Promise.all(Array.from({ length: PARALLEL_UPLOADS }, work));
  return { failed, reason };
}

/** Edit: patch the fields, drop the media the editor removed, upload the new ones. */
export async function savePost(
  post: CachedPost,
  draft: Draft,
  items: Uploadable[],
  removedIds: number[],
  onProgress?: Progress,
) {
  const moved = post.post_date !== draft.post_date;
  await api.patch<Post>(`/posts/${post.id}`, draft);
  const result = await syncMedia(post.id, items, removedIds, { onProgress });
  await fetchPost(post.id, feed.person);
  // Feed and calendar are ordered and keyed by post_date; everything else is the same
  // reactive object they already render, so only a moved post needs them refetched.
  if (moved) invalidateFeed();
  return result;
}
