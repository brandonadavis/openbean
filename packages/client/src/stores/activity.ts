import type { ActivityItem, ActivityPage } from "@openbean/shared";
import { reactive } from "vue";
import { api } from "../api.ts";
import { cachePost } from "./posts.ts";

const PAGE = 30;
/** The API's per-request ceiling. */
const MAX_ROWS = 100;

export const activity = reactive({
  cursor: null as string | null,
  done: false,
  error: "",
  items: [] as ActivityItem[],
  loading: false,
});

export const activityKey = (item: ActivityItem) => `${item.kind}:${item.id}`;

/** One load at a time. A refresh never sets `loading` while there are rows up. */
let busy = false;
/** Bumped on sign-out, so a page still in flight is dropped. */
let version = 0;

async function load(fresh: boolean) {
  if (busy) return;
  const started = version;
  busy = true;
  activity.loading = !fresh || activity.items.length === 0;
  if (!fresh) activity.error = "";
  try {
    // A refresh re-reads everything that's loaded, so nobody loses their place in it.
    const limit = fresh ? Math.min(Math.max(activity.items.length, PAGE), MAX_ROWS) : PAGE;
    const query = new URLSearchParams({ limit: String(limit) });
    if (!fresh && activity.cursor) query.set("cursor", activity.cursor);
    const page = await api.get<ActivityPage>(`/activity?${query}`);
    if (started !== version) return;
    page.posts.forEach(cachePost);

    const got = new Set(page.items.map(activityKey));
    const rest = activity.items.filter((item) => !got.has(activityKey(item)));
    if (fresh) {
      // Rows older than a refresh could reach stay as they were, with their cursor.
      const end = page.cursor && page.items.at(-1)?.at;
      const older = end ? rest.filter((item) => item.at < end) : [];
      activity.items = [...page.items, ...older];
      if (older.length === 0) activity.cursor = page.cursor;
    } else {
      // Something liked again since moves up the list, so an older page can't repeat it.
      activity.items = [...rest, ...page.items];
      activity.cursor = page.cursor;
    }
    activity.done = activity.cursor === null;
    activity.error = "";
  } catch (err) {
    if (started === version) activity.error = (err as Error).message;
  } finally {
    if (started === version) {
      activity.loading = false;
      busy = false;
    }
  }
}

export const refreshActivity = () => load(true);

export async function loadMoreActivity() {
  if (!activity.done) await load(false);
}

/** For signing out: the next person may not be allowed to see all of it. */
export function clearActivity() {
  version += 1;
  busy = false;
  Object.assign(activity, { cursor: null, done: false, error: "", items: [], loading: false });
}
