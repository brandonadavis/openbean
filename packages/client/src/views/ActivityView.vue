<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useRoute } from "vue-router";
import ActivityRow from "../components/ActivityRow.vue";
import PostSheet from "../components/PostSheet.vue";
import UserAvatar from "../components/UserAvatar.vue";
import { useOpenPost } from "../composables/open-post.ts";
import { useInfiniteScroll } from "../composables/viewport.ts";
import { activity, activityKey, loadMoreActivity, refreshActivity } from "../stores/activity.ts";
import { getPost } from "../stores/posts.ts";
import { currentUser } from "../stores/session.ts";

const route = useRoute();
const { close, open, openId } = useOpenPost("/activity");
const sentinel = ref<HTMLElement | null>(null);

/** A post deleted from the sheet takes its rows with it. */
const rows = computed(() =>
  activity.items.flatMap((item) => {
    const post = getPost(item.post_id);
    return post ? [{ item, post }] : [];
  }),
);

onMounted(refreshActivity);
useInfiniteScroll(sentinel, loadMoreActivity, () => activity.items);
// Whatever was liked or written in the sheet is activity too.
watch(openId, (id) => {
  if (id === null && route.name === "activity") refreshActivity();
});
</script>

<template>
  <main>
    <header class="head">
      <h1>Activity</h1>
      <!-- The way to settings on a phone, where the tab bar has no room for it. -->
      <RouterLink v-if="currentUser" class="icon-button head__me" to="/settings" aria-label="Settings">
        <UserAvatar :name="currentUser.name" :url="currentUser.avatar_url" :size="34" />
      </RouterLink>
    </header>

    <ul v-if="rows.length" class="rows">
      <li v-for="{ item, post } in rows" :key="activityKey(item)">
        <ActivityRow :item="item" :post="post" @open="open(post.id)" />
      </li>
    </ul>

    <p v-if="activity.error" class="status error">
      {{ activity.error }}
      <button
        class="button"
        type="button"
        @click="activity.items.length ? loadMoreActivity() : refreshActivity()"
      >
        Retry
      </button>
    </p>
    <div v-else-if="!activity.done" ref="sentinel" class="status">
      {{ activity.loading ? "Loading…" : "" }}
    </div>
    <p v-else class="status">{{ rows.length ? "That's everything." : "Nothing here yet." }}</p>

    <PostSheet :post-id="openId" @close="close" />
  </main>
</template>

<style scoped>
.head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: var(--tap-target);
  margin: var(--space-3) var(--space-4) var(--space-2);
}

.head h1 {
  margin: 0;
  font-size: 1.5rem;
  letter-spacing: -0.015em;
}

.head__me {
  text-decoration: none;
}

.rows {
  margin: 0;
  padding: 0;
  list-style: none;
}

/* The rail has a link to settings of its own. */
@media (min-width: 960px) {
  .head__me {
    display: none;
  }
}
</style>
