<script setup lang="ts">
import { useRouter } from "vue-router";
import DraftList from "../components/DraftList.vue";
import PostEditor from "../components/PostEditor.vue";

const router = useRouter();
</script>

<template>
  <main>
    <DraftList />
    <PostEditor @saved="router.push('/posts')" />
  </main>
</template>
