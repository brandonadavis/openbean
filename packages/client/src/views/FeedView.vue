<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import AppIcon from "../components/AppIcon.vue";
import PostCard from "../components/PostCard.vue";
import PostModal from "../components/PostModal.vue";
import { useInfiniteScroll } from "../composables/viewport.ts";
import { loadPeople, people } from "../stores/people.ts";
import { type CachedPost, feed, getPost, loadMore, showFeed } from "../stores/posts.ts";

const route = useRoute();
const router = useRouter();
const sentinel = ref<HTMLElement | null>(null);

const posts = computed(() =>
  feed.ids.map((id) => getPost(id)).filter((post): post is CachedPost => post !== undefined),
);

/** /posts/:id resolves to this same route, so opening a post never unmounts the feed. */
const openId = computed(() => (route.params.id ? Number(route.params.id) : null));

/** /posts?person=ID is the feed for one tag. */
const person = computed(() => Number(route.query.person) || null);
const personName = computed(() => people.value.find((p) => p.id === person.value)?.name);

useInfiniteScroll(sentinel, loadMore);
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
      @open="router.push({ path: `/posts/${post.id}`, query: route.query })"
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

    <!-- <dialog> promotes to the top layer, so this always paints under the modal — no
         z-index needed. inset:0 stretches it to main's full scrollable height (every post,
         not just what's currently in the viewport), because iOS leaves the layout viewport
         full-height when the keyboard shows and can scroll the page to bring a focused
         field above it, exposing whatever's below the visual viewport otherwise. -->
    <div v-if="openId" class="page-cover" aria-hidden="true"></div>

    <PostModal
      v-if="openId"
      :key="openId"
      :post-id="openId"
      @close="router.push({ path: '/posts', query: route.query })"
    />
  </main>
</template>

<style scoped>
main {
  position: relative;
  display: grid;
  gap: var(--space-6);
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

.page-cover {
  position: absolute;
  inset: 0;
  background: var(--color-bg);
}
</style>

