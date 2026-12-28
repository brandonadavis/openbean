<script setup lang="ts">
import { ref } from "vue";
import { usePendingMedia } from "../composables/pending-media.ts";
import { useLoadNear } from "../composables/viewport.ts";
import type { CachedPost } from "../stores/posts.ts";
import AppIcon from "./AppIcon.vue";
import PhotoCarousel from "./PhotoCarousel.vue";
import PostByline from "./PostByline.vue";
import PostCaption from "./PostCaption.vue";

/** A post in the feed. The whole card opens it. */
const props = defineProps<{ post: CachedPost }>();
const emit = defineEmits<{ open: [] }>();

const card = ref<HTMLElement | null>(null);
const load = useLoadNear(card);
usePendingMedia(
  () => props.post,
  () => load.value,
);

function onKey(event: KeyboardEvent) {
  // The card's own key press, not one on a button or link inside it.
  if (event.target !== event.currentTarget) return;
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    emit("open");
  }
}
</script>

<template>
  <article
    ref="card"
    class="post"
    role="button"
    tabindex="0"
    @click="emit('open')"
    @keydown="onKey"
  >
    <PostByline :post="post" class="post__pad" />
    <PostCaption :post="post" class="post__pad" />

    <PhotoCarousel
      v-if="post.photos.length"
      class="post__photos"
      :images="post.photos"
      :alt="`${post.people.map((p) => p.name).join(', ') || 'Photo'}, from ${post.author.name}`"
      :load="load"
    />

    <footer v-if="post.comment_count > 1" class="post__actions">
      <button class="button-bare action" type="button" aria-label="Comments" @click.stop="emit('open')">
        <AppIcon name="comment" />
        <span>{{ post.comment_count }}</span>
      </button>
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
  display: grid;
  /* Without the 0 a wide album would set the column's width. */
  grid-template-columns: minmax(0, 1fr);
  gap: var(--space-3);
  padding-top: var(--space-4);
  border-radius: var(--radius);
  cursor: pointer;
}

.post__pad {
  padding: 0 var(--space-4);
}

.post__photos {
  margin: 0 var(--space-4);
}

.post__actions {
  display: flex;
  margin-top: calc(var(--space-2) * -1);
  padding: 0 var(--space-4);
}
</style>
