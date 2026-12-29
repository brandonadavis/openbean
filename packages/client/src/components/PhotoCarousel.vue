<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from "vue";
import { SHEET_MS } from "../composables/open-post.ts";
import { useVisible } from "../composables/viewport.ts";
import AppIcon from "./AppIcon.vue";

/** The API's PhotoView shape, loosened so the editor can feed it freshly picked files too. */
export type CarouselImage = {
  id: number | string;
  type?: "image" | "video";
  /** False while Immich is still making the renditions. */
  ready?: boolean;
  /** ~360px, painted under the photo as a placeholder until the full one arrives. */
  thumb_url?: string | null;
  /** ~1440px, the copy we render; for a video, its poster frame. */
  display_url?: string | null;
  video_url?: string | null;
  width?: number | null;
  height?: number | null;
};

const props = withDefaults(
  defineProps<{ images: CarouselImage[]; alt?: string; load?: boolean; detail?: boolean }>(),
  { alt: "", load: true },
);
/** Two-way so a thumbnail strip (or anything else) can drive the carousel. */
const index = defineModel<number>("index", { default: 0 });

const track = ref<HTMLElement | null>(null);
const multiple = computed(() => props.images.length > 1);

/**
 * On first mount only the current slide is worth fetching — most feed browsing never
 * swipes a card at all. Once someone actually interacts with this post (swipes/arrows
 * here, or it's open in the detail view), the rest of the album is worth fetching too:
 * they're now looking at it, not just scrolling past.
 *
 * A swipe counts from its first pixels, not from the snap it eventually lands on: that's a
 * few hundred ms of headstart on the request, so slide 2 has a chance of being decoded by
 * the time it arrives instead of starting its fetch there.
 */
const interacted = ref(false);
const engaged = computed(() => props.detail || interacted.value);

/** The one video playing. Mounted only on tap: a <video> per slide would each hold a decoder. */
const playing = ref<number | string | null>(null);
/** URLs that failed to load, so the slide can say so instead of showing nothing. */
const broken = reactive(new Set<string>());

function play(image: CarouselImage) {
  if (image.video_url) broken.delete(image.video_url);
  playing.value = image.id;
}

function videoFailed(image: CarouselImage) {
  if (image.video_url) broken.add(image.video_url);
  playing.value = null;
}

watch([index, () => props.load], () => {
  playing.value = null;
});

// Scrolled past, not swiped past: hold its place, just don't keep talking.
const visible = useVisible(track);
watch(visible, (now) => {
  if (!now && !document.fullscreenElement) track.value?.querySelector("video")?.pause();
});

const slideAt = (el: HTMLElement) => Math.round(el.scrollLeft / el.clientWidth);

/**
 * One ratio for the whole carousel, taken from the first photo. Slides are flex children
 * and stretch to the tallest of them, so a per-slide ratio only fights its siblings — a
 * landscape photo next to a portrait one ends up in a portrait box. Photos that don't
 * match the first letterbox inside it via object-fit, which is what a carousel wants
 * anyway: a stable frame that doesn't resize as you swipe.
 */
const ratio = computed(() => {
  const first = props.images[0];
  if (!first?.width || !first?.height) return undefined;
  // Clamped so a panorama can't collapse the card to a few pixels tall.
  return String(Math.min(Math.max(first.width / first.height, 0.5), 2.5));
});

/**
 * The thumbnail is the slide's background rather than a second <img>: it needs no load
 * or error handling (a thumb that 404s simply never paints), and the photo covers it as
 * soon as it decodes.
 *
 * Gated on the same `load` as the photo, because it wins that race anyway — it is a
 * fraction of the size — so a card scrolling back in still paints the placeholder well before the photo,
 * and more so the slower the connection. Ungated it was the largest thing the feed held:
 * cards never unmount, so every thumb ever rendered stayed bound for the session, and past
 * a few pages of scrolling that outweighed the photos it was standing in for.
 */
const slideStyle = (image: CarouselImage) => ({
  backgroundImage: props.load && image.thumb_url ? `url("${image.thumb_url}")` : undefined,
});

/**
 * A 1x1 transparent GIF, and not "": an empty src is a *valid relative URL*, so it
 * resolves against the document base and the browser fetches index.html and tries to
 * decode the page as an image. One wasted request per photo released.
 */
const BLANK = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

/**
 * Detach the image on teardown instead of waiting for the collector.
 *
 * Removing the node takes it out of the render tree, but the element's image loader stays
 * a client of WebKit's cached image until the JS wrapper is garbage collected — and that
 * is not prompt. Until it happens the decoded bitmap is still a *live* resource, which
 * means it is not even a candidate for eviction, which is the whole point of releasing it.
 * Assigning a src runs the loader's update synchronously: the old image drops to dead and
 * becomes evictable now, under the memory pressure that actually matters, and any decode
 * still in flight for it is abandoned rather than landing on a torn-down element.
 *
 * No object-URL revoking here: the feed never holds a blob: URL, and the editor, which
 * does, owns its own (`revoke()` in PostEditor.vue). An element can unmount while the app
 * still has the URL in state, so revoking from the view would kill previews that are
 * about to render again.
 */
const vRelease = {
  beforeUnmount: (el: HTMLImageElement) => {
    const release = () => {
      el.src = BLANK;
    };
    // A dialog is still on screen, sliding away, for a moment after it unmounts.
    if (el.closest("dialog")) setTimeout(release, SHEET_MS.leave + 50);
    else release();
  },
};

/** Fades a photo in over its placeholder. */
const reveal = (event: Event) => (event.target as HTMLElement).classList.add("loaded");

/** More dots than this and they stop being countable. */
const MAX_DOTS = 10;

/** The same for a video, which would otherwise keep downloading too. */
const vStop = {
  beforeUnmount: (el: HTMLVideoElement) => {
    el.pause();
    el.removeAttribute("src");
    el.load();
  },
};

function onScroll() {
  const el = track.value;
  // A track that isn't laid out yet has width 0, and the NaN index that falls out of the
  // division makes every slide non-current.
  if (!el?.clientWidth) return;
  // This track is the only thing on the card that scrolls sideways, so a scroll here is a
  // drag in progress — finger or trackpad, and long before it settles on a slide. That is
  // engagement, whether or not it goes far enough to change the index at all.
  //
  // Resting between slides is what separates it from the resets this handler also sees
  // (a relayout snapping scrollLeft back): those land *on* the current slide's offset,
  // and taking one for a swipe is what quietly loads a 20-photo album nobody asked to
  // see. The couple of pixels of slack are for sub-pixel slide widths, where the resting
  // offset isn't exactly the integer this computes.
  if (Math.abs(el.scrollLeft - index.value * el.clientWidth) > 2) {
    interacted.value = true;
  }

  const to = slideAt(el);
  if (to === index.value) return;
  index.value = to;
  interacted.value = true;
}

// A card that was emptied while out of sight comes back on the photo it was left on.
onMounted(() => {
  if (track.value && index.value) track.value.scrollLeft = index.value * track.value.clientWidth;
});

// Scroll only when something other than the scroll handler moved the index,
// otherwise the two fight each other mid-gesture.
watch(index, (to) => {
  const el = track.value;
  if (el?.clientWidth && slideAt(el) !== to)
    el.scrollTo({ behavior: "smooth", left: to * el.clientWidth });
});

watch(
  () => props.images.length,
  (length) => {
    if (index.value > length - 1) index.value = Math.max(length - 1, 0);
  },
);
</script>

<template>
  <div class="carousel">
    <div
      ref="track"
      class="carousel__track"
      :class="{ 'carousel__track--snap': multiple }"
      :style="{ aspectRatio: ratio }"
      @scroll.passive="onScroll"
    >
      <div
        v-for="(image, i) in images"
        :key="image.id"
        class="carousel__slide"
        :style="slideStyle(image)"
      >
        <!-- The whole element is the gate, not its src. Removing the src *attribute* does
             not reliably drop the decoded bitmap in WebKit — it keeps painting the last
             frame, which both defeats the point of unloading (the memory stays held, the
             feed grows until iOS starts corrupting tiles) and leaves a stale image on
             screen under the next one. Destroying the element is unambiguous in every
             engine. The slide's thumbnail background is the placeholder meanwhile.
             `load` is the card's own observer — three viewports, so the feed loads a post's
             first photo as it comes up, the rest of the album waits for engagement, and all
             of it is dropped again once the card is well clear. No `loading` attribute:
             native lazy loading is a second, opaque gate over a working one. -->
        <video
          v-if="playing === image.id && image.video_url"
          v-stop
          :src="image.video_url"
          :poster="image.display_url ?? undefined"
          controls
          autoplay
          playsinline
          @click.stop
          @keydown.stop
          @error="videoFailed(image)"
        ></video>
        <template v-else>
          <!-- Keyed on the src so a URL change replaces the element instead of mutating it. -->
          <img
            v-if="load && image.display_url && (engaged || i === index)"
            v-release
            :key="image.display_url"
            :src="image.display_url"
            :alt="alt"
            @load="reveal"
            @error="image.display_url && broken.add(image.display_url)"
          />
          <p v-if="image.ready === false" class="carousel__note">Processing…</p>
          <p v-else-if="image.display_url && broken.has(image.display_url)" class="carousel__note">
            Photo unavailable
          </p>
          <template v-if="image.type === 'video' && image.ready !== false">
            <button
              class="carousel__play"
              type="button"
              aria-label="Play video"
              @click.stop="play(image)"
            >
              <AppIcon name="play" filled :size="32" />
            </button>
            <p
              v-if="image.video_url && broken.has(image.video_url)"
              class="carousel__note carousel__note--low"
              role="status"
            >
              This video can't be played right now. If it's new, try again in a few minutes.
            </p>
          </template>
        </template>
        <slot name="overlay" :image="image" :index="i" />
      </div>
    </div>

    <template v-if="multiple">
      <button
        class="carousel__arrow carousel__arrow--prev"
        type="button"
        aria-label="Previous photo"
        :disabled="index === 0"
        @click.stop="index -= 1"
      >
        <AppIcon name="chevronLeft" :size="20" />
      </button>
      <button
        class="carousel__arrow carousel__arrow--next"
        type="button"
        aria-label="Next photo"
        :disabled="index >= images.length - 1"
        @click.stop="index += 1"
      >
        <AppIcon name="chevronRight" :size="20" />
      </button>
      <p
        v-if="playing === null"
        class="carousel__count"
        :class="{ 'carousel__count--dots': images.length <= MAX_DOTS }"
      >
        <template v-if="images.length <= MAX_DOTS">
          <span class="visually-hidden">Photo {{ index + 1 }} of {{ images.length }}</span>
          <span
            v-for="(image, i) in images"
            :key="image.id"
            class="carousel__dot"
            :class="{ 'carousel__dot--on': i === index }"
          ></span>
        </template>
        <template v-else>{{ index + 1 }} / {{ images.length }}</template>
      </p>
    </template>
  </div>
</template>

<style scoped>
.carousel {
  position: relative;
}

.carousel__track {
  display: flex;
  /* Said outright, or it narrows to keep the ratio once a max-height cuts it short. */
  width: 100%;
  overflow-x: auto;
  /* Reserve the box before the photos arrive. Without it a lazily-loaded image pops the
     card open as it scrolls into view and scroll anchoring lurches to compensate.
     Overridden inline with the first photo's real ratio; this is the fallback for one
     that is still being processed. */
  aspect-ratio: 1;
  /* Keep a sideways flick off the browser's back gesture. */
  overscroll-behavior-x: none;
  scrollbar-width: none;
  border-radius: var(--radius-lg);
  background: var(--color-surface);
}

/* Snap only when there is something to snap between — a single-photo card has no
   business being a snap container competing for the vertical scroll gesture. */
.carousel__track--snap {
  scroll-snap-type: x mandatory;
}

.carousel__track::-webkit-scrollbar {
  display: none;
}

.carousel__slide {
  position: relative;
  /* Height comes from the track's ratio; the slide just fills it. */
  flex: 0 0 100%;
  scroll-snap-align: center;
  /* Matches the photo's object-fit, so the placeholder sits exactly under it. */
  background-position: center;
  background-repeat: no-repeat;
  background-size: contain;
}

.carousel__slide img,
.carousel__slide video {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
}

.carousel__slide img {
  opacity: 0;
  transition: opacity 240ms ease-out;
}

.carousel__slide img.loaded {
  opacity: 1;
}

.carousel__slide video {
  background: #000;
}

.carousel__note {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  margin: 0;
  color: var(--color-muted);
  font-size: var(--font-size-sm);
}

.carousel__note--low {
  inset: auto var(--space-3) var(--space-3);
  padding: var(--space-2);
  border-radius: var(--radius);
  background: rgb(0 0 0 / 0.65);
  color: #fff;
  text-align: center;
}

.carousel__play {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  width: 64px;
  height: 64px;
  margin: auto;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: rgb(0 0 0 / 0.55);
  color: #fff;
}

.carousel__arrow {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  display: flex;
  padding: var(--space-3);
  border: 0;
  border-radius: 50%;
  background: rgb(255 255 255 / 0.88);
  /* Sits on a photo, so it looks the same in either theme. */
  color: #1c1c1e;
  box-shadow: 0 1px 4px rgb(0 0 0 / 0.25);
  transition: opacity 180ms ease-out;
}

.carousel__arrow:disabled {
  opacity: 0;
  pointer-events: none;
}

.carousel__arrow--prev {
  left: var(--space-2);
}

.carousel__arrow--next {
  right: var(--space-2);
}

/* Swipe is the gesture on a touch screen, and the count pill already says there is more
   than one photo — so the arrows are pointer-only chrome. They stay reachable by keyboard
   there; on a phone they were only ever sitting on top of the picture.
   Placed after the rules above: same specificity, so it has to win on order. */
@media (hover: none) {
  .carousel__arrow {
    display: none;
  }
}

.carousel__count {
  position: absolute;
  bottom: var(--space-3);
  left: 50%;
  transform: translateX(-50%);
  margin: 0;
  padding: 2px var(--space-2);
  border-radius: 999px;
  background: rgb(0 0 0 / 0.4);
  color: #fff;
  font-size: var(--font-size-sm);
  pointer-events: none;
}

.carousel__count--dots {
  display: flex;
  gap: 5px;
  padding: 6px var(--space-2);
}

.carousel__dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: rgb(255 255 255 / 0.5);
  transition: background 180ms ease-out;
}

.carousel__dot--on {
  background: #fff;
}
</style>
