import { registerSW } from "virtual:pwa-register";
import { createApp } from "vue";
import App from "./App.vue";
import { router } from "./router.ts";
import { refreshCalendar, refreshFeed } from "./stores/posts.ts";
import "./style.css";

// An installed PWA is restored from a frozen state instead of navigating, so the
// browser's own update check (navigation-triggered, 24h-throttled) almost never
// fires on mobile. Ask explicitly whenever the app comes back to the foreground;
// registerType: "autoUpdate" handles the reload once an update is found.
registerSW({
  immediate: true,
  onRegisteredSW(_url, registration) {
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") registration?.update();
    });
  },
});

/**
 * A restored PWA never re-navigates, so `onMounted(refreshFeed)` fires once and the app
 * would then show yesterday's feed until it is relaunched.
 *
 * Only after a long absence: refreshFeed() replaces the feed with page one, and doing
 * that on a ten-second app switch would throw away a deep scroll for nothing.
 */
const STALE_AFTER = 30 * 60_000;
let hiddenAt = 0;
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") hiddenAt = Date.now();
  else if (Date.now() - hiddenAt > STALE_AFTER) {
    refreshFeed();
    refreshCalendar();
  }
});

createApp(App).use(router).mount("#app");
