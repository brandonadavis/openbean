import type { Invite, User } from "@openbean/shared";
import { reactive } from "vue";
import { api } from "../api.ts";
import { isAdmin } from "./session.ts";

export type InviteRow = Invite & { redeemed_by_name: string | null };

/** Outlives the view, so revisiting Settings paints the rows it already had. */
export const settings = reactive({
  error: "",
  invites: [] as InviteRow[],
  users: [] as User[],
});

/** Refetches in the background — what's on screen stays until the new rows land. */
export async function loadSettings() {
  if (!isAdmin.value) return;
  try {
    const [users, invites] = await Promise.all([
      api.get<User[]>("/users"),
      api.get<InviteRow[]>("/invites"),
    ]);
    settings.users = users;
    settings.invites = invites;
    settings.error = "";
  } catch (err) {
    settings.error = (err as Error).message;
  }
}
