<script setup lang="ts">
import { computed } from "vue";
import { ago, day, localDate } from "../format.ts";
import type { CachedPost } from "../stores/posts.ts";
import UserAvatar from "./UserAvatar.vue";

const props = defineProps<{ post: CachedPost }>();

/** post_date is the day the photo is *about*. It leads unless it's just the day it went up. */
const backdated = computed(
  () => !props.post.published_at || props.post.post_date !== localDate(props.post.published_at),
);
</script>

<template>
  <div class="byline">
    <UserAvatar :name="post.author.name" :url="post.author.avatar_url" />
    <div class="byline__text">
      <p class="byline__name">{{ post.author.name }}</p>
      <p class="muted">
        <time v-if="backdated" :datetime="post.post_date">{{ day(post.post_date) }}</time>
        <span v-if="post.published_at" :class="{ byline__posted: backdated }">
          <template v-if="backdated"> · posted </template>
          <time :datetime="post.published_at">{{ ago(post.published_at) }}</time>
        </span>
        <template v-if="post.is_private"> · private</template>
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

.byline__name {
  font-weight: 600;
}
</style>
