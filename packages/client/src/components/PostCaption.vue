<script setup lang="ts">
import type { CachedPost } from "../stores/posts.ts";

defineProps<{ post: CachedPost }>();
</script>

<template>
  <div v-if="post.body || post.people.length" class="caption">
    <p v-if="post.body" class="caption__body selectable">{{ post.body }}</p>
    <p v-if="post.people.length" class="muted">
      With
      <template v-for="(person, i) in post.people" :key="person.id">
        <template v-if="i > 0">{{ i === post.people.length - 1 ? " and " : ", " }}</template>
        <RouterLink :to="{ path: '/posts', query: { person: person.id } }" @click.stop>{{
          person.name
        }}</RouterLink>
      </template>
    </p>
  </div>
</template>

<style scoped>
.caption {
  display: grid;
  gap: var(--space-2);
}

.caption p {
  margin: 0;
}

.caption__body {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-size: var(--font-size-lg);
}

.caption a {
  color: var(--color-text);
  font-weight: 600;
  text-decoration: none;
}
</style>
