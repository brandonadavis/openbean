import type { DraftView, Post, PostDetail, PostView } from "@openbean/shared";
import { computed, markRaw, reactive, ref, watch } from "vue";
import { api } from "../api.ts";
import type { CarouselImage } from "../components/PhotoCarousel.vue";
import { today } from "../format.ts";
import {
  clearLocal,
  type DraftKey,
  dropFile,
  dropLocal,
  loadLocal,
  localKeys,
  saveFile,
  saveLocal,
  sweepFiles,
} from "../local-drafts.ts";
import { mergeItems } from "../merge-items.ts";
import { preview } from "../preview.ts";
import { type Draft, invalidateFeed, syncMedia } from "./posts.ts";
import { currentUser } from "./session.ts";

/** One list for both kinds: already uploaded (`mediaId`) or just picked (`file`). */
export type Item = CarouselImage & {
  file?: File;
  mediaId?: number;
  /** Its place in the post. A picked file gets one when its upload starts. */
  sort_order?: number;
  /** Picked, but not something this browser can show. It uploads all the same. */
  unreadable?: boolean;
};

export const blank = () => ({
  body: "",
  index: 0,
  isPrivate: false,
  items: [] as Item[],
  postDate: today(),
  /** The draft on the server, once there is one. */
  postId: null as number | null,
  /** Uploaded media that was taken out — deleted server-side on save, not before. */
  removed: [] as number[],
  tagged: [] as number[],
});
export type Form = ReturnType<typeof blank>;

/** The new post. Lives here, not in its page, so that leaving the page doesn't lose it. */
export const composer = reactive(blank());
export const sending = reactive({ active: false, error: "", progress: 0 });

/** Forms put aside for another, with the files they hold. */
const held = new Map<DraftKey, Form>();

const isBlank = (form: Form) => !form.items.length && !form.body.trim();
const keyOf = (form: Form): DraftKey => form.postId ?? "new";

/** Lets go of a picked item. Object URLs belong to those only; the rest are ordinary paths. */
export function revoke(item: Item) {
  if (!item.file) return;
  if (item.display_url) URL.revokeObjectURL(item.display_url);
  if (item.video_url) URL.revokeObjectURL(item.video_url);
  item.file = undefined;
}

/** By name as well, because desktop browsers give a .heic or .mov no type at all. */
const isVideo = (file: File) =>
  file.type ? file.type.startsWith("video/") : /\.(mp4|mov|m4v|webm|3gp)$/i.test(file.name);

/** Files that have a preview, or one on the way. */
const previewed = new WeakSet<File>();

/** Gives picked items something to look at. They must be reactive: it takes a moment. */
function showPreviews(items: Item[]) {
  for (const item of items) {
    const { file } = item;
    if (!file || previewed.has(file)) continue;
    previewed.add(file);
    if (item.type === "video") {
      item.video_url = URL.createObjectURL(file);
      continue;
    }
    preview(file, () => !!item.file)
      .then((made) => {
        if (!made || !item.file) return;
        const { blob, height, width } = made;
        Object.assign(item, { display_url: URL.createObjectURL(blob), height, width });
      })
      .catch(() => {
        item.unreadable = true;
      });
  }
}

const fileItem = (id: string, file: File, sort_order?: number): Item => ({
  file: markRaw(file),
  id,
  sort_order,
  type: isVideo(file) ? "video" : "image",
});

/** Puts a picked file in a form. */
export function addFile(form: Form, file: File, id: string = crypto.randomUUID()) {
  form.items.push(fileItem(id, file));
  showPreviews(form.items);
}

/** What of the form is kept on this device. */
const snapshot = () => ({
  body: composer.body,
  isPrivate: composer.isPrivate,
  items: composer.items
    .filter((item) => !item.mediaId)
    .map(({ id, sort_order }) => ({ id: String(id), sort_order })),
  key: keyOf(composer),
  postDate: composer.postDate,
  removed: [...composer.removed],
  tagged: [...composer.tagged],
});

/** Writes the form to this device. `was` is the key it had until now, if that changed. */
function persist(was?: DraftKey) {
  const user = currentUser.value?.id;
  if (!user) return;
  if (isBlank(composer) && !composer.postId) dropLocal("new");
  else saveLocal({ ...snapshot(), user }, was);
}

let timer: ReturnType<typeof setTimeout> | undefined;
watch(
  () => JSON.stringify(snapshot()),
  () => {
    clearTimeout(timer);
    timer = setTimeout(persist, 300);
  },
);

/** Saves now what would be saved in a moment. */
function flush(was?: DraftKey) {
  clearTimeout(timer);
  persist(was);
}

/** Picked for the new post, so kept on this device as well. */
export function pick(file: File) {
  const id = crypto.randomUUID();
  addFile(composer, file, id);
  saveFile(id, file);
}

/** Its bytes aren't needed on this device any more. */
export const forget = (item: Item) => void dropFile(String(item.id));

function show(form: Form) {
  Object.assign(composer, form);
  showPreviews(composer.items);
  sending.error = "";
}

async function fromDevice(key: DraftKey): Promise<Form | undefined> {
  const user = currentUser.value?.id;
  const saved = user ? await loadLocal(key, user) : undefined;
  if (!saved) return undefined;
  const { body, isPrivate, items, postDate, removed, tagged } = saved;
  return {
    ...blank(),
    body,
    isPrivate,
    items: items.map(({ file, id, sort_order }) => fileItem(id, file, sort_order)),
    postDate,
    removed,
    tagged,
  };
}

/** Files are only orphaned by the app being closed, so looking once is enough. */
let swept = false;

/** On arriving at the page: picks up the post left behind when the app was last closed. */
export async function restore() {
  if (sending.active || composer.postId || !isBlank(composer)) return;
  const saved = await fromDevice("new");
  if (!swept) {
    swept = true;
    const open = [composer, ...held.values()].flatMap((form) => form.items);
    sweepFiles(open.map((item) => String(item.id)));
  }
  if (!saved) {
    // The date it was made with may be yesterday's by now.
    if (!composer.postId && isBlank(composer)) composer.postDate = today();
    return;
  }
  // Unless something was typed while that loaded.
  if (!composer.postId && isBlank(composer)) show(saved);
}

/** Every draft of mine on the server, bar any being uploaded right now. */
const listed = ref<DraftView[]>([]);
export const serverDrafts = computed(() =>
  listed.value.filter((draft) => draft.id !== composer.postId),
);

const lockName = (id: number) => `openbean-upload-${id}`;

export async function loadDrafts() {
  const user = currentUser.value?.id;
  if (!user) return;
  // Read before the list, so that one begun in between isn't taken for a leftover.
  const local = await localKeys(user);
  const drafts = await api.get<DraftView[]>("/drafts");
  // Held by whichever of this browser's tabs is uploading; gone the moment that closes.
  const locks = (await navigator.locks?.query())?.held?.map((lock) => lock.name);
  // The server takes a while to notice an upload has stopped. For one of this device's own,
  // there's no need to wait.
  const stopped = (id: number) => !!locks && !locks.includes(lockName(id)) && local.includes(id);
  listed.value = drafts.filter((draft) => !draft.uploading || stopped(draft.id));

  // Published or deleted from somewhere else.
  for (const key of local) {
    if (key === "new" || key === composer.postId) continue;
    if (!drafts.some((draft) => draft.id === key)) dropLocal(key);
  }
}

/** Swaps the form for whatever was put aside before the draft it held. */
function close() {
  show(held.get("new") ?? blank());
  held.delete("new");
}

/** Puts the form away under its own key. */
function hold() {
  if (!composer.postId && isBlank(composer)) return;
  flush();
  held.set(keyOf(composer), { ...composer });
}

/** Leaves the open draft in the list, for a new post. */
export async function setAside() {
  hold();
  close();
  await loadDrafts();
}

/** A form filled in from a post on the server. */
export const fromServer = (post: PostView): Form => ({
  ...blank(),
  body: post.body ?? "",
  isPrivate: !!post.is_private,
  items: post.photos.map((photo) => ({ ...photo, mediaId: photo.id })),
  postDate: post.post_date,
  postId: post.id,
  tagged: post.people.map((person) => person.id),
});

/** What a form says, as the server takes it. */
export const toDraft = (form: Form): Draft => ({
  body: form.body.trim(),
  is_private: form.isPrivate,
  person_ids: form.tagged,
  post_date: form.postDate,
});

/** Opens a draft in the form: what the server has, plus what this device still holds. */
export async function resume(id: number) {
  const [post, local] = await Promise.all([
    api.get<PostDetail>(`/posts/${id}`),
    held.get(id) ?? fromDevice(id),
  ]);
  if (sending.active) return;
  hold();
  const { dropped, items } = mergeItems(post.photos, local?.items ?? [], local?.removed ?? []);
  dropped.forEach(revoke);
  held.delete(id);
  show({ ...(local ?? fromServer(post)), index: 0, items, postId: id });
}

export async function deleteDraft(id: number) {
  await api.del(`/posts/${id}`);
  held.get(id)?.items.forEach(revoke);
  held.delete(id);
  dropLocal(id);
  listed.value = listed.value.filter((draft) => draft.id !== id);
}

/** Signing out: the next person on this device gets none of it. */
function clearComposer() {
  clearTimeout(timer);
  for (const form of [composer, ...held.values()]) form.items.forEach(revoke);
  held.clear();
  listed.value = [];
  show(blank());
  clearLocal();
}
watch(
  () => currentUser.value?.id,
  (_, before) => {
    if (before) clearComposer();
  },
);

/** Well inside the server's limit, and often enough to survive one going missing. */
const HEARTBEAT = 20_000;

/** Tells the server, and this browser's other tabs, that a draft is being uploaded. */
async function whileUploading<T>(id: number, work: () => Promise<T>) {
  const tell = (active: boolean) => api.put(`/posts/${id}/uploading`, { active }).catch(() => {});
  const run = async () => {
    tell(true);
    const beat = setInterval(tell, HEARTBEAT, true);
    try {
      return await work();
    } catch (err) {
      // Publishing says so by itself.
      await tell(false);
      throw err;
    } finally {
      clearInterval(beat);
    }
  };
  return navigator.locks ? navigator.locks.request(lockName(id), run) : run();
}

/**
 * Create → upload → publish. Cut off anywhere, the draft stays on the server and the form
 * stays filled in, so pressing Post again carries on with whatever is missing. Returns
 * whether it was published; `sending.error` says why not.
 */
export async function send() {
  if (sending.active) return false;
  Object.assign(sending, { active: true, error: "", progress: 0 });
  try {
    const fields = toDraft(composer);
    if (composer.postId) {
      await api.patch<Post>(`/posts/${composer.postId}`, fields);
    } else {
      composer.postId = (await api.post<Post>("/posts", fields)).id;
      flush("new");
    }
    const id = composer.postId;
    await whileUploading(id, async () => {
      const { failed, reason } = await syncMedia(id, composer.items, composer.removed, {
        onProgress: (fraction) => {
          sending.progress = fraction;
        },
        onStart: () => flush(),
        onUploaded: forget,
      });
      if (failed > 0) {
        throw new Error(
          `${failed} file${failed > 1 ? "s" : ""} failed to upload: ${reason}. Nothing is lost: press Post to try again, or remove ${failed > 1 ? "them" : "it"} first.`,
        );
      }
      await api.post<Post>(`/posts/${id}/publish`);
    });
    clearTimeout(timer);
    dropLocal(id);
    composer.items.forEach(revoke);
    close();
    invalidateFeed();
    return true;
  } catch (err) {
    sending.error = (err as Error).message;
    return false;
  } finally {
    sending.active = false;
  }
}
