<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useLoadNear } from "../composables/viewport.ts";
import { ago, day } from "../format.ts";
import type { CachedPost } from "../stores/posts.ts";
import { refreshMedia, toggleLike } from "../stores/posts.ts";
import AppIcon from "./AppIcon.vue";
import PhotoCarousel from "./PhotoCarousel.vue";

/** `detail` is the modal's copy: it carries the like/comment row and isn't itself a
 *  click target, since there is nowhere left to open. */
const props = defineProps<{
  post: CachedPost;
  detail?: boolean;
  showEdit?: boolean;
}>();
const emit = defineEmits<{ open: []; edit: []; delete: [] }>();

/** In the feed the whole card opens the post. Bound as a group so the modal's copy
 *  gets none of it — no role, no tab stop, no handlers. */
const cardAttrs = computed(() =>
  props.detail
    ? {}
    : {
        onClick: () => emit("open"),
        onKeydown: (event: KeyboardEvent) => {
          // The card's own key press, not one on a button or link inside it.
          if (event.target !== event.currentTarget) return;
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            emit("open");
          }
        },
        role: "button",
        tabindex: 0,
      },
);

/** The modal is the only thing on screen — no viewport to be far from. */
const card = ref<HTMLElement | null>(null);
const nearViewport = useLoadNear(card);
const load = computed(() => props.detail || nearViewport.value);

/**
 * Immich takes a few seconds over a photo and minutes over a long video, so a post that
 * has just gone up fills itself in. Gives up after a couple of minutes on screen; the
 * next visit to the feed picks it up from there.
 */
const pending = computed(() => props.post.photos.some((photo) => !photo.ready));
let polls = 0;
watch(
  () => load.value && pending.value,
  (waiting, _, onCleanup) => {
    if (!waiting) return;
    const timer = setInterval(() => {
      if (++polls > 30) clearInterval(timer);
      else refreshMedia(props.post).catch(() => {});
    }, 4000);
    onCleanup(() => clearInterval(timer));
  },
  { immediate: true },
);

/** post_date is the day the photo is *about*; show it only when it isn't the day it went up. */
const postedOn = computed(() => props.post.published_at?.slice(0, 10));
const showDate = computed(() => props.post.post_date !== postedOn.value);

const menu = ref<HTMLDetailsElement | null>(null);
function closeMenuOutside(event: MouseEvent) {
  if (menu.value?.open && !menu.value.contains(event.target as Node)) menu.value.open = false;
}
onMounted(() => document.addEventListener("click", closeMenuOutside));
onBeforeUnmount(() => document.removeEventListener("click", closeMenuOutside));
</script>

<template>
  <article
    ref="card"
    class="post"
    :class="{ 'post--clickable': !detail }"
    v-bind="cardAttrs"
  >
    <header class="post__header">
      <img
        v-if="post.author.avatar_url"
        class="avatar post__avatar"
        :src="post.author.avatar_url"
        alt=""
        width="36"
        height="36"
      />
      <span v-else class="avatar avatar--blank post__avatar" aria-hidden="true">
        {{ post.author.name.slice(0, 1) }}
      </span>
      <div>
        <p class="post__author">{{ post.author.name }}</p>
        <p class="muted">
          <time v-if="post.published_at" :datetime="post.published_at">
            {{ ago(post.published_at) }}
          </time>
          <template v-if="showDate"> · {{ day(post.post_date) }}</template>
          <template v-if="post.is_private"> · private</template>
        </p>
      </div>
    </header>

    <p v-if="post.body" class="post__body selectable">{{ post.body }}</p>

    <p v-if="post.people.length" class="post__people muted">
      With
      <template v-for="(person, i) in post.people" :key="person.id">
        <template v-if="i > 0">{{ i === post.people.length - 1 ? " and " : ", " }}</template>
        <RouterLink :to="{ path: '/posts', query: { person: person.id } }" @click.stop>{{
          person.name
        }}</RouterLink>
      </template>
    </p>

    <PhotoCarousel
      v-if="post.photos.length"
      :images="post.photos"
      :alt="`${post.people.map((p) => p.name).join(', ') || 'Photo'}, from ${post.author.name}`"
      :load="load"
      :detail="detail"
    />

    <footer v-if="detail" class="post__actions">
      <button
        class="button-bare action"
        type="button"
        :class="{ 'action--liked': post.liked_by_me }"
        :aria-pressed="post.liked_by_me"
        :aria-label="post.liked_by_me ? 'Unlike this post' : 'Like this post'"
        @click="toggleLike(post).catch(() => {})"
      >
        <AppIcon name="heart" :filled="post.liked_by_me" :size="26" />
        <span v-if="post.like_count">{{ post.like_count }}</span>
      </button>

      <span class="action">
        <AppIcon name="comment" :size="26" />
        <span v-if="post.comment_count">{{ post.comment_count }}</span>
      </span>

      <details v-if="showEdit" ref="menu" class="post__menu">
        <summary class="button" aria-label="Post options">
          <AppIcon name="moreVertical" :size="24" />
        </summary>
        <div class="post__menu-panel">
          <button class="button-bare post__menu-item" type="button" @click="emit('edit')">
            Edit
          </button>
          <button class="button-bare post__menu-item" type="button" @click="emit('delete')">
            Delete
          </button>
        </div>
      </details>
    </footer>
  </article>
</template>

<style scoped>
/* No content-visibility here on purpose. It skips style/layout/paint for offscreen cards,
   which is nothing on a card of ~15 nodes, and it does *not* skip the image decode that
   actually costs memory — that's what the src gate in useLoadNear is for. What it did do
   was size every unseen card to a 400px intrinsic width (overflowing a 390px phone),
   defeat native lazy loading, and reset each carousel's scroll on restore. */
.post {
  border-radius: var(--radius);
}

.post__header {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin: var(--space-4);
}

.post__header p {
  margin: 0;
}

.post__avatar {
  width: 36px;
  height: 36px;
}

.post__author {
  font-weight: 600;
}

.post--clickable {
  cursor: pointer;
}

.post__body {
  margin: var(--space-4);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-size: var(--font-size-lg);
}

.post__people {
  margin: var(--space-4);
}

.post__people a {
  color: var(--color-text);
  font-weight: 600;
  text-decoration: none;
}

.post__actions {
  display: flex;
  gap: var(--space-5);
  padding: var(--space-3) var(--space-4);
}

.post__menu {
  position: relative;
  margin-left: auto;
}

.post__menu > summary {
  list-style: none;
  cursor: pointer;
}

.post__menu > summary::-webkit-details-marker {
  display: none;
}

.post__menu-panel {
  position: absolute;
  right: 0;
  top: calc(100% + var(--space-2));
  z-index: 1;
  display: flex;
  flex-direction: column;
  min-width: 9em;
  padding: var(--space-2);
  border: var(--border);
  border-radius: var(--radius);
  background: var(--color-bg);
  box-shadow: 0 2px 8px rgb(0 0 0 / 0.15);
}

.post__menu-item {
  justify-content: flex-start;
  padding: var(--space-2);
}
</style>
