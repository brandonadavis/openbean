import type { User } from "@openbean/shared";
import { computed, ref, watch } from "vue";
import { ApiError, api } from "../api.ts";

const STORAGE_KEY = "openbean.user";

function rememberedUser(): User | null {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null");
  } catch {
    return null;
  }
}

/**
 * null = signed out. Views assign to it directly after PATCH /users/me.
 *
 * Starts as whoever was signed in last time, so a launch can draw the app before the
 * server has answered. It only decides what to draw; the server checks the session cookie
 * on every request.
 */
export const currentUser = ref<User | null>(rememberedUser());
export const isAdmin = computed(() => currentUser.value?.role === "admin");

watch(
  currentUser,
  (user) => {
    try {
      if (user) localStorage.setItem(STORAGE_KEY, JSON.stringify(user));
      else localStorage.removeItem(STORAGE_KEY);
    } catch {
      // No storage: the next launch waits for the server.
    }
  },
  { flush: "sync" },
);

const checked = api
  .get<User>("/auth/me")
  .then((user) => {
    currentUser.value = user;
  })
  .catch((err) => {
    // Being offline isn't being signed out.
    if (err instanceof ApiError && err.status === 401) currentUser.value = null;
  });

/** The router guard awaits this, otherwise the first navigation is decided before we know
 *  whether anyone is signed in. A remembered user is answer enough; if `checked` finds
 *  their session is over, the router sends them to the login page then. */
export const sessionReady = currentUser.value ? Promise.resolve() : checked;

export async function logout() {
  await api.post("/auth/logout");
  currentUser.value = null;
}
