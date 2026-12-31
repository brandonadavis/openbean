<script setup lang="ts">
import type { LibraryView, Person, User } from "@openbean/shared";
import { onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { api } from "../api.ts";
import AppIcon from "../components/AppIcon.vue";
import { backTo } from "../composables/open-post.ts";
import { copiesText, day } from "../format.ts";
import { clearActivity } from "../stores/activity.ts";
import { loadPeople, people } from "../stores/people.ts";
import { currentUser, isAdmin, logout } from "../stores/session.ts";
import { type InviteRow, loadSettings, settings } from "../stores/settings.ts";

const router = useRouter();

/** Set when storage is Google Photos, which an admin connects from here. */
const library = ref<LibraryView>();
// Connecting is a round trip through Google, which reports failure in the URL.
const connectError = String(useRoute().query.error ?? "");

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
onMounted(() => {
  loadSettings();
  run(loadPeople);
  if (isAdmin.value) {
    run(async () => {
      library.value = await api.get("/library");
    });
  }
});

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

const invitee = ref({ email: "", name: "" });
const createInvite = () =>
  run(async () => {
    settings.invites.unshift(await api.post<InviteRow>("/invites", invitee.value));
    invitee.value = { email: "", name: "" };
  });

const newPerson = ref("");
const addPerson = () =>
  run(async () => {
    people.value = await api.post<Person[]>("/people", { name: newPerson.value });
    newPerson.value = "";
  });

const renamePerson = (person: Person) => {
  const name = window.prompt(`Rename ${person.name} to`, person.name)?.trim();
  if (!name || name === person.name) return;
  return run(async () => {
    people.value = await api.patch<Person[]>(`/people/${person.id}`, { name });
  });
};

const removePerson = (person: Person) => {
  if (!window.confirm(`Remove ${person.name}? Their tags go too; the posts stay.`)) return;
  return run(async () => {
    people.value = await api.del<Person[]>(`/people/${person.id}`);
  });
};

/** Swaps someone with the person above them. */
const moveUp = (i: number) =>
  run(async () => {
    const ids = people.value.map((person) => person.id);
    [ids[i - 1], ids[i]] = [ids[i], ids[i - 1]];
    people.value = await api.put<Person[]>("/people/order", { ids });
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
  clearActivity();
  router.push("/login");
};
</script>

<template>
  <main class="container">
    <header class="settings__head">
      <button class="icon-button settings__back" type="button" aria-label="Back to activity"
        @click="backTo(router, '/activity')">
        <AppIcon name="chevronLeft" />
      </button>
      <h1>Settings</h1>
    </header>
    <p v-if="settings.error" class="error settings__error" role="alert">{{ settings.error }}</p>

    <section class="settings__section">
      <h2>Your profile</h2>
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
      <section v-if="library?.backend === 'google'" class="settings__section">
        <h2>Google Photos</h2>
        <p v-if="connectError" class="error" role="alert">Couldn't connect: {{ connectError }}</p>
        <p class="muted settings__hint">
          {{
            library.account
              ? `Photos are stored in ${library.account}.`
              : "Not connected. Nothing can be posted until you choose an account to store photos in."
          }}
        </p>
        <template v-if="library.copies">
          <p class="muted settings__hint">{{ copiesText(library.copies) }}</p>
          <p v-if="library.copies.problem" class="error" role="alert">
            Saving copies is paused: {{ library.copies.problem }}
          </p>
        </template>
        <a class="button" href="/api/auth/google/connect">
          {{ library.account ? "Reconnect" : "Connect Google Photos" }}
        </a>
      </section>

      <section class="settings__section">
        <h2>Members</h2>
        <ul v-if="settings.users.length" class="list">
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
        <h2>People to tag</h2>
        <p class="muted settings__hint">Who can be tagged in a post. They don't need an account.</p>
        <ul v-if="people.length" class="list">
          <li v-for="(person, i) in people" :key="person.id" class="list__item">
            <div class="list__main">
              <strong>{{ person.name }}</strong>
            </div>
            <button class="icon-button" type="button" :aria-label="`Move ${person.name} up`" :disabled="i === 0"
              @click="moveUp(i)">
              <AppIcon name="chevronUp" :size="18" />
            </button>
            <button class="icon-button" type="button" :aria-label="`Rename ${person.name}`" @click="renamePerson(person)">
              <AppIcon name="pencil" :size="18" />
            </button>
            <button class="icon-button settings__remove" type="button" :aria-label="`Remove ${person.name}`"
              @click="removePerson(person)">
              <AppIcon name="trash" :size="18" />
            </button>
          </li>
        </ul>
        <form class="settings__row" @submit.prevent="addPerson">
          <label class="field settings__field">
            <span class="muted">Name</span>
            <input v-model="newPerson" maxlength="60" required autocomplete="off" autocapitalize="words"
              enterkeyhint="done" />
          </label>
          <button class="button" type="submit" :disabled="!newPerson.trim()">Add</button>
        </form>
      </section>

      <section class="settings__section">
        <h2>Invites</h2>
        <p class="muted settings__hint">
          Each link works once, for the Google account you enter here. Send it to them yourself.
        </p>
        <form class="settings__row settings__row--wrap" @submit.prevent="createInvite">
          <label class="field settings__field">
            <span class="muted">Name</span>
            <input v-model="invitee.name" maxlength="80" required autocomplete="off" autocapitalize="words" />
          </label>
          <label class="field settings__field">
            <span class="muted">Google email</span>
            <input v-model="invitee.email" type="email" required autocomplete="off" autocapitalize="off"
              enterkeyhint="done" />
          </label>
          <button class="button" type="submit">Create invite</button>
        </form>
        <ul v-if="settings.invites.length" class="list">
          <li v-for="invite in settings.invites" :key="invite.id" class="list__item">
            <div class="list__main">
              <strong>{{ invite.name }}</strong>
              <span class="muted">{{ invite.email }}</span>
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
              <button class="button button-danger" type="button" :aria-label="`Remove the invite for ${invite.name}`"
                @click="revokeInvite(invite)">
                Remove
              </button>
            </template>
          </li>
        </ul>
      </section>
    </template>

    <section class="settings__section">
      <h2 class="visually-hidden">Log out</h2>
      <button class="button" type="button" @click="signOut">Log out</button>
    </section>
  </main>
</template>

<style scoped>
.settings__head {
  display: flex;
  align-items: center;
  margin: 0 0 var(--space-4);
}

.settings__head h1 {
  margin: 0;
}

/* Lines the arrow up with the text below, rather than its touch target. */
.settings__back {
  margin-left: calc(var(--space-3) * -1);
}

/* The rail is always there to leave by. */
@media (min-width: 960px) {
  .settings__back {
    display: none;
  }
}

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

.settings__section h2 {
  margin: 0;
  font-size: var(--font-size-lg);
}

/* Quiet until you go for it: the confirm is what guards against a slip. */
.settings__remove {
  color: var(--color-muted);
}

.settings__remove:hover {
  color: var(--color-danger);
}

.settings__hint {
  margin: 0;
}

.settings__row--wrap {
  flex-wrap: wrap;
}

.settings__row {
  display: flex;
  align-items: end;
  gap: var(--space-3);
  width: 100%;
}

.settings__field {
  flex: 1 1 10em;
  min-width: 0;
}

.list {
  width: 100%;
  margin: 0;
  padding: 0 var(--space-3);
  border: var(--border);
  border-radius: var(--radius);
  background: var(--color-raised);
  list-style: none;
}

.list__item {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  min-height: 56px;
  padding: var(--space-2) 0;
}

.list__item + .list__item {
  border-top: var(--border);
}

/* Icon buttons carry their own space; three in a row don't need more between them. */
.icon-button + .icon-button {
  margin-left: calc(var(--space-3) * -1);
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
