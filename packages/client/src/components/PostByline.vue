<script setup lang="ts">
import { computed } from "vue";
import { fullDay, localDate } from "../format.ts";
import type { CachedPost } from "../stores/posts.ts";
import UserAvatar from "./UserAvatar.vue";

const props = defineProps<{ post: CachedPost }>();

/** post_date is the day the photo is *about*. Left out when it's just the day it went up. */
const backdated = computed(
  () => !props.post.published_at || props.post.post_date !== localDate(props.post.published_at),
);
</script>

<template>
  <div class="byline">
    <UserAvatar :name="post.author.name" :url="post.author.avatar_url" />
    <div class="byline__text">
      <div class="byline__top">
        <p class="byline__name">{{ post.author.name }}</p>
        <span v-if="post.is_private" class="byline__private">Private</span>
      </div>
      <p v-if="backdated" class="muted">
        <time :datetime="post.post_date">{{ fullDay(post.post_date) }}</time>
      </p>
    </div>
  </div>
</template>

<style scoped>
.byline {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  min-width: 0;
}

.byline__text {
  min-width: 0;
}

.byline p {
  margin: 0;
  overflow: hidden;
  line-height: 1.35;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.byline__top {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}

.byline__name {
  font-weight: 600;
}

/* A long name gives way to it. */
.byline__private {
  flex: none;
  padding: 0 7px;
  border-radius: 999px;
  background: var(--color-accent-soft);
  font-size: 0.6875rem;
  font-weight: 600;
  line-height: 18px;
}
</style>
