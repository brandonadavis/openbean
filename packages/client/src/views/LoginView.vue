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
    <img class="login__mark" src="/icon.svg" alt="" width="88" height="88" />
    <h1>openbean</h1>
    <p class="muted">A private photo feed for the family.</p>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <a class="button button-primary login__button" :href="loginUrl">Sign in with Google</a>
  </main>
</template>

<style scoped>
.login {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  min-height: 80dvh;
  padding: 0 var(--space-5);
  text-align: center;
}

.login p {
  margin: 0;
  max-width: 34ch;
}

.login h1 {
  margin: var(--space-4) 0 var(--space-1);
  font-size: 1.75rem;
  letter-spacing: -0.02em;
}

.login .muted {
  font-size: var(--font-size);
}

.login .error {
  margin-top: var(--space-4);
}

.login__mark {
  border-radius: 22px;
  box-shadow: var(--shadow);
}

.login__button {
  margin-top: var(--space-5);
  padding: 0 var(--space-5);
  text-decoration: none;
}
</style>
