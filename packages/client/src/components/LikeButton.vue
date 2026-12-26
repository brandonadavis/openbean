<script setup lang="ts">
import { ref } from "vue";
import AppIcon from "./AppIcon.vue";

const props = withDefaults(
  defineProps<{ liked: boolean; count: number; noun: string; size?: number }>(),
  { size: 24 },
);
const emit = defineEmits<{ toggle: [] }>();

/** Set by the press, not by `liked`, so posts that arrive already liked sit still. */
const popping = ref(false);

function press() {
  popping.value = !props.liked;
  emit("toggle");
}
</script>

<template>
  <button
    class="button-bare action"
    type="button"
    :class="{ 'action--liked': liked }"
    :aria-pressed="liked"
    :aria-label="`${liked ? 'Unlike' : 'Like'} this ${noun}`"
    @click.stop="press"
  >
    <AppIcon
      name="heart"
      :class="{ 'heart--pop': popping }"
      :filled="liked"
      :size="size"
      @animationend="popping = false"
    />
    <span v-if="count">{{ count }}</span>
  </button>
</template>

<style scoped>
.heart--pop {
  animation: heart-pop 380ms cubic-bezier(0.2, 0.8, 0.3, 1);
}

@keyframes heart-pop {
  30% {
    transform: scale(0.8);
  }
  60% {
    transform: scale(1.25);
  }
}
</style>
