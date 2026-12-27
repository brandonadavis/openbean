import { onBeforeUnmount, onMounted, type Ref } from "vue";

/** Whether anything from `target` up to the dialog has content to scroll along this axis. */
function scrolls(target: Element, dialog: Element, vertical: boolean) {
  for (let el: Element | null = target; el && el !== dialog; el = el.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(el);
    const overflow = vertical ? overflowY : overflowX;
    const spare = vertical ? el.scrollHeight - el.clientHeight : el.scrollWidth - el.clientWidth;
    if (spare > 0 && (overflow === "auto" || overflow === "scroll")) return true;
  }
  return false;
}

/**
 * Freezes the page behind a modal for as long as the calling component is mounted.
 *
 * On the root element, not <body>: `overflow: hidden` on the body alone leaves the
 * document itself scrollable, which is the whole reason the "pin the body with
 * position: fixed" trick exists. That trick is worse here — taking the body out of flow
 * collapses the document to viewport height, and the scroll offset can no longer be
 * restored on the way out because for a frame there is nothing left to scroll.
 *
 * Hiding the root's overflow keeps the document its real height and keeps the scroll
 * position, so there is nothing to save and hand back. It needs a modern iOS to hold on
 * touch, but the modal is a <dialog> sized in dvh, so this app already asks for 15.4+.
 *
 * That isn't enough with the iOS keyboard up, when the page can be panned whatever its
 * overflow. `overscroll-behavior` only stops a swipe that starts on something scrollable,
 * which the sheet's header and comment box aren't, so those swipes are cancelled here.
 */
export function useScrollLock(dialog: Ref<HTMLElement | null>) {
  let start: { x: number; y: number } | null = null;
  let blocked = false;

  function onStart(event: TouchEvent) {
    const [{ clientX: x, clientY: y }] = event.touches;
    // Two fingers are a pinch, and a video's own controls need their drags.
    const exempt = event.touches.length > 1 || (event.target as Element).closest("video");
    start = exempt ? null : { x, y };
    blocked = false;
  }

  function onMove(event: TouchEvent) {
    if (start && dialog.value) {
      // Settled by the first move, as the browser does.
      const [{ clientX: x, clientY: y }] = event.touches;
      const vertical = Math.abs(y - start.y) >= Math.abs(x - start.x);
      blocked = !scrolls(event.target as Element, dialog.value, vertical);
      start = null;
    }
    if (blocked && event.cancelable) event.preventDefault();
  }

  const set = (overflow: string) => {
    for (const el of [document.documentElement, document.body]) el.style.overflow = overflow;
  };
  const root = document.documentElement;
  onMounted(() => {
    // Swaps the gutter reserved for a classic scrollbar for padding of the same width: a
    // dialog's backdrop doesn't reach over a gutter, and left a bright strip beside it.
    root.style.paddingRight = `${window.innerWidth - root.getBoundingClientRect().width}px`;
    root.style.scrollbarGutter = "auto";
    set("hidden");
    // Goes with the dialog, so there's no removing them. Not passive, to be able to cancel.
    dialog.value?.addEventListener("touchstart", onStart, { passive: true });
    dialog.value?.addEventListener("touchmove", onMove, { passive: false });
  });
  onBeforeUnmount(() => {
    root.style.paddingRight = "";
    root.style.scrollbarGutter = "";
    set("");
  });
}
