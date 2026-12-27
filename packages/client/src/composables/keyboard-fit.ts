import { onBeforeUnmount, onMounted, type Ref } from "vue";

/** Less than this is a browser toolbar coming or going. */
const KEYBOARD = 120;

/**
 * Publishes the strip of screen the keyboard leaves, as --view-top and --view-height on the
 * sheet, and `data-keyboard` while it is up. iOS lays the keyboard over the page and pans
 * the page to show the field, so a sheet that kept its size would have its top pushed off
 * the screen, where the scroll lock leaves no way to reach it.
 */
export function useKeyboardFit(sheet: Ref<HTMLElement | null>) {
  const view = window.visualViewport;

  function fit() {
    const el = sheet.value;
    // Zoomed in, the visible part is small for another reason.
    if (!el || !view || view.scale > 1.01) return;
    const up = document.documentElement.clientHeight - view.height > KEYBOARD;
    el.toggleAttribute("data-keyboard", up);
    el.style.setProperty("--view-top", `${view.offsetTop}px`);
    el.style.setProperty("--view-height", `${view.height}px`);
  }

  onMounted(() => {
    view?.addEventListener("resize", fit);
    view?.addEventListener("scroll", fit);
  });
  onBeforeUnmount(() => {
    view?.removeEventListener("resize", fit);
    view?.removeEventListener("scroll", fit);
  });
}
