import { onBeforeUnmount, onMounted, type Ref } from "vue";

/** Further than this, or faster, and letting go dismisses. */
const DISTANCE = 120;
const SPEED = 0.3; // px per ms
/** Speed is taken over at least this many ms: neighbouring touches are too close to go by. */
const WINDOW = 100;

/** Its opening slope is 2, which is what `settle` counts on to match the finger's speed. */
const GLIDE = "cubic-bezier(0.3, 0.6, 0.4, 1)";

/**
 * Pull a bottom sheet down to dismiss it. Takes over only for a downward drag that starts
 * with the content at its top, so scrolling and swiping photos are left alone. `dismissed`
 * is called once the sheet is off the screen, and not before: closing it any sooner can
 * take it off the page partway down.
 */
export function useSheetDrag(
  sheet: Ref<HTMLElement | null>,
  scroller: Ref<HTMLElement | null>,
  dimmer: Ref<HTMLElement | null>,
  opts: { enabled: () => boolean; dismissed: () => void },
) {
  let start: { x: number; y: number } | null = null;
  let trail: { t: number; y: number }[] = [];
  let speed = 0;
  let dragging = false;
  let leaving = false;

  /** Puts the sheet `y` down the screen, over `ms`. The dimmer keeps pace. */
  const move = (y: number, ms = 0) => {
    const el = sheet.value;
    if (!el) return;
    el.style.transition = ms ? `transform ${ms}ms ${GLIDE}` : "none";
    el.style.transform = y ? `translateY(${y}px)` : "";
    dimmer.value?.style.setProperty("--settle", `${ms}ms`);
    const dim = Math.max(0, 1 - y / el.offsetHeight);
    dimmer.value?.style.setProperty("--backdrop", String(dim));
  };

  /**
   * For Reduce Motion: goes from where it was let go, as iOS does in place of a slide.
   * Script animations, because style.css cuts every CSS one to nothing under that setting.
   */
  const fade = (el: HTMLElement) =>
    Promise.allSettled(
      [el, dimmer.value].map(
        (target) =>
          target?.animate({ opacity: 0 }, { duration: 200, easing: "ease-out", fill: "forwards" })
            .finished,
      ),
    );

  /** Carries on down from where the finger let go, at the speed it was going. */
  async function leave(from: number) {
    const el = sheet.value;
    if (!el) return;
    leaving = true;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
      await fade(el);
      opts.dismissed();
      return;
    }
    const left = el.offsetHeight - from;
    move(el.offsetHeight, Math.min(Math.max((2 * left) / Math.max(speed, 0.1), 260), 400));
    // Waits for the animation itself rather than a timer, which a busy phone can let run
    // out before the first frame is drawn.
    await Promise.allSettled(el.getAnimations().map((animation) => animation.finished));
    opts.dismissed();
  }

  function onStart(event: TouchEvent) {
    start = null;
    if (leaving || event.touches.length !== 1 || !opts.enabled()) return;
    const target = event.target as HTMLElement;
    if (target.closest("textarea, input, video")) return;
    if (scroller.value?.contains(target) && scroller.value.scrollTop > 0) return;
    const [{ clientX: x, clientY: y }] = event.touches;
    start = { x, y };
    trail = [{ t: event.timeStamp, y }];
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
    trail.push({ t: event.timeStamp, y });
    move(Math.max(0, dy));
  }

  function onEnd(event: TouchEvent) {
    if (!start || !dragging) return;
    const last = trail[trail.length - 1];
    const dy = last.y - start.y;
    // Up to now, not to the last move: a finger that stopped before lifting isn't a flick.
    const first = trail.findLast(({ t }) => event.timeStamp - t >= WINDOW) ?? trail[0];
    speed = (last.y - first.y) / Math.max(event.timeStamp - first.t, 1);
    const flicked = speed > SPEED && dy > 24;
    start = null;
    dragging = false;
    if (event.type === "touchend" && (dy > DISTANCE || flicked)) {
      leave(Math.max(0, dy));
    } else {
      move(0, 260);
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
