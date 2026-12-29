<script setup lang="ts">
import { nextTick, onMounted, ref } from "vue";
import CalendarMonth from "../components/CalendarMonth.vue";
import PageDimmer from "../components/PageDimmer.vue";
import PostModal from "../components/PostModal.vue";
import { SHEET_MS, useOpenPost } from "../composables/open-post.ts";
import { useInfiniteScroll } from "../composables/viewport.ts";
import { calendar, loadMonth, refreshCalendar } from "../stores/posts.ts";

const { close, open, openId } = useOpenPost("/calendar");
const sentinel = ref<HTMLElement | null>(null);

/** Keep loading until a full screen of months sits below the view. The observer only
 *  fires when the sentinel *changes* state, so one wake-up has to cover the whole gap. */
async function fill() {
  const before = calendar.months.length;
  await loadMonth();
  if (calendar.months.length === before) return;
  await nextTick();
  const mark = sentinel.value;
  if (!mark) return;
  // How much loaded content sits below the fold; stop once that's a screenful.
  const below = mark.getBoundingClientRect().top - window.innerHeight;
  if (below < window.innerHeight) fill();
}

useInfiniteScroll(sentinel, fill, () => calendar.months.length);
// Every arrival re-reads the months already loaded; only a first visit has to page.
onMounted(() => (calendar.months.length === 0 ? fill() : refreshCalendar()));
</script>

<template>
  <main>
    <CalendarMonth
      v-for="month in calendar.months"
      :key="month"
      :month="month"
      @open="open"
    />

    <p v-if="calendar.error" class="status error">
      {{ calendar.error }}
      <button class="button" type="button" @click="fill">Retry</button>
    </p>
    <!-- Scrolling down past this loads the next month back. -->
    <div v-else-if="!calendar.done" ref="sentinel" class="status">
      {{ calendar.loading ? "Loading…" : "" }}
    </div>
    <p v-else class="status">That's everything.</p>

    <PageDimmer :open="!!openId" />
    <Transition name="sheet" :duration="SHEET_MS">
      <PostModal v-if="openId" :post-id="openId" @close="close" />
    </Transition>
  </main>
</template>
