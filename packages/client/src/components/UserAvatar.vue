<script setup lang="ts">
withDefaults(defineProps<{ name: string; url: string | null; size?: number }>(), { size: 36 });
</script>

<template>
  <img v-if="url" class="avatar" :src="url" alt="" :width="size" :height="size" />
  <span
    v-else
    class="avatar avatar--blank"
    aria-hidden="true"
    :style="{ fontSize: `${size * 0.42}px`, height: `${size}px`, width: `${size}px` }"
  >
    {{ name.slice(0, 1) }}
  </span>
</template>

<style scoped>
.avatar {
  flex: none;
  border-radius: 50%;
  object-fit: cover;
}

.avatar--blank {
  display: grid;
  place-items: center;
  background: var(--color-accent-soft);
  color: var(--color-accent);
  font-weight: 600;
  line-height: 1;
  text-transform: uppercase;
}
</style>
