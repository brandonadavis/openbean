<script setup lang="ts">
import { computed, markRaw, onBeforeUnmount, ref, watch } from "vue";
import { exifDate } from "../exif.ts";
import { today } from "../format.ts";
import type { CachedPost } from "../stores/posts.ts";
import { createPost, savePost } from "../stores/posts.ts";
import { type Prepared, prepareInWorker } from "../thumbnail.ts";
import AppIcon from "./AppIcon.vue";
import PhotoCarousel from "./PhotoCarousel.vue";

/** With a post it edits in place; without one it composes a new one. */
const props = defineProps<{ post?: CachedPost }>();
const emit = defineEmits<{ saved: [id: number]; cancel: [] }>();

/** One list for both kinds of photo: already uploaded (`photoId`) or just picked (`file`). */
type Item = {
  id: number | string;
  /** Absent on a picked photo until its renditions are encoded, null when one exists. */
  url?: string | null;
  /** The bytes the picker handed over. Kept for EXIF, and only ever read from disk. */
  file?: File;
  /** What gets uploaded. Absent while the worker is still on it. */
  prepared?: Prepared;
  photoId?: number;
  thumb_url?: string | null;
  display_url?: string | null;
  width?: number | null;
  height?: number | null;
};

const picker = ref<HTMLInputElement | null>(null);
const camera = ref<HTMLInputElement | null>(null);
const items = ref<Item[]>([]);
/** Photos dropped from an existing post — deleted server-side on save, not before. */
const removed = ref<number[]>([]);
const index = ref(0);

const body = ref("");
const postDate = ref(today());
const isPrivate = ref(false);

const submitting = ref(false);
const progress = ref(0);
const error = ref("");
const notice = ref("");

const current = computed(() => items.value[index.value]);
/** Only photos have a byte count to report; a text-only save still spins, just not on one. */
const hasFiles = computed(() => items.value.some((item) => item.file));
/** Saving now would upload every photo except the ones still being encoded. */
const preparing = computed(() => items.value.some((item) => item.file && !item.prepared));

/** Object URLs belong to picked items only; a saved photo's are presigned bucket URLs. */
function revoke(item: Item) {
  if (!item.file) return;
  if (item.url) URL.revokeObjectURL(item.url);
  if (item.thumb_url) URL.revokeObjectURL(item.thumb_url);
}

function revokePicked() {
  for (const item of items.value) revoke(item);
}

/** (Re)fills the form from the post being edited, or empties it for a new one. */
function reset() {
  revokePicked();
  items.value = props.post?.photos.map((photo) => ({ ...photo, photoId: photo.id })) ?? [];
  removed.value = [];
  index.value = 0;
  body.value = props.post?.body ?? "";
  postDate.value = props.post?.post_date ?? today();
  isPrivate.value = !!props.post?.is_private;
}

watch(() => props.post?.id, reset, { immediate: true });

/**
 * A picked photo is never rendered from its own file: an <img> pointed at a 12MP original
 * costs ~50MB of decoded bitmap to show at 390px wide, and twenty of them is what makes
 * iOS drop the tab. So the renditions are encoded here, on pick, and the preview shows
 * the same 1600px copy the feed will — the original's bytes stay on disk until the PUT.
 * It also means the upload has nothing left to do but send what's already been previewed.
 */
function add(event: Event) {
  const input = event.target as HTMLInputElement;
  for (const file of input.files ?? []) {
    const id = crypto.randomUUID();
    items.value.push({ file, id });
    prepareInWorker(file)
      .then((prepared) => {
        // Found by id, not captured: the list holds reactive proxies, and the photo may
        // have been removed while the worker was on it.
        const item = items.value.find((i) => i.id === id);
        if (!item) return;
        item.height = prepared.height;
        // Blobs have no business being proxied; nothing renders off their contents.
        item.prepared = markRaw(prepared);
        item.thumb_url = prepared.thumb ? URL.createObjectURL(prepared.thumb) : null;
        item.width = prepared.width;
        // No display rendition means the photo was already small enough to render as-is.
        item.url = URL.createObjectURL(prepared.display ?? prepared.file);
      })
      .catch(() => {
        // Unreadable by this browser — a .heic on desktop Chrome, say. Better said now
        // than as "1 photo failed to upload" after the post is already saved.
        items.value = items.value.filter((i) => i.id !== id);
        error.value = `${file.name} isn't an image this browser can read.`;
      });
  }
  // Reset so picking the same file twice in a row still fires a change event.
  input.value = "";
}

function remove(at: number) {
  const [gone] = items.value.splice(at, 1);
  if (!gone) return;
  revoke(gone);
  if (gone.photoId) removed.value.push(gone.photoId);
}

async function useMetadataDate() {
  const file = current.value?.file;
  if (!file) return;
  const date = await exifDate(file);
  if (date) {
    postDate.value = date;
    error.value = "";
  } else {
    error.value = "That photo has no date in its metadata.";
  }
}

async function submit() {
  if (submitting.value) return;
  submitting.value = true;
  progress.value = 0;
  error.value = "";
  notice.value = "";
  try {
    const draft = {
      body: body.value.trim(),
      is_private: isPrivate.value,
      post_date: postDate.value,
    };
    const photos = items.value.map((item) => item.prepared).filter((p) => p !== undefined);
    const onProgress = (fraction: number) => (progress.value = fraction);
    const { failed, id } = props.post
      ? await savePost(props.post, draft, photos, removed.value, onProgress)
      : await createPost(draft, photos, onProgress);
    // Either way the form no longer matches the server: an edit is now the fetched
    // post, a new post is a blank slate.
    reset();
    if (failed > 0) {
      notice.value = `Saved, but ${failed} photo${failed > 1 ? "s" : ""} failed to upload.`;
    } else {
      emit("saved", id);
    }
  } catch (err) {
    error.value = (err as Error).message;
  } finally {
    submitting.value = false;
  }
}

onBeforeUnmount(revokePicked);
</script>

<template>
  <div class="compose container">
    <h1>{{ post ? "Edit post" : "New post" }}</h1>

    <input ref="picker" type="file" accept="image/*" multiple hidden @change="add" />
    <input ref="camera" type="file" accept="image/*" capture="environment" hidden @change="add" />

    <div v-if="items.length === 0" class="compose__empty-choices">
      <button
        class="button compose__empty"
        type="button"
        @click="camera?.click()"
      >
        <AppIcon name="camera" :size="28" />
        Take photo
      </button>
      <button
        class="button compose__empty"
        type="button"
        @click="picker?.click()"
      >
        <AppIcon name="image" :size="28" />
        Choose from library
      </button>
    </div>

    <template v-else>
      <PhotoCarousel v-model:index="index" :images="items">
        <template #overlay="{ index: slide }">
          <button
            class="compose__remove button"
            type="button"
            @click="remove(slide)"
          >
            Remove
          </button>
        </template>
      </PhotoCarousel>

      <ul class="thumbs">
        <li v-for="(item, i) in items" :key="item.id">
          <button
            class="thumbs__item"
            type="button"
            :class="{ 'thumbs__item--active': i === index }"
            :aria-label="`Show photo ${i + 1}`"
            @click="index = i"
          >
            <img :src="item.thumb_url ?? item.display_url ?? item.url ?? undefined" alt="" />
          </button>
        </li>
        <li>
          <button
            class="thumbs__item thumbs__add"
            type="button"
            aria-label="Add more photos"
            @click="picker?.click()"
          >
            <AppIcon name="plus" :size="22" />
          </button>
        </li>
      </ul>
    </template>

    <form class="compose__form" @submit.prevent="submit">
      <label class="field">
        <span class="muted">Description</span>
        <textarea
          v-model="body"
          rows="3"
          placeholder="Say something (optional)"
          autocapitalize="sentences"
          enterkeyhint="enter"
        />
      </label>

      <label class="field">
        <span class="muted">Date</span>
        <div class="compose__date">
          <input v-model="postDate" type="date" required />
          <button
            class="button"
            type="button"
            :disabled="!current?.file"
            @click="useMetadataDate"
          >
            Use photo date
          </button>
        </div>
      </label>

      <label class="switch">
        <input v-model="isPrivate" type="checkbox" />
        <span class="switch__track" aria-hidden="true"></span>
        <span>Private post</span>
      </label>

      <p v-if="error" class="error">{{ error }}</p>
      <p v-if="notice" class="muted">{{ notice }}</p>

      <div class="compose__buttons">
        <button
          v-if="post"
          class="button"
          type="button"
          @click="emit('cancel')"
        >
          Cancel
        </button>
        <button
          class="button button-primary compose__submit"
          type="submit"
          :disabled="submitting || preparing || (items.length === 0 && !body.trim())"
        >
          {{ submitting ? "Saving…" : preparing ? "Preparing…" : post ? "Save" : "Post" }}
        </button>
      </div>
    </form>

    <div v-if="submitting" class="compose__overlay">
      <div
        class="compose__spinner"
        :class="{ 'compose__spinner--indeterminate': !hasFiles }"
        :style="hasFiles ? { '--progress': progress * 100 } : {}"
      >
        <span v-if="hasFiles">{{ Math.round(progress * 100) }}%</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.compose__empty-choices {
  display: flex;
  gap: var(--space-3);
  margin: var(--space-5) 0;
}

.compose__empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-2);
  flex: 1;
  padding: var(--space-5) var(--space-2);
  text-align: center;
}

.compose__remove {
  position: absolute;
  top: var(--space-2);
  left: var(--space-2);
  background: rgb(255 255 255 / 0.85);
  box-shadow: 0 1px 3px rgb(0 0 0 / 0.2);
}

.thumbs {
  display: flex;
  gap: var(--space-2);
  overflow-x: auto;
  margin: 0;
  padding: var(--space-5) 0;
  list-style: none;
  /* Running out of thumbnails shouldn't hand the flick to Safari's back gesture. */
  overscroll-behavior-x: contain;
  scrollbar-width: none;
}

.thumbs::-webkit-scrollbar {
  display: none;
}

.thumbs__item {
  display: grid;
  place-items: center;
  width: 56px;
  height: 56px;
  padding: 0;
  border: var(--border);
  border-radius: var(--radius);
  background: var(--color-surface);
  overflow: hidden;
}

.thumbs__item--active {
  border-color: var(--color-accent);
}

.thumbs__item img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.compose__form {
  display: flex;
  flex-direction: column;
  gap: var(--space-5);
}

.compose__date {
  display: flex;
  gap: var(--space-3);
}

.compose__date input {
  flex: 1;
}

.switch {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  /* The form is a column flex container, so a label stretches to the full row and makes
     the whole width a click target. Shrink it back to its content. */
  align-self: start;
}

.switch input {
  position: absolute;
  opacity: 0;
  width: 0;
  height: 0;
}

.switch__track {
  position: relative;
  width: 42px;
  height: 24px;
  border-radius: 999px;
  background: var(--color-border);
  transition: background 0.15s;
}

.switch__track::after {
  content: "";
  position: absolute;
  top: 2px;
  left: 2px;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background: var(--color-bg);
  transition: transform 0.15s;
}

.switch input:checked + .switch__track {
  background: var(--color-accent);
}

.switch input:checked + .switch__track::after {
  transform: translateX(18px);
}

/* The checkbox is visually hidden, so the ring has to go on the track it drives.
   Pointer-and-keyboard only, matching the global rule in style.css. */
@media (hover: hover) and (pointer: fine) {
  .switch input:focus-visible + .switch__track {
    outline: 2px solid var(--color-accent);
    outline-offset: 2px;
  }
}

.compose__buttons {
  display: flex;
  gap: var(--space-3);
  margin-bottom: var(--space-5);
}

.compose__submit {
  flex: 1;
  padding: var(--space-3);
}

.compose__overlay {
  position: fixed;
  inset: 0;
  display: grid;
  place-items: center;
  background: rgb(0 0 0 / 0.45);
  z-index: 100;
}

.compose__spinner {
  position: relative;
  width: 84px;
  height: 84px;
  border-radius: 50%;
  background: conic-gradient(var(--color-accent) calc(var(--progress) * 1%), rgb(255 255 255 / 0.3) 0);
  transition: background 0.1s linear;
}

.compose__spinner::before {
  content: "";
  position: absolute;
  inset: 8px;
  border-radius: 50%;
  background: var(--color-bg);
}

.compose__spinner span {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  font-weight: 600;
  font-size: 0.9rem;
}

.compose__spinner--indeterminate {
  background: conic-gradient(var(--color-accent), rgb(255 255 255 / 0.3));
  animation: compose-spin 0.8s linear infinite;
}

@keyframes compose-spin {
  to {
    transform: rotate(1turn);
  }
}
</style>
