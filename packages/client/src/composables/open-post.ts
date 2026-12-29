import { computed, watch } from "vue";
import { type RouteLocationRaw, type Router, useRoute, useRouter } from "vue-router";

/** How long PostModal's enter and leave take. Keep in step with its CSS and PageDimmer's. */
export const SHEET_MS = { enter: 340, leave: 220 };

/**
 * Leaves for the page this one was opened from: back to it if that's where the reader came
 * from, rather than on to a new copy of it, or the browser's Back button would return here.
 * A page opened from a link has nothing behind it to go back to.
 */
export function backTo(router: Router, page: RouteLocationRaw) {
  const to = router.resolve(page).fullPath;
  if (window.history.state?.back === to) router.back();
  else router.replace(to);
}

/** The post open over a list, whose route carries it as an optional :id. */
export function useOpenPost(list: "/posts" | "/calendar" | "/activity") {
  const route = useRoute();
  const router = useRouter();
  const openId = computed(() => (route.params.id ? Number(route.params.id) : null));

  let closing = false;
  watch(openId, () => {
    closing = false;
  });

  const open = (id: number) => router.push({ path: `${list}/${id}`, query: route.query });

  function close() {
    if (closing || !openId.value) return;
    closing = true;
    backTo(router, { path: list, query: route.query });
  }

  return { close, open, openId };
}
