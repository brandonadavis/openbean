import { onBeforeUnmount, onMounted, type Ref } from "vue";

/** Further than this, or faster, and letting go dismisses. */
const DISTANCE = 120;
const SPEED = 0.5; // px per ms

/**
 * Pull a bottom sheet down to dismiss it. Takes over only for a downward drag that starts
 * with the content at its top, so scrolling and swiping photos are left alone.
 */
export function useSheetDrag(
  sheet: Ref<HTMLElement | null>,
  scroller: Ref<HTMLElement | null>,
  opts: { enabled: () => boolean; dismiss: () => void },
) {
  let start: { x: number; y: number } | null = null;
  let last = { t: 0, y: 0 };
  let speed = 0;
  let dragging = false;

  const move = (y: number, transition = "none") => {
    const el = sheet.value;
    if (!el) return;
    el.style.transition = transition;
    el.style.transform = y ? `translateY(${y}px)` : "";
    el.style.setProperty("--backdrop", String(Math.max(0, 1 - y / el.offsetHeight)));
  };

  function onStart(event: TouchEvent) {
    start = null;
    if (event.touches.length !== 1 || !opts.enabled()) return;
    const target = event.target as HTMLElement;
    if (target.closest("textarea, input, video")) return;
    if (scroller.value?.contains(target) && scroller.value.scrollTop > 0) return;
    const [{ clientX: x, clientY: y }] = event.touches;
    start = { x, y };
    last = { t: event.timeStamp, y };
    speed = 0;
    dragging = false;
  }

  function onMove(event: TouchEvent) {
    if (!start) return;
    const [{ clientX: x, clientY: y }] = event.touches;
    const dy = y - start.y;
    if (!dragging) {
      // Decided on the very first move: once Safari has started a scroll of its own it
      // can't be taken back.
      if (event.touches.length > 1 || dy <= Math.abs(x - start.x) || !event.cancelable) {
        start = null;
        return;
      }
      dragging = true;
    }
    event.preventDefault();
    const elapsed = event.timeStamp - last.t;
    if (elapsed > 0) speed = (y - last.y) / elapsed;
    last = { t: event.timeStamp, y };
    move(Math.max(0, dy));
  }

  function onEnd(event: TouchEvent) {
    if (!start || !dragging) return;
    const dy = last.y - start.y;
    // A finger that stopped before lifting isn't a flick, however fast it was going.
    const flicked = speed > SPEED && dy > 24 && event.timeStamp - last.t < 80;
    start = null;
    dragging = false;
    if (event.type === "touchend" && (dy > DISTANCE || flicked)) {
      move(sheet.value?.offsetHeight ?? 0, "transform 200ms ease-out");
      opts.dismiss();
    } else {
      move(0, "transform 260ms cubic-bezier(0.32, 0.72, 0, 1)");
    }
  }

  // Not passive: preventDefault is what keeps the browser from scrolling as well.
  let bound: HTMLElement | null = null;
  onMounted(() => {
    bound = sheet.value;
    bound?.addEventListener("touchstart", onStart, { passive: true });
    bound?.addEventListener("touchmove", onMove, { passive: false });
    bound?.addEventListener("touchend", onEnd);
    bound?.addEventListener("touchcancel", onEnd);
  });
  onBeforeUnmount(() => {
    bound?.removeEventListener("touchstart", onStart);
    bound?.removeEventListener("touchmove", onMove);
    bound?.removeEventListener("touchend", onEnd);
    bound?.removeEventListener("touchcancel", onEnd);
  });
}
