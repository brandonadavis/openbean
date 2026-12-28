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

  /** iOS scrolled the field into view before the sheet shrank, which can hide it again. */
  function resize() {
    fit();
    const field = document.activeElement;
    if (!sheet.value?.hasAttribute("data-keyboard") || !field?.matches("textarea, input")) return;
    if (sheet.value.contains(field)) field.scrollIntoView({ block: "nearest" });
  }

  onMounted(() => {
    view?.addEventListener("resize", resize);
    view?.addEventListener("scroll", fit);
  });
  onBeforeUnmount(() => {
    view?.removeEventListener("resize", resize);
    view?.removeEventListener("scroll", fit);
  });
}
