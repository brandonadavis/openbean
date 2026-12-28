<script setup lang="ts">
import { nextTick, onMounted, ref } from "vue";
import AppIcon from "../components/AppIcon.vue";
import PageDimmer from "../components/PageDimmer.vue";
import PostModal from "../components/PostModal.vue";
import { SHEET_MS, useOpenPost } from "../composables/open-post.ts";
import { useInfiniteScroll } from "../composables/viewport.ts";
import { monthLabel } from "../format.ts";
import type { IconName } from "../icons.ts";
import { calendar, getPost, loadMonth, refreshCalendar } from "../stores/posts.ts";

const { close, open, openId } = useOpenPost("/calendar");
const sentinel = ref<HTMLElement | null>(null);

const WEEKDAYS = ["S", "M", "T", "W", "T", "F", "S"];

/** The squares of one "YYYY-MM". */
function cells(month: string) {
  const first = new Date(`${month}-01T00:00:00`);
  const count = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  return Array.from({ length: count }, (_, i) => {
    const date = `${month}-${String(i + 1).padStart(2, "0")}`;
    const id = calendar.byDate.get(date);
    const photo = id === undefined ? undefined : getPost(id)?.photos[0];
    return {
      date,
      // What to draw on the square: a play mark on a video, or a stand-in for no picture.
      icon: (photo?.type === "video" ? "play" : photo ? "image" : "quote") as IconName,
      id,
      n: i + 1,
      // Only the 1st is placed; it carries the month's weekday offset and the rest flow after.
      start: i === 0 ? first.getDay() + 1 : undefined,
      url: photo?.thumb_url,
    };
  });
}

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

useInfiniteScroll(sentinel, fill);
// Every arrival re-reads the months already loaded; only a first visit has to page.
onMounted(() => (calendar.months.length === 0 ? fill() : refreshCalendar()));
</script>

<template>
  <main>
    <section v-for="month in calendar.months" :key="month" class="month">
      <header class="month__head">
        <h2 class="month__name">{{ monthLabel(month) }}</h2>
        <div class="month__weekdays" aria-hidden="true">
          <span v-for="(w, i) in WEEKDAYS" :key="i">{{ w }}</span>
        </div>
      </header>
      <div class="month__grid">
        <button
          v-for="cell in cells(month)"
          :key="cell.date"
          type="button"
          class="day"
          :class="{ 'day--post': cell.id !== undefined }"
          :style="{
            backgroundImage: cell.url ? `url(${cell.url})` : undefined,
            gridColumnStart: cell.start,
          }"
          :disabled="cell.id === undefined"
          @click="cell.id !== undefined && open(cell.id)"
        >
          <span class="day__n">{{ cell.n }}</span>
          <AppIcon
            v-if="cell.id !== undefined && (!cell.url || cell.icon === 'play')"
            :name="cell.icon"
            :filled="cell.icon !== 'image'"
            :size="20"
            class="day__mark"
          />
        </button>
      </div>
    </section>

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

<style scoped>
.month {
  padding-bottom: var(--space-5);
}

/* Sticky rather than fixed: same pinned label, but each month hands off to the next
   on its own as it scrolls past, with no scroll listener to track which is in view. */
.month__head {
  position: sticky;
  /* Zero in a tab; in the installed app the status bar is over the page, and a header
     pinned to 0 would slide underneath it. */
  top: var(--safe-top);
  z-index: 1;
  background: var(--color-bg);
  padding: var(--space-3) var(--space-2) var(--space-2);
}

.month__name {
  margin: 0 0 var(--space-2);
  font-size: var(--font-size-lg);
}

.month__weekdays,
.month__grid {
  display: grid;
  grid-template-columns: repeat(7, 1fr);
  gap: 2px;
}

.month__weekdays {
  color: var(--color-muted);
  font-size: var(--font-size-sm);
  text-align: center;
}

.month__grid {
  padding: 0 var(--space-2);
}

.day {
  position: relative;
  aspect-ratio: 1;
  display: flex;
  border: 0;
  border-radius: var(--radius);
  background: var(--color-surface) center / cover no-repeat;
  padding: var(--space-1);
  color: var(--color-muted);
  font-size: var(--font-size-sm);
}

.day:disabled {
  cursor: default;
}

/* The grid gap is thinner than the focus ring, so lift the ring over its neighbours. */
.day:focus-visible {
  z-index: 1;
}

/* A post with no photo still covers its square. */
.day--post {
  background-color: var(--color-accent-soft);
  color: var(--color-text);
  transition: transform 180ms ease-out;
}

.day--post:active {
  transform: scale(0.95);
}

/* White over a photo, whatever the theme. */
.day[style*="url"] {
  color: #fff;
}

.day[style*="url"] .day__n {
  text-shadow: 0 1px 2px rgb(0 0 0 / 0.6);
}

.day__mark {
  position: absolute;
  inset: 0;
  margin: auto;
  opacity: 0.8;
}

.day[style*="url"] .day__mark {
  filter: drop-shadow(0 1px 2px rgb(0 0 0 / 0.5));
}
</style>
