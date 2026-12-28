<script setup lang="ts">
import { dimmer } from "../composables/page-dimmer.ts";

/**
 * Dims the page behind PostModal, in place of the dialog's own ::backdrop.
 *
 * iOS fills the strip beside the Dynamic Island with a solid colour whenever something fixed
 * or sticky, a ::backdrop included, meets the top of the viewport. This is laid over the
 * whole document instead, and scrolls with it, so the strip stays see-through and dims too.
 * It can't go inside the dialog, which is itself fixed.
 */
defineProps<{ open: boolean }>();
</script>

<template>
  <Teleport to="body">
    <Transition name="dimmer">
      <div v-if="open" ref="dimmer" class="dimmer" aria-hidden="true" />
    </Transition>
  </Teleport>
</template>

<style scoped>
/* Measured from <html>, which style.css makes at least a screen tall meanwhile. */
.dimmer {
  position: absolute;
  inset: 0;
  /* Over the nav. */
  z-index: 3;
  background: rgb(0 0 0 / 0.45);
  /* 1 is fully dimmed. useSheetDrag lowers it as the sheet is pulled down. */
  opacity: var(--backdrop, 1);
  transition:
    opacity var(--settle, 0s) ease-out,
    background-color 0s 300ms;
}

/* The iOS keyboard is see-through round its edges and its floating button, so while it's
   up there is only the sheet's own colour behind it. */
@media (max-width: 959px) and (pointer: coarse) {
  :global(body:has(dialog textarea:focus) > .dimmer) {
    background: var(--color-bg);
    transition-delay: 0s;
  }
}

/* In step with the sheet's own, in PostModal. */
.dimmer-enter-active {
  transition: opacity 340ms ease-out;
}

.dimmer-leave-active {
  transition: opacity 220ms ease-in;
}

.dimmer-enter-from,
.dimmer-leave-to {
  opacity: 0;
}

@media (min-width: 960px) {
  .dimmer-enter-active {
    transition-duration: 220ms;
  }

  .dimmer-leave-active {
    transition-duration: 160ms;
  }
}
</style>
