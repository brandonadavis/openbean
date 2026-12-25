<script setup lang="ts">
import { computed } from "vue";
import { useRoute } from "vue-router";

const route = useRoute();
const invite = computed(() => route.query.invite);

/** Keyed by the codes routes/auth.ts redirects back with. */
const ERRORS: Record<string, string> = {
  account_disabled: "This account has been disabled. Ask an admin if you think that's a mistake.",
  cancelled: "Sign-in was cancelled.",
  expired: "That took too long. Please try again.",
  invite_invalid:
    "That invite link has expired or was already used. Try signing in, or ask for a new one.",
  invite_required:
    "That Google account isn't a member yet. Use the one you were invited with, or ask an admin for an invite link.",
  unavailable: "Sign-in isn't working right now. Please try again in a few minutes.",
};
const error = computed(() => ERRORS[String(route.query.error)]);

const loginUrl = computed(() =>
  invite.value
    ? `/api/auth/google/login?invite=${encodeURIComponent(String(invite.value))}`
    : "/api/auth/google/login",
);
</script>

<template>
  <main class="login">
    <h1>Open Album</h1>
    <p class="muted">A private photo feed for the family.</p>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <a class="button button-primary login__button" :href="loginUrl">Sign in with Google</a>
  </main>
</template>

<style scoped>
.login {
  padding: 15vh var(--space-4) 0;
  text-align: center;
}

.login__button {
  margin-top: var(--space-5);
  text-decoration: none;
}
</style>
