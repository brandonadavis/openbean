<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";
import { day } from "../format.ts";
import { deleteDraft, loadDrafts, resume, sending, serverDrafts } from "../stores/composer.ts";
import AppIcon from "./AppIcon.vue";

/** Posts that were started but never published, to carry on with or throw away. */
const busy = ref(false);
const error = ref("");

async function run(work: () => Promise<void>) {
  if (busy.value) return;
  busy.value = true;
  error.value = "";
  try {
    await work();
  } catch (err) {
    error.value = (err as Error).message;
  } finally {
    busy.value = false;
  }
}

function open(id: number) {
  return run(async () => {
    await resume(id);
    window.scrollTo(0, 0);
  });
}

function remove(id: number) {
  if (!window.confirm("Delete this draft, with its photos?")) return;
  return run(() => deleteDraft(id));
}

const refresh = () => {
  // Offline, say: the form below still works.
  if (!document.hidden) loadDrafts().catch(() => {});
};
onMounted(() => {
  refresh();
  document.addEventListener("visibilitychange", refresh);
});
onBeforeUnmount(() => document.removeEventListener("visibilitychange", refresh));

const count = (n: number) => (n ? `${n} uploaded` : "Nothing uploaded");
</script>

<template>
  <section v-if="serverDrafts.length" class="drafts container" aria-labelledby="drafts-title">
    <h1 id="drafts-title">Drafts</h1>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <ul>
      <li v-for="draft in serverDrafts" :key="draft.id">
        <span class="drafts__thumb">
          <img v-if="draft.photos[0]?.thumb_url" :src="draft.photos[0].thumb_url" alt="" />
          <AppIcon v-else name="image" :size="22" />
        </span>
        <div class="drafts__about">
          <p class="drafts__body">{{ draft.body || "No description" }}</p>
          <p class="muted">{{ day(draft.post_date) }} · {{ count(draft.photos.length) }}</p>
        </div>
        <div class="drafts__actions">
          <button
            class="button"
            type="button"
            :disabled="busy || sending.active"
            @click="open(draft.id)"
          >
            Resume
          </button>
          <button
            class="button button-danger"
            type="button"
            :disabled="busy || sending.active"
            @click="remove(draft.id)"
          >
            Delete
          </button>
        </div>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.drafts ul {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  margin: 0 0 var(--space-5);
  padding: 0;
  list-style: none;
}

.drafts li {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-3);
}

.drafts p {
  margin: 0;
}

.drafts__thumb {
  display: grid;
  flex: none;
  place-items: center;
  width: 56px;
  height: 56px;
  border-radius: var(--radius);
  background: var(--color-surface);
  color: var(--color-muted);
  overflow: hidden;
}

.drafts__thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

/* Wide enough that on a phone the buttons go underneath rather than squash it. */
.drafts__about {
  flex: 1 1 200px;
  min-width: 0;
}

.drafts__body {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.drafts__actions {
  display: flex;
  gap: var(--space-2);
}
</style>
