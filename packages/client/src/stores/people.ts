import type { Person } from "@openbean/shared";
import { ref } from "vue";
import { api } from "../api.ts";

/** Who posts can be tagged with, in the order the admins put them. */
export const people = ref<Person[]>([]);

export async function loadPeople() {
  people.value = await api.get<Person[]>("/people");
}
