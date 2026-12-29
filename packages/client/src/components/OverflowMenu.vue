<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref } from "vue";
import AppIcon from "./AppIcon.vue";

/** A ⋯ button and its menu. Put `.menu-item` buttons in the slot. */
withDefaults(defineProps<{ label: string; size?: number }>(), { size: 22 });

/** Space kept between the menu and the edges of the screen. */
const MARGIN = 8;
const GAP = 4;

const root = ref<HTMLElement | null>(null);
const trigger = ref<HTMLButtonElement | null>(null);
const panel = ref<HTMLElement | null>(null);
const open = ref(false);
const place = ref({ left: "0px", top: "0px" });

/**
 * In the middle of the screen on a phone. Elsewhere under the button and level with its right
 * edge, or above it, and always on screen.
 */
function position() {
  if (!trigger.value || !panel.value) return;
  const button = trigger.value.getBoundingClientRect();
  // Not getBoundingClientRect: the menu is still scaled down by its entrance.
  const { offsetHeight: height, offsetWidth: width } = panel.value;
  // The part of the page in view, which the keyboard and pinch-zoom both shrink.
  const view = window.visualViewport;
  // The styles below decide which. Absolute is measured from the page, not the screen.
  if (view && getComputedStyle(panel.value).position === "absolute") {
    place.value = {
      left: `${view.pageLeft + (view.width - width) / 2}px`,
      top: `${view.pageTop + (view.height - height) / 2}px`,
    };
    return;
  }
  const x = view?.offsetLeft ?? 0;
  const y = view?.offsetTop ?? 0;
  const right = x + (view?.width ?? window.innerWidth) - MARGIN;
  const bottom = y + (view?.height ?? window.innerHeight) - MARGIN;

  const below = button.bottom + GAP;
  const top = below + height <= bottom ? below : button.top - GAP - height;
  const clamp = (at: number, min: number, max: number) => Math.max(min, Math.min(at, max));
  place.value = {
    left: `${clamp(button.right - width, x + MARGIN, right - width)}px`,
    top: `${clamp(top, y + MARGIN, bottom - height)}px`,
  };
}

async function show() {
  open.value = true;
  await nextTick();
  // The top layer, where nothing it's inside of can clip it. Browsers without popovers
  // make do with position: fixed.
  panel.value?.showPopover?.();
  position();
  document.addEventListener("pointerdown", onOutside, true);
  document.addEventListener("keydown", onKey, true);
  // It doesn't follow its button, so it goes when that moves.
  document.addEventListener("scroll", close, true);
  window.addEventListener("resize", close);
}

function close() {
  open.value = false;
  document.removeEventListener("pointerdown", onOutside, true);
  document.removeEventListener("keydown", onKey, true);
  document.removeEventListener("scroll", close, true);
  window.removeEventListener("resize", close);
}

function onOutside(event: Event) {
  if (!root.value?.contains(event.target as Node)) close();
}

function onKey(event: KeyboardEvent) {
  if (event.key !== "Escape") return;
  // Handled here, so it doesn't also dismiss the dialog the menu is in.
  event.preventDefault();
  event.stopPropagation();
  close();
  trigger.value?.focus();
}

onBeforeUnmount(close);
</script>

<template>
  <div ref="root" class="menu">
    <button
      ref="trigger"
      class="icon-button"
      type="button"
      :aria-label="label"
      :aria-expanded="open"
      @click="open ? close() : show()"
    >
      <AppIcon name="more" :size="size" />
    </button>
    <div v-if="open" ref="panel" class="menu__panel" popover="manual" :style="place" @click="close">
      <slot />
    </div>
  </div>
</template>

<style scoped>
.menu__panel {
  position: fixed;
  /* Undoes the browser's own centring of a popover; left and top are set inline. */
  inset: auto;
  margin: 0;
  z-index: 3;
  min-width: 11em;
  padding: var(--space-1);
  border: var(--border);
  border-radius: var(--radius);
  background: var(--color-raised);
  color: var(--color-text);
  font-size: var(--font-size);
  box-shadow: var(--shadow);
  animation: menu-in 140ms ease-out;
}

/* Every popover gets a fixed, full-screen backdrop, see-through or not, and iOS colours in
   the strip beside the Dynamic Island for one. See PageDimmer. */
.menu__panel::backdrop {
  display: none;
}

/* Absolute, not fixed, for the same reason. Only in the top layer, where that's measured from
   the page rather than from whatever the menu is inside of. */
@media (max-width: 959px) {
  .menu__panel:popover-open {
    position: absolute;
    width: 80%;
  }
}

@keyframes menu-in {
  from {
    opacity: 0;
    transform: scale(0.94);
  }
}
</style>
