import { shallowRef } from "vue";

/** PageDimmer's element while a sheet is up, for useSheetDrag to lighten. */
export const dimmer = shallowRef<HTMLElement | null>(null);
