<script setup lang="ts">
import { computed, markRaw, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { exifDate } from "../exif.ts";
import { today } from "../format.ts";
import { preview } from "../preview.ts";
import { loadPeople, people } from "../stores/people.ts";
import type { CachedPost } from "../stores/posts.ts";
import { createPost, savePost } from "../stores/posts.ts";
import AppIcon from "./AppIcon.vue";
import PhotoCarousel, { type CarouselImage } from "./PhotoCarousel.vue";

/** With a post it edits in place; without one it composes a new one. */
const props = defineProps<{ post?: CachedPost }>();
const emit = defineEmits<{ saved: [id: number]; cancel: [] }>();

/** One list for both kinds: already uploaded (`mediaId`) or just picked (`file`). */
type Item = CarouselImage & {
  file?: File;
  mediaId?: number;
  /** Picked, but not something this browser can show. It uploads all the same. */
  unreadable?: boolean;
};

const picker = ref<HTMLInputElement | null>(null);
const camera = ref<HTMLInputElement | null>(null);
const items = ref<Item[]>([]);
/** Media dropped from an existing post — deleted server-side on save, not before. */
const removed = ref<number[]>([]);
const index = ref(0);

const body = ref("");
const postDate = ref(today());
const isPrivate = ref(false);
const tagged = ref<number[]>([]);

const submitting = ref(false);
const progress = ref(0);
const error = ref("");
const notice = ref("");

const current = computed(() => items.value[index.value]);
/** Only photos have a byte count to report; a text-only save still spins, just not on one. */
const hasFiles = computed(() => items.value.some((item) => item.file));

/** Object URLs belong to picked items only; the rest are ordinary paths. */
function revoke(item: Item) {
  if (!item.file) return;
  if (item.display_url) URL.revokeObjectURL(item.display_url);
  if (item.video_url) URL.revokeObjectURL(item.video_url);
}

function revokePicked() {
  for (const item of items.value) revoke(item);
}

/** (Re)fills the form from the post being edited, or empties it for a new one. */
function reset() {
  revokePicked();
  items.value = props.post?.photos.map((photo) => ({ ...photo, mediaId: photo.id })) ?? [];
  removed.value = [];
  index.value = 0;
  body.value = props.post?.body ?? "";
  postDate.value = props.post?.post_date ?? today();
  isPrivate.value = !!props.post?.is_private;
  tagged.value = props.post?.people.map((person) => person.id) ?? [];
}

watch(() => props.post?.id, reset, { immediate: true });

onMounted(() => loadPeople().catch(() => {}));

function toggleTag(id: number) {
  tagged.value = tagged.value.includes(id)
    ? tagged.value.filter((other) => other !== id)
    : [...tagged.value, id];
}

/** By name as well, because desktop browsers give a .heic or .mov no type at all. */
const isVideo = (file: File) =>
  file.type ? file.type.startsWith("video/") : /\.(mp4|mov|m4v|webm|3gp)$/i.test(file.name);

function add(event: Event) {
  const input = event.target as HTMLInputElement;
  for (const picked of input.files ?? []) {
    const id = crypto.randomUUID();
    const file = markRaw(picked);
    if (isVideo(file)) {
      items.value.push({ file, id, type: "video", video_url: URL.createObjectURL(file) });
      continue;
    }
    items.value.push({ file, id, type: "image" });
    // Found by id, not captured: the list holds reactive proxies, and the photo may have
    // been removed by the time its preview is done.
    const found = () => items.value.find((item) => item.id === id);
    preview(file)
      .then(({ blob, height, width }) => {
        const item = found();
        if (item) Object.assign(item, { display_url: URL.createObjectURL(blob), height, width });
      })
      .catch(() => {
        const item = found();
        if (item) item.unreadable = true;
      });
  }
  // Reset so picking the same file twice in a row still fires a change event.
  input.value = "";
}

function remove(at: number) {
  const [gone] = items.value.splice(at, 1);
  if (!gone) return;
  revoke(gone);
  if (gone.mediaId) removed.value.push(gone.mediaId);
}

async function useMetadataDate() {
  const file = current.value?.file;
  if (!file) return;
  const date = await exifDate(file);
  if (date) {
    postDate.value = date;
    error.value = "";
  } else {
    error.value = "That file has no date in its metadata.";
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
      person_ids: tagged.value,
      post_date: postDate.value,
    };
    const files = items.value.map((item) => item.file).filter((file) => file !== undefined);
    const onProgress = (fraction: number) => (progress.value = fraction);
    const { failed, id, reason } = props.post
      ? await savePost(props.post, draft, files, removed.value, onProgress)
      : await createPost(draft, files, onProgress);
    // Either way the form no longer matches the server: an edit is now the fetched
    // post, a new post is a blank slate.
    reset();
    if (failed > 0) {
      notice.value = `Saved, but ${failed} file${failed > 1 ? "s" : ""} failed to upload: ${reason}. Edit the post to add ${failed > 1 ? "them" : "it"} again.`;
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

    <input ref="picker" type="file" accept="image/*,video/*" multiple hidden @change="add" />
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
        <template #overlay="{ image, index: slide }">
          <p v-if="(image as Item).unreadable" class="compose__unreadable muted">
            <AppIcon name="image" :size="28" />
            {{ (image as Item).file?.name }}
            <span>No preview in this browser, but it will upload fine.</span>
          </p>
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
            :aria-label="`Show ${item.type ?? 'photo'} ${i + 1}`"
            @click="index = i"
          >
            <img v-if="item.thumb_url ?? item.display_url" :src="(item.thumb_url ?? item.display_url)!" alt="" />
            <AppIcon v-else-if="item.type === 'video'" name="play" filled :size="22" />
            <AppIcon v-else name="image" :size="22" />
          </button>
        </li>
        <li>
          <button
            class="thumbs__item thumbs__add"
            type="button"
            aria-label="Add more photos or videos"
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

      <fieldset v-if="people.length" class="compose__people">
        <legend class="muted">Who's in this?</legend>
        <button
          v-for="person in people"
          :key="person.id"
          class="button chip"
          type="button"
          :aria-pressed="tagged.includes(person.id)"
          @click="toggleTag(person.id)"
        >
          {{ person.name }}
        </button>
      </fieldset>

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

      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <p v-if="notice" class="muted" role="status">{{ notice }}</p>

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
          :disabled="submitting || (items.length === 0 && !body.trim())"
        >
          {{ submitting ? "Saving…" : post ? "Save" : "Post" }}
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

.compose__unreadable {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
  margin: 0;
  padding: var(--space-4);
  text-align: center;
  overflow-wrap: anywhere;
}

.compose__people {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
  margin: 0;
  padding: 0;
  border: 0;
}

.compose__people legend {
  margin-bottom: var(--space-1);
  padding: 0;
}

.chip {
  border-radius: 999px;
}

.chip[aria-pressed="true"] {
  background: var(--color-accent);
  border-color: var(--color-accent);
  color: var(--color-bg);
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
