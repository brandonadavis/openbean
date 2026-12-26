<script setup lang="ts">
/** Covers the screen while something runs. Spins unless there's a `progress` (0–1) to show. */
defineProps<{ label: string; progress?: number }>();
</script>

<template>
  <div class="busy" role="status" :aria-label="label">
    <div
      class="busy__spinner"
      :class="{ 'busy__spinner--indeterminate': progress === undefined }"
      :style="progress === undefined ? {} : { '--progress': progress * 100 }"
    >
      <span v-if="progress !== undefined">{{ Math.round(progress * 100) }}%</span>
    </div>
  </div>
</template>

<style scoped>
.busy {
  position: fixed;
  inset: 0;
  display: grid;
  place-items: center;
  background: rgb(0 0 0 / 0.45);
  z-index: 100;
}

.busy__spinner {
  position: relative;
  width: 84px;
  height: 84px;
  border-radius: 50%;
  background: conic-gradient(var(--color-accent) calc(var(--progress) * 1%), rgb(255 255 255 / 0.3) 0);
  transition: background 0.1s linear;
}

.busy__spinner::before {
  content: "";
  position: absolute;
  inset: 8px;
  border-radius: 50%;
  background: var(--color-bg);
}

.busy__spinner span {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  font-weight: 600;
  font-size: 0.9rem;
}

.busy__spinner--indeterminate {
  background: conic-gradient(var(--color-accent), rgb(255 255 255 / 0.3));
  animation: busy-spin 0.8s linear infinite;
}

@keyframes busy-spin {
  to {
    transform: rotate(1turn);
  }
}
</style>
