import { computed, watch } from "vue";
import { useRoute, useRouter } from "vue-router";

/** How long PostModal's enter and leave take. Keep in step with its CSS and PageDimmer's. */
export const SHEET_MS = { enter: 340, leave: 220 };

/** The post open over a list, whose route carries it as an optional :id. */
export function useOpenPost(list: "/posts" | "/calendar") {
  const route = useRoute();
  const router = useRouter();
  const openId = computed(() => (route.params.id ? Number(route.params.id) : null));

  let closing = false;
  watch(openId, () => {
    closing = false;
  });

  const open = (id: number) => router.push({ path: `${list}/${id}`, query: route.query });

  /**
   * Goes back to the list rather than on to a new copy of it, or the browser's Back button
   * would open the post again. A post opened from a link has no list behind it to go to.
   */
  function close() {
    if (closing || !openId.value) return;
    closing = true;
    const to = router.resolve({ path: list, query: route.query }).fullPath;
    if (window.history.state?.back === to) router.back();
    else router.replace(to);
  }

  return { close, open, openId };
}
