import { computed, watch } from "vue";
import { type CachedPost, refreshMedia } from "../stores/posts.ts";

/**
 * Immich takes a few seconds over a photo and minutes over a long video, so a post that
 * has just gone up fills itself in. Gives up after a couple of minutes on screen; the
 * next visit to the feed picks it up from there.
 */
export function usePendingMedia(post: () => CachedPost | undefined, active: () => boolean) {
  const waitingFor = computed(() => {
    const shown = post();
    return active() && shown?.photos.some((photo) => !photo.ready) ? shown.id : null;
  });
  watch(
    waitingFor,
    (id, _, onCleanup) => {
      if (id === null) return;
      let polls = 0;
      const timer = setInterval(() => {
        const shown = post();
        if (++polls > 30 || !shown) clearInterval(timer);
        else refreshMedia(shown).catch(() => {});
      }, 4000);
      onCleanup(() => clearInterval(timer));
    },
    { immediate: true },
  );
}
