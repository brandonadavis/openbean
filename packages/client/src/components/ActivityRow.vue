<script setup lang="ts">
import type { ActivityItem } from "@openbean/shared";
import { computed } from "vue";
import { activityText } from "../activity-text.ts";
import { ago } from "../format.ts";
import type { CachedPost } from "../stores/posts.ts";
import { currentUser } from "../stores/session.ts";
import AppIcon from "./AppIcon.vue";
import UserAvatar from "./UserAvatar.vue";

const props = defineProps<{ item: ActivityItem; post: CachedPost }>();
defineEmits<{ open: [] }>();

const text = computed(() => activityText(props.item, props.post, currentUser.value?.id));
/** The comment, or a new post's caption. */
const quote = computed(
  () => props.item.comment?.body ?? (props.item.kind === "post" ? props.post.body : null),
);
const thumb = computed(() => props.post.photos.find((photo) => photo.thumb_url)?.thumb_url);
</script>

<template>
  <button class="row" type="button" @click="$emit('open')">
    <UserAvatar :name="item.actors[0].name" :url="item.actors[0].avatar_url" :size="40" />
    <span class="row__text">
      <span class="row__line">
        <strong>{{ text.who }}</strong> {{ text.what }}
      </span>
      <span v-if="quote" class="row__quote">{{ quote }}</span>
      <time class="muted" :datetime="item.at">{{ ago(item.at) }}</time>
    </span>
    <span v-if="post.photos.length" class="thumb row__thumb">
      <img v-if="thumb" :src="thumb" alt="" loading="lazy" />
      <AppIcon v-else name="image" />
    </span>
  </button>
</template>

<style scoped>
.row {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  width: 100%;
  padding: var(--space-3) var(--space-4);
  border: 0;
  background: none;
  text-align: left;
  transition: opacity 180ms ease-out;
}

.row:active {
  opacity: 0.55;
  transition-duration: 0s;
}

@media (hover: hover) {
  .row:hover {
    background: var(--color-surface);
  }
}

.row__text {
  display: grid;
  flex: 1;
  gap: 2px;
  min-width: 0;
}

.row__line {
  overflow-wrap: anywhere;
}

.row__quote {
  display: -webkit-box;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  color: var(--color-muted);
  overflow-wrap: anywhere;
}

.row__thumb {
  flex: none;
  color: var(--color-muted);
}

@media (min-width: 960px) {
  .row {
    border-radius: var(--radius);
  }
}
</style>
