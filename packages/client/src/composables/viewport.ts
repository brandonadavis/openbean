import { computed, nextTick, onBeforeUnmount, type Ref, ref, type WatchSource, watch } from "vue";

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
  /** Reports where the element is now, even if that hasn't changed. */
  return () => {
    if (!el.value) return;
    observer.unobserve(el.value);
    observer.observe(el.value);
  };
}

/**
 * Calls `onIntersect` whenever the sentinel element scrolls into view, and again if it is
 * still there once `loaded` changes. An observer only reports changes, so a reader who gets
 * to the new bottom in the same frame a page lands would otherwise be stuck there. A load
 * that fails must leave `loaded` alone, or it would be retried forever.
 */
export function useInfiniteScroll(
  sentinel: Ref<HTMLElement | null>,
  onIntersect: () => void,
  loaded: WatchSource,
) {
  const recheck = observe(sentinel, "400px", (hit) => {
    if (hit) onIntersect();
  });
  watch(loaded, recheck, { flush: "post" });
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

/** Shared by every card, rather than a listener each. */
const pageWidth = ref(window.innerWidth);
window.addEventListener("resize", () => {
  pageWidth.value = window.innerWidth;
});

/**
 * The height to hold open for `el` while it is five viewports or more away, or null while its
 * contents should be rendered. A long feed then costs one element per post scrolled past
 * instead of dozens, and nothing on screen moves as they come and go.
 *
 * The height only holds for the width it was measured at, so a rotation renders everything
 * once more to measure it again.
 */
export function useHeldHeight(el: Ref<HTMLElement | null>) {
  /** Null until the observer has first said, which counts as a change even for "far". */
  const near = ref<boolean | null>(null);
  const measured = ref<{ height: number; width: number } | null>(null);
  observe(el, "500% 0px", (hit) => {
    near.value = hit;
  });
  const held = computed(() =>
    near.value === false && measured.value?.width === pageWidth.value
      ? measured.value.height
      : null,
  );
  watch([near, pageWidth], async () => {
    if (near.value !== false || held.value !== null) return;
    // Every card measures after the same render and only then changes anything, so a page
    // of them costs one layout.
    await nextTick();
    if (near.value !== false || !el.value) return;
    measured.value = {
      height: el.value.getBoundingClientRect().height,
      width: pageWidth.value,
    };
  });
  // Nearby, the contents may change size, so what was measured before no longer counts.
  watch(near, (now) => {
    if (now) measured.value = null;
  });
  return held;
}
