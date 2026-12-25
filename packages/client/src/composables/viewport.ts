import { onBeforeUnmount, type Ref, ref, watch } from "vue";

/** Observe a (possibly `v-if`'d) element and report whether it is intersecting. */
function observe(
  el: Ref<HTMLElement | null>,
  rootMargin: string,
  onChange: (hit: boolean) => void,
) {
  // Entries arrive oldest-first and a single callback can carry several for the same
  // element — a backgrounded tab delivers the whole queue at once on resume. Only the
  // last one is the current state; `some()` would take a stale "entering" over the
  // "left the window" that followed it and pin the card loaded forever.
  const observer = new IntersectionObserver(
    (entries) => onChange(entries[entries.length - 1].isIntersecting),
    { rootMargin },
  );
  watch(
    el,
    (to, previous) => {
      if (previous) observer.unobserve(previous);
      if (to) observer.observe(to);
    },
    { immediate: true },
  );
  onBeforeUnmount(() => observer.disconnect());
}

/** Calls `onIntersect` whenever the sentinel element scrolls into view. */
export function useInfiniteScroll(sentinel: Ref<HTMLElement | null>, onIntersect: () => void) {
  observe(sentinel, "400px", (hit) => {
    if (hit) onIntersect();
  });
}

/**
 * Whether `el` is within three viewports of the visible area, released again when it
 * isn't. Gates photo loading, so what the feed holds is bounded by the window rather
 * than by how far you've scrolled: every image that has ever come near the viewport is
 * easily hundreds of MB of decoded bitmaps, which trips iOS's "webpage was reloaded
 * because it was using significant memory" tab kill in the standalone-PWA context.
 *
 * Dropping the src frees the decode; the card keeps its thumbnail background meanwhile.
 * Scrolling back is a cache hit, not a refetch — photo URLs never change and are
 * served immutable precisely so the browser can keep them.
 */
export const useLoadNear = (el: Ref<HTMLElement | null>) => useVisible(el, "200% 0px");

/** Whether any of `el` is on screen, or within `margin` of it. */
export function useVisible(el: Ref<HTMLElement | null>, margin = "0px") {
  const visible = ref(false);
  observe(el, margin, (hit) => {
    visible.value = hit;
  });
  return visible;
}
