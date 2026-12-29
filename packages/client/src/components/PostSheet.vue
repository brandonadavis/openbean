<script setup lang="ts">
import { SHEET_MS } from "../composables/open-post.ts";
import PageDimmer from "./PageDimmer.vue";
import PostModal from "./PostModal.vue";

/** The post open over a list, if any, with everything that moves in and out along with it. */
defineProps<{ postId: number | null }>();
defineEmits<{ close: [] }>();
</script>

<template>
  <PageDimmer :open="!!postId" />
  <Transition name="sheet" :duration="SHEET_MS">
    <PostModal v-if="postId" :post-id="postId" @close="$emit('close')" />
  </Transition>
</template>
