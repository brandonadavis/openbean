<script setup lang="ts">
import type { CommentView } from "@openbean/shared";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useKeyboardFit } from "../composables/keyboard-fit.ts";
import { SHEET_MS } from "../composables/open-post.ts";
import { dimmer } from "../composables/page-dimmer.ts";
import { usePendingMedia } from "../composables/pending-media.ts";
import { useScrollLock } from "../composables/scroll-lock.ts";
import { useSheetDrag } from "../composables/sheet-drag.ts";
import { ago } from "../format.ts";
import {
  addComment,
  type CachedPost,
  deleteComment,
  deletePost,
  drafts,
  fetchPost,
  getPost,
  toggleCommentLike,
  toggleLike,
} from "../stores/posts.ts";
import { currentUser, isAdmin } from "../stores/session.ts";
import AppIcon from "./AppIcon.vue";
import BusyOverlay from "./BusyOverlay.vue";
import LikeButton from "./LikeButton.vue";
import OverflowMenu from "./OverflowMenu.vue";
import PhotoCarousel from "./PhotoCarousel.vue";
import PostByline from "./PostByline.vue";
import PostCaption from "./PostCaption.vue";
import PostEditor from "./PostEditor.vue";
import SwipeToDelete from "./SwipeToDelete.vue";
import UserAvatar from "./UserAvatar.vue";

/**
 * A sheet on a phone, a two-pane dialog on a desktop. The list that opens it wraps it in
 * <Transition name="sheet"> with a PageDimmer beside it, and it stays up while `postId`
 * steps from post to post.
 */
const props = defineProps<{ postId: number }>();
const emit = defineEmits<{ close: [] }>();

const route = useRoute();
const router = useRouter();
const dialog = ref<HTMLDialogElement | null>(null);
/** What scrolls: everything under the bar on a phone, only the text on a desktop. */
const scroller = ref<HTMLElement | null>(null);
const body = ref<HTMLElement | null>(null);
const composer = ref<HTMLTextAreaElement | null>(null);
const error = ref("");
const loading = ref(false);
const sending = ref(false);
const editing = ref(false);
const deleting = ref(false);

/** A post that has just been deleted, still on show while the sheet slides away. */
const deleted = shallowRef<CachedPost>();
const post = computed(() => getPost(props.postId) ?? deleted.value);
/** The feed already has the post body/photos; only the comments need fetching. */
const commentsLoaded = computed(() => post.value?.comments !== undefined);
/** Same rule as the server's canEdit: author or admin. */
const canEdit = (row: { author_id: number }) =>
  isAdmin.value || row.author_id === currentUser.value?.id;

/** Kept per post, so stepping away and back doesn't lose or misplace one. */
const draft = computed({
  get: () => drafts.get(props.postId) ?? "",
  set: (text: string) => void (text ? drafts.set(props.postId, text) : drafts.delete(props.postId)),
});

/** Which way the last step went, so the new post arrives from that side. */
const direction = ref(0);

watch(
  () => props.postId,
  async (id) => {
    editing.value = false;
    loading.value = true;
    error.value = "";
    scroller.value?.scrollTo(0, 0);
    try {
      await fetchPost(id, Number(route.query.person) || null);
    } catch (err) {
      if (id === props.postId) error.value = (err as Error).message;
    } finally {
      if (id === props.postId) loading.value = false;
    }
  },
  { immediate: true },
);

usePendingMedia(
  () => post.value,
  () => true,
);

/** Replaces rather than pushes: however far you wander, Back is still the list. */
function step(to: "older" | "newer") {
  const id = to === "older" ? post.value?.prev_id : post.value?.next_id;
  if (!id || editing.value) return;
  direction.value = to === "older" ? -1 : 1;
  router.replace({ params: { id }, query: route.query });
}

function onKey(event: KeyboardEvent) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  // In a text field or over an album, the arrow keys already have a job.
  if ((event.target as HTMLElement).closest("textarea, input, select, video, .carousel")) return;
  if (event.key === "ArrowLeft") step("older");
  if (event.key === "ArrowRight") step("newer");
}

/** Dismissal that could be an accident — Esc, a click outside — mustn't cost an edit. */
function dismiss() {
  if (!editing.value && !deleting.value) emit("close");
}

useSheetDrag(dialog, scroller, dimmer, {
  // Natively, so the feed can be touched at once; the dialog's `close` event does the rest.
  dismissed: () => dialog.value?.close(),
  enabled: () => !editing.value && !deleting.value && !matchMedia("(min-width: 960px)").matches,
});

/** Grows the comment box with its text, up to the max-height in the CSS. */
async function fit() {
  await nextTick();
  const el = composer.value;
  if (!el) return;
  el.style.height = "auto";
  // scrollHeight leaves the border out.
  el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`;
  // It scrolls with the comments, so a new line could end up below the edge.
  if (el === document.activeElement) el.scrollIntoView({ block: "nearest" });
}
// The box itself too: each post gets a new one.
watch([draft, composer], fit);

async function send() {
  const target = post.value;
  const text = draft.value.trim();
  if (!text || !target || sending.value) return;
  sending.value = true;
  error.value = "";
  try {
    await addComment(target, text);
    drafts.delete(target.id);
    await nextTick();
    if (target.id === props.postId) {
      for (const el of [scroller.value, body.value]) {
        el?.scrollTo({ behavior: "smooth", top: el.scrollHeight });
      }
    }
  } catch (err) {
    error.value = (err as Error).message;
  } finally {
    sending.value = false;
  }
}

async function remove() {
  if (!post.value || deleting.value) return;
  if (!window.confirm("Delete this post, with its photos and comments?")) return;
  deleting.value = true;
  error.value = "";
  const target = post.value;
  try {
    deleted.value = target;
    await deletePost(target.id);
    emit("close");
  } catch (err) {
    deleted.value = undefined;
    error.value = (err as Error).message;
  } finally {
    deleting.value = false;
  }
}

async function removeComment(target: CachedPost, comment: CommentView) {
  error.value = "";
  try {
    await deleteComment(target, comment);
    return true;
  } catch (err) {
    if (target.id === props.postId) error.value = (err as Error).message;
    return false;
  }
}

/** Closes the gap a deleted comment leaves, its share of the spacing included. */
async function collapse(el: Element, done: () => void) {
  if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
    const gap = getComputedStyle(el.parentElement as Element).rowGap;
    await Promise.allSettled([
      el.animate(
        [
          { height: `${(el as HTMLElement).offsetHeight}px`, overflow: "clip" },
          { height: 0, marginBottom: `-${gap}`, opacity: 0, overflow: "clip" },
        ],
        { duration: 260, easing: "cubic-bezier(0.32, 0.72, 0, 1)", fill: "forwards" },
      ).finished,
    ]);
  }
  done();
}

/**
 * Two taps on the photo like it, and never unlike it. Counted from clicks because iOS
 * doesn't reliably send dblclick for touches.
 */
const burst = ref(0);
let tapped = { t: 0, x: 0, y: 0 };
function tapPhoto(event: MouseEvent) {
  if ((event.target as HTMLElement).closest("button, video") || !post.value) return;
  const { clientX: x, clientY: y, timeStamp: t } = event;
  const twice = t - tapped.t < 320 && Math.hypot(x - tapped.x, y - tapped.y) < 40;
  tapped = twice ? { t: 0, x: 0, y: 0 } : { t, x, y };
  if (!twice) return;
  burst.value += 1;
  if (!post.value.liked_by_me) toggleLike(post.value).catch(() => {});
}

// <dialog> traps focus for us, but the page behind still scrolls.
useScrollLock(dialog);
useKeyboardFit(dialog);

const opener = document.activeElement as HTMLElement | null;
onMounted(() => {
  // A video left playing in the feed would carry on underneath.
  for (const video of document.querySelectorAll("video")) video.pause();
  dialog.value?.showModal();
  fit();
});
// The dialog is removed rather than closed, so handing focus back is up to us — once it
// has gone, as everything outside it is inert until then.
onBeforeUnmount(() => {
  setTimeout(
    () => opener?.isConnected && opener.focus({ preventScroll: true }),
    SHEET_MS.leave + 50,
  );
});
</script>

<template>
  <!-- `close` as well as `cancel`: Android's back gesture can close a dialog outright. -->
  <dialog
    ref="dialog"
    class="modal"
    :class="{ 'modal--single': editing || (post && !post.photos.length) }"
    aria-label="Post"
    @cancel.self.prevent="dismiss"
    @close.self="emit('close')"
    @click.self="dismiss"
    @keydown="onKey"
  >
    <!-- showModal() focuses the first control it finds, which lights the close button's
         focus ring up every time a post is opened. Taking the initial focus onto the panel
         keeps the ring for people who actually tab to the button. -->
    <div class="modal__panel" tabindex="-1" autofocus>
      <header class="modal__bar">
        <button
          class="icon-button modal__close"
          type="button"
          aria-label="Close"
          @click="emit('close')"
        >
          <AppIcon name="close" :size="20" />
        </button>

        <PostByline v-if="post && !editing" :key="post.id" class="modal__byline" :post="post" />

        <div class="modal__tools">
          <template v-if="!editing">
            <button
              class="icon-button modal__step modal__step--older"
              type="button"
              aria-label="Older post"
              :disabled="!post?.prev_id"
              @click="step('older')"
            >
              <AppIcon name="chevronLeft" :size="22" />
            </button>
            <button
              class="icon-button modal__step modal__step--newer"
              type="button"
              aria-label="Newer post"
              :disabled="!post?.next_id"
              @click="step('newer')"
            >
              <AppIcon name="chevronRight" :size="22" />
            </button>
          </template>
        </div>
      </header>

      <div ref="scroller" class="modal__scroll">
        <div v-if="!post" class="modal__body">
          <p v-if="loading" class="status modal__loading">Loading…</p>
          <p v-else-if="error" class="status error">{{ error }}</p>
        </div>

        <div v-else-if="editing" class="modal__body">
          <PostEditor :post="post" @saved="editing = false" @cancel="editing = false" />
        </div>

        <template v-else>
          <div
            v-if="post.photos.length"
            :key="`media-${post.id}`"
            class="modal__media swap"
            :style="{ '--from': direction }"
            @click="tapPhoto"
          >
            <PhotoCarousel
              :images="post.photos"
              :alt="`${post.people.map((p) => p.name).join(', ') || 'Photo'}, from ${post.author.name}`"
              detail
            />
            <AppIcon v-if="burst" :key="burst" class="modal__burst" name="heart" filled :size="96" />
          </div>

          <div
            ref="body"
            :key="`body-${post.id}`"
            class="modal__body swap"
            :style="{ '--from': direction }"
          >
            <PostCaption :post="post" class="modal__caption" />

            <p v-if="post.published_at" class="modal__posted muted">
              Posted <time :datetime="post.published_at">{{ ago(post.published_at) }}</time>
            </p>

            <div class="modal__actions">
              <LikeButton
                :liked="post.liked_by_me"
                :count="post.like_count"
                noun="post"
                @toggle="toggleLike(post).catch(() => {})"
              />
              <button
                class="button-bare action"
                type="button"
                aria-label="Write a comment"
                @click="composer?.focus()"
              >
                <AppIcon name="comment" />
                <span v-if="post.comment_count">{{ post.comment_count }}</span>
              </button>
              <OverflowMenu v-if="canEdit(post)" class="modal__menu" label="Post options">
                <button class="menu-item" type="button" @click="editing = true">
                  <AppIcon name="pencil" :size="18" /> Edit
                </button>
                <button class="menu-item menu-item--danger" type="button" @click="remove">
                  <AppIcon name="trash" :size="18" /> Delete
                </button>
              </OverflowMenu>
            </div>

            <section class="modal__comments" aria-label="Comments">
              <p v-if="!commentsLoaded && loading" class="status modal__loading">
                Loading comments…
              </p>
              <TransitionGroup :css="false" @leave="collapse">
                <SwipeToDelete
                  v-for="comment in post.comments"
                  :key="comment.id"
                  v-slot="{ ask }"
                  :enabled="canEdit(comment)"
                  question="Delete this comment?"
                  :remove="() => removeComment(post as CachedPost, comment)"
                >
                  <article class="comment">
                    <UserAvatar :name="comment.author.name" :url="comment.author.avatar_url" :size="32" />
                    <div class="comment__main">
                      <div class="comment__bubble">
                        <strong>{{ comment.author.name }}</strong>
                        <p class="selectable">{{ comment.body }}</p>
                      </div>
                      <div class="comment__meta muted">
                        <time :datetime="comment.created_at">{{ ago(comment.created_at) }}</time>
                        <LikeButton
                          class="comment__like"
                          :liked="comment.liked_by_me"
                          :count="comment.like_count"
                          noun="comment"
                          :size="16"
                          @toggle="toggleCommentLike(comment).catch(() => {})"
                        />
                        <button
                          v-if="canEdit(comment)"
                          class="icon-button comment__delete"
                          type="button"
                          aria-label="Delete comment"
                          @click="ask"
                        >
                          <AppIcon name="trash" :size="16" />
                        </button>
                      </div>
                    </div>
                  </article>
                </SwipeToDelete>
              </TransitionGroup>
              <p v-if="post.comments?.length === 0" class="status">
                No comments yet
              </p>
            </section>

            <form class="modal__composer" @submit.prevent="send">
              <p v-if="error" class="error" role="alert">{{ error }}</p>
              <div class="modal__field">
                <textarea
                  ref="composer"
                  v-model="draft"
                  rows="1"
                  placeholder="Add a comment…"
                  aria-label="Comment"
                  autocapitalize="sentences"
                  enterkeyhint="enter"
                  @keydown.enter.meta.prevent="send"
                  @keydown.enter.ctrl.prevent="send"
                />
                <Transition name="send">
                  <button
                    v-if="draft.trim()"
                    class="modal__send"
                    type="submit"
                    aria-label="Post comment"
                    :disabled="sending"
                  >
                    <AppIcon name="arrowUp" :size="20" />
                  </button>
                </Transition>
              </div>
            </form>
          </div>
        </template>
      </div>
    </div>
    <BusyOverlay v-if="deleting" label="Deleting" />
  </dialog>
</template>

<style scoped>
.modal {
  /* Leaves a strip of the feed showing above the sheet, and clears the blur iOS lays over
     the top of the page: 96px from the top of the screen, of which the Dynamic Island's
     inset is about 59. */
  --sheet-top: calc(var(--safe-top) + var(--space-6));

  width: min(100%, var(--content-width));
  max-width: none;
  height: calc(100dvh - var(--sheet-top));
  max-height: none;
  top: var(--sheet-top);
  margin: 0 auto;
  padding: 0;
  border: 0;
  overflow: visible;
  background: var(--color-bg);
  color: inherit;
  border-radius: var(--radius-lg) var(--radius-lg) 0 0;
}

/* PageDimmer does the dimming, and says why. Not just transparent: iOS would still see it. */
.modal::backdrop {
  display: none;
}

/* Takes the backdrop's clicks, which land on the dialog. Fixed too, so it has to stop short
   of the top edge or iOS would fill in the strip above. */
.modal::before {
  content: "";
  position: fixed;
  inset: 8px 0 0;
  z-index: -1;
}

/* The sheet fills what the keyboard leaves, wherever iOS has panned to. */
@media (max-width: 959px) {
  .modal[data-keyboard] {
    /* The home indicator is under the keyboard. */
    --safe-bottom: 0px;

    top: calc(var(--view-top) + var(--sheet-top));
    height: calc(var(--view-height) - var(--sheet-top));
  }
}

/* Durations are SHEET_MS in open-post.ts. The curve is Apple's sheet: quick to start, a
   long settle, no bounce. */
.modal.sheet-enter-active {
  transition:
    transform 340ms cubic-bezier(0.32, 0.72, 0, 1),
    opacity 340ms ease-out;
}

.modal.sheet-leave-active {
  transition:
    transform 220ms cubic-bezier(0.4, 0, 1, 1),
    opacity 220ms ease-in;
}

.modal.sheet-enter-from,
.modal.sheet-leave-to {
  transform: translateY(100%);
}

.modal__panel {
  display: flex;
  flex-direction: column;
  height: 100%;
  overflow: hidden;
  padding-left: var(--safe-left);
  padding-right: var(--safe-right);
  border-radius: inherit;
}

/* Only ever focused as the dialog's landing spot, never by tabbing — a ring on a
   container says nothing. */
.modal__panel:focus-visible {
  outline: none;
}

.modal__bar {
  position: relative;
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-4) var(--space-2) var(--space-2);
}

/* The grabber: says the sheet can be pulled down. */
.modal__bar::before {
  content: "";
  position: absolute;
  top: 6px;
  left: 50%;
  width: 36px;
  height: 5px;
  margin-left: -18px;
  border-radius: 999px;
  background: var(--color-border);
}

.modal__byline {
  flex: 1;
}

.modal__tools {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  margin-left: auto;
  padding-right: var(--space-2);
}

.modal__step {
  position: relative;
  background: var(--color-surface);
}

/* Reaches past the circle, up to halfway to its neighbour. */
.modal__step::after {
  content: "";
  position: absolute;
  inset: -10px -6px;
}

.modal__scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: none;
}

.modal__media {
  position: relative;
  background: #0b0b0b;
  touch-action: manipulation;
}

.modal__media :deep(.carousel__track) {
  /* Leaves a tall portrait enough room for its caption to show underneath. */
  max-height: 68dvh;
  border-radius: 0;
  background: none;
}

.modal__burst {
  position: absolute;
  inset: 0;
  margin: auto;
  color: #fff;
  filter: drop-shadow(0 2px 12px rgb(0 0 0 / 0.35));
  opacity: 0;
  pointer-events: none;
  animation: burst 800ms ease-out;
}

@keyframes burst {
  0% {
    opacity: 0;
    transform: scale(0.4);
  }
  20% {
    opacity: 1;
    transform: scale(1.15);
  }
  35%,
  65% {
    opacity: 1;
    transform: scale(1);
  }
  100% {
    opacity: 0;
    transform: scale(1.1);
  }
}

/* The sheet stays put while a new post arrives in it. */
.swap {
  animation: swap-in 240ms ease-out;
}

@keyframes swap-in {
  from {
    opacity: 0;
    transform: translateX(calc(var(--from) * 20px));
  }
}

.modal__caption {
  padding: var(--space-4) var(--space-4) 0;
}

.modal__posted {
  margin: 0;
  padding: var(--space-3) var(--space-4) 0;
}

.modal__actions {
  display: flex;
  gap: var(--space-4);
  padding: var(--space-1) var(--space-4);
  border-bottom: var(--border);
}

/* Spaces its dots, rather than its touch target, like the other two icons. */
.modal__menu {
  margin-left: -10px;
}

/* Not a grid, whose rows can't shrink away along with the gap: see collapse(). */
.modal__comments {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: var(--space-4);
}

/* Most loads are quicker than this, and a word that flashes up reads as a glitch. */
.modal__loading {
  animation: late 200ms 300ms both;
}

@keyframes late {
  from {
    opacity: 0;
  }
}

.comment {
  display: flex;
  gap: var(--space-2);
}

.comment__main {
  min-width: 0;
  flex: 1;
}

.comment__bubble {
  width: fit-content;
  max-width: 100%;
  padding: var(--space-2) var(--space-3);
  border-radius: 4px 18px 18px;
  background: var(--color-surface);
}

.comment__bubble strong {
  font-size: var(--font-size-sm);
}

.comment__bubble p {
  margin: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.comment__meta {
  display: flex;
  align-items: center;
  gap: var(--space-4);
  padding-left: var(--space-3);
  /* The controls keep their full touch size; the row they sit in needn't look it. */
  margin: -6px 0;
}

.comment__like {
  position: relative;
  font-size: var(--font-size-sm);
}

/* Room for a finger round a small heart, stopping short of the bin's own. */
.comment__like::after {
  content: "";
  position: absolute;
  inset: 0 -4px 0 -12px;
}

/* Touch screens swipe instead, so there it's only for screen readers. */
.comment__delete {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
}

@media (hover: hover) and (pointer: fine) {
  .comment__delete {
    position: static;
    width: var(--tap-target);
    height: var(--tap-target);
    margin-left: -12px;
    clip-path: none;
    opacity: 0;
  }

  .comment:hover .comment__delete,
  .comment__delete:focus-visible {
    opacity: 1;
  }

  .comment__delete:hover {
    color: var(--color-danger);
  }
}

.modal__composer {
  padding: 0 var(--space-4) max(var(--space-4), var(--safe-bottom));
}

.modal__composer .error {
  margin: 0 0 var(--space-2);
}

.modal__field {
  position: relative;
}

.modal__field textarea {
  display: block;
  width: 100%;
  max-height: 140px;
  /* Keeps it off the edge when it's scrolled into view. */
  scroll-margin: var(--space-3);
  overscroll-behavior: none;
  padding: 9px 48px 9px var(--space-4);
  border-radius: 22px;
  background: var(--color-surface);
  resize: none;
}

.modal__send {
  position: absolute;
  right: 4px;
  bottom: 4px;
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: var(--color-accent);
  color: var(--color-on-accent);
}

/* The finger-sized target round the drawn one. */
.modal__send::after {
  content: "";
  position: absolute;
  inset: -4px;
}

.modal__send:disabled {
  opacity: 0.5;
}

.send-enter-active,
.send-leave-active {
  transition:
    opacity 140ms ease-out,
    transform 140ms ease-out;
}

.send-enter-from,
.send-leave-to {
  opacity: 0;
  transform: scale(0.6);
}

/* Desktop: the photo on the left at whatever shape it is, the conversation beside it.
   Keep the breakpoint in step with `enabled` on the drag above, and with style.css. */
@media (min-width: 960px) {
  .modal {
    --sheet-top: 0px;

    inset: 0;
    width: min(1120px, 100vw - 176px);
    height: min(780px, 100dvh - 64px);
    margin: auto;
    border-radius: var(--radius-lg);
    box-shadow: var(--shadow-lg);
  }

  /* Nothing to stand beside, so only as tall as what it says. */
  .modal--single {
    width: 600px;
    height: fit-content;
  }

  .modal--single .modal__panel {
    height: auto;
    max-height: min(780px, 100dvh - 64px);
  }

  .modal.sheet-enter-active {
    transition-duration: 220ms;
  }

  .modal.sheet-leave-active {
    transition-duration: 160ms;
  }

  .modal.sheet-enter-from,
  .modal.sheet-leave-to {
    opacity: 0;
    transform: scale(0.97);
  }

  .modal__panel {
    display: grid;
    grid-template: "media bar" auto "media body" minmax(0, 1fr) / minmax(0, 1fr) 380px;
  }

  .modal--single .modal__panel {
    grid-template: "bar" auto "body" minmax(0, 1fr) / minmax(0, 1fr);
  }

  .modal__bar {
    /* Not a containing block: the step buttons are placed on the screen, not in here. */
    position: static;
    grid-area: bar;
    padding: var(--space-3);
    border-bottom: var(--border);
  }

  .modal__bar::before {
    content: none;
  }

  .modal__close {
    order: 1;
  }

  /* The step buttons are off at the edges of the screen. */
  .modal__tools {
    margin: 0;
    padding: 0;
  }

  .modal__byline {
    padding-left: var(--space-1);
  }

  .modal__step {
    position: fixed;
    top: 50%;
    width: 52px;
    height: 52px;
    margin-top: -26px;
    background: rgb(255 255 255 / 0.16);
    color: #fff;
  }

  .modal__step:hover:not(:disabled) {
    background: rgb(255 255 255 / 0.3);
  }

  .modal__step:focus-visible {
    outline-color: #fff;
  }

  .modal__step--older {
    left: var(--space-5);
  }

  .modal__step--newer {
    right: var(--space-5);
  }

  .modal__scroll {
    display: contents;
  }

  .modal__media {
    grid-area: media;
    min-height: 0;
  }

  .modal__media :deep(.carousel) {
    height: 100%;
  }

  .modal__media :deep(.carousel__track) {
    height: 100%;
    max-height: none;
    /* Over the photo's own ratio, which is set inline. */
    aspect-ratio: auto !important;
  }

  .modal__body {
    grid-area: body;
    overflow-y: auto;
    overscroll-behavior: contain;
  }
}
</style>
