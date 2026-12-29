<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useRoute } from "vue-router";
import AppIcon from "../components/AppIcon.vue";
import PageDimmer from "../components/PageDimmer.vue";
import PostCard from "../components/PostCard.vue";
import PostModal from "../components/PostModal.vue";
import { SHEET_MS, useOpenPost } from "../composables/open-post.ts";
import { useInfiniteScroll } from "../composables/viewport.ts";
import { loadPeople, people } from "../stores/people.ts";
import { type CachedPost, feed, getPost, loadMore, showFeed } from "../stores/posts.ts";

const route = useRoute();
const { close, open, openId } = useOpenPost("/posts");
const sentinel = ref<HTMLElement | null>(null);

const posts = computed(() =>
  feed.ids.map((id) => getPost(id)).filter((post): post is CachedPost => post !== undefined),
);

/** /posts?person=ID is the feed for one tag. */
const person = computed(() => Number(route.query.person) || null);
const personName = computed(() => people.value.find((p) => p.id === person.value)?.name);

useInfiniteScroll(sentinel, loadMore, () => feed.ids);
// Every arrival re-reads the feed, including the first — cached rows stay up meanwhile.
watch(
  // Leaving for another page changes the query too; that isn't a change of filter.
  () => (route.name === "feed" ? person.value : feed.person),
  (id) => {
    showFeed(id);
    if (id && !personName.value) loadPeople().catch(() => {});
  },
  { immediate: true },
);
</script>

<template>
  <main>
    <h1 class="visually-hidden">Feed</h1>

    <p v-if="person" class="filter">
      <span>
        Showing <strong>{{ personName ?? "one person" }}</strong>
      </span>
      <RouterLink class="button" to="/posts">
        <AppIcon name="close" :size="16" />
        Show everyone
      </RouterLink>
    </p>

    <PostCard
      v-for="post in posts"
      :key="post.id"
      :post="post"
      @open="open(post.id)"
    />

    <div v-if="!feed.done" ref="sentinel" class="status">
      {{ feed.loading ? "Loading…" : "" }}
    </div>
    <p v-else-if="posts.length === 0" class="status">
      {{ person ? "No posts yet." : "Nothing here yet — add the first post." }}
    </p>
    <p v-else class="status">That's everything.</p>

    <p v-if="feed.error" class="status error">
      {{ feed.error }}
      <button class="button" type="button" @click="loadMore">Retry</button>
    </p>

    <PageDimmer :open="!!openId" />
    <Transition name="sheet" :duration="SHEET_MS">
      <PostModal v-if="openId" :post-id="openId" @close="close" />
    </Transition>
  </main>
</template>

<style scoped>
main {
  display: grid;
  gap: var(--space-5);
}

.filter {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin: var(--space-4) var(--space-4) 0;
}

.filter .button {
  gap: var(--space-2);
  font-size: var(--font-size);
  text-decoration: none;
}
</style>

