<script setup lang="ts">
import type { User } from "@openbean/shared";
import { onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import { api } from "../api.ts";
import AppIcon from "../components/AppIcon.vue";
import { day } from "../format.ts";
import { type InviteRow, loadSettings, settings } from "../stores/settings.ts";
import { currentUser, isAdmin, logout } from "../stores/session.ts";

const router = useRouter();

const name = ref(currentUser.value?.name ?? "");
const savingName = ref(false);
const nameSaved = ref(false);

/** Every handler here is a one-shot admin action; show the failure, keep the page. */
async function run(fn: () => Promise<void>) {
  settings.error = "";
  try {
    await fn();
  } catch (err) {
    settings.error = (err as Error).message;
    // A rejected role/access change leaves the control showing the value that
    // didn't stick, so re-read the rows the server actually has.
    loadSettings();
  }
}

// Every arrival re-reads the rows; the ones already in the store stay up meanwhile.
onMounted(loadSettings);

const saveName = () =>
  run(async () => {
    savingName.value = true;
    nameSaved.value = false;
    try {
      currentUser.value = await api.patch<User>("/users/me", { name: name.value.trim() });
      nameSaved.value = true;
    } finally {
      savingName.value = false;
    }
  });

const patchUser = (u: User, body: Partial<User>) =>
  run(async () => {
    const updated = await api.patch<User>(`/users/${u.id}`, body);
    Object.assign(u, updated);
  });

const createInvite = () =>
  run(async () => {
    settings.invites.unshift(await api.post<InviteRow>("/invites"));
  });

const revokeInvite = (invite: InviteRow) =>
  run(async () => {
    await api.del(`/invites/${invite.id}`);
    settings.invites = settings.invites.filter((row) => row.id !== invite.id);
  });

const inviteUrl = (code: string) => `${location.origin}/?invite=${code}`;
const copy = (code: string) => navigator.clipboard?.writeText(inviteUrl(code));

const signOut = async () => {
  await logout();
  // The next sign-in is not necessarily the same person, so leave them nothing.
  settings.users = [];
  settings.invites = [];
  router.push("/login");
};
</script>

<template>
  <main class="container">
    <p v-if="settings.error" class="error settings__error">{{ settings.error }}</p>

    <section class="settings__section">
      <h1>Your profile</h1>
      <form class="settings__row" @submit.prevent="saveName">
        <label class="field settings__field">
          <span class="muted">Display name</span>
          <input v-model="name" maxlength="80" required autocomplete="name" autocapitalize="words" autocorrect="off"
            enterkeyhint="done" />
        </label>
        <button class="button button-primary" type="submit" :disabled="savingName || !name.trim()">
          Save
        </button>
      </form>
      <p v-if="nameSaved" class="muted">Saved.</p>
    </section>

    <template v-if="isAdmin">
      <section class="settings__section">
        <h1>Members</h1>
        <ul class="list">
          <li v-for="user in settings.users" :key="user.id" class="list__item">
            <div class="list__main">
              <strong>{{ user.name }}</strong>
              <span class="muted">{{ user.email }}</span>
            </div>

            <select :value="user.role" aria-label="Role" @change="
              patchUser(user, {
                role: ($event.target as HTMLSelectElement)
                  .value as User['role'],
              })
              ">
              <option value="member">Member</option>
              <option value="admin">Admin</option>
              <option value="disabled">Disabled</option>
            </select>
          </li>
        </ul>
      </section>

      <section class="settings__section">
        <div class="settings__head">
          <h1>Invites</h1>
          <button class="button" type="button" @click="createInvite">
            Create new invite
          </button>
        </div>
        <ul class="list">
          <li v-for="invite in settings.invites" :key="invite.id" class="list__item">
            <div class="list__main">
              <code>{{ invite.code }}</code>
              <span class="muted">
                {{
                  invite.redeemed_by
                    ? `Used by ${invite.redeemed_by_name ?? "someone"}`
                    : `Expires ${day(invite.expires_at.slice(0, 10))}`
                }}
              </span>
            </div>
            <template v-if="!invite.redeemed_by">
              <button class="button" type="button" @click="copy(invite.code)">
                Copy link
              </button>
              <button class="button button-danger" type="button" :aria-label="`Revoke invite ${invite.code}`"
                @click="revokeInvite(invite)">
                Remove
              </button>
            </template>
          </li>
        </ul>
      </section>
    </template>

    <section class="settings__section">
      <h1>Log out</h1>
      <button class="button" type="button" @click="signOut">Log out</button>
    </section>
  </main>
</template>

<style scoped>
.settings__error {
  padding: 0 var(--space-4);
}

.settings__section {
  display: flex;
  flex-direction: column;
  align-items: start;
  gap: var(--space-3);
  padding-bottom: var(--space-6);
}

.settings__head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  width: 100%;
}

.settings__row {
  display: flex;
  align-items: end;
  gap: var(--space-3);
  width: 100%;
}

.settings__field {
  flex: 1;
}

.list {
  width: 100%;
  margin: 0;
  padding: 0;
  list-style: none;
}

.list__item {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  padding: var(--space-2) 0;
  border-top: var(--border);
}

.list__main {
  display: flex;
  flex-direction: column;
  min-width: 0;
  flex: 1;
}

.list__main>* {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
