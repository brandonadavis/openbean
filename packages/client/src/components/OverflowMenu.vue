<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref } from "vue";
import AppIcon from "./AppIcon.vue";

/** A ⋯ button and its menu. Put `.menu-item` buttons in the slot. */
withDefaults(defineProps<{ label: string; size?: number }>(), { size: 22 });

const root = ref<HTMLDetailsElement | null>(null);
const panel = ref<HTMLElement | null>(null);
/** Opens upwards where there's no room below: the last comment, right above the composer. */
const up = ref(false);

function close() {
  if (root.value) root.value.open = false;
}

async function onToggle() {
  up.value = false;
  if (!root.value?.open) return;
  await nextTick();
  const limit = root.value.closest("[data-scroller]")?.getBoundingClientRect().bottom;
  const bottom = panel.value?.getBoundingClientRect().bottom ?? 0;
  up.value = bottom > Math.min(limit ?? Number.POSITIVE_INFINITY, window.innerHeight);
}

function onEscape(event: KeyboardEvent) {
  if (!root.value?.open) return;
  // Handled here, so it doesn't also dismiss the dialog the menu is in.
  event.preventDefault();
  event.stopPropagation();
  close();
  root.value.querySelector("summary")?.focus();
}

function closeOutside(event: MouseEvent) {
  if (!root.value?.contains(event.target as Node)) close();
}
onMounted(() => document.addEventListener("click", closeOutside));
onBeforeUnmount(() => document.removeEventListener("click", closeOutside));
</script>

<template>
  <details ref="root" class="menu" @toggle="onToggle" @keydown.esc="onEscape">
    <summary class="icon-button" :aria-label="label">
      <AppIcon name="more" :size="size" />
    </summary>
    <div ref="panel" class="menu__panel" :class="{ 'menu__panel--up': up }" @click="close">
      <slot />
    </div>
  </details>
</template>

<style scoped>
.menu {
  position: relative;
}

.menu > summary {
  list-style: none;
}

.menu > summary::-webkit-details-marker {
  display: none;
}

.menu__panel {
  position: absolute;
  top: calc(100% + var(--space-1));
  right: 0;
  z-index: 3;
  display: flex;
  flex-direction: column;
  min-width: 10em;
  padding: var(--space-1);
  border: var(--border);
  border-radius: var(--radius);
  background: var(--color-raised);
  box-shadow: var(--shadow);
  transform-origin: top right;
  animation: menu-in 140ms ease-out;
}

.menu__panel--up {
  top: auto;
  bottom: calc(100% + var(--space-1));
  transform-origin: bottom right;
}

@keyframes menu-in {
  from {
    opacity: 0;
    transform: scale(0.94);
  }
}
</style>
