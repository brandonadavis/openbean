import { onBeforeUnmount, onMounted } from "vue";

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
 */
export function useScrollLock() {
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
  });
  onBeforeUnmount(() => {
    root.style.paddingRight = "";
    root.style.scrollbarGutter = "";
    set("");
  });
}
