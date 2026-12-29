<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";
import { tick } from "../haptics.ts";
import { Spring } from "../spring.ts";
import AppIcon from "./AppIcon.vue";

/**
 * A row that slides left to uncover a delete button. Far enough and letting go is as good as
 * pressing it. Either way `question` is asked first.
 *
 * The slot gets `ask`, for a button of its own: a swipe is no use to a mouse, a keyboard or a
 * screen reader.
 */
const props = defineProps<{
  enabled: boolean;
  question: string;
  /** Whether it worked. If not, the row comes back. */
  remove: () => Promise<boolean>;
}>();

/** The button's width, and the space between it and the row. In step with the CSS. */
const BUTTON = 80;
const GAP = 8;
const OPEN = BUTTON + GAP;
/** How much of the row's width a full swipe takes, and how far back undoes it. */
const FULL = 0.55;
const SLACK = 16; // px
/** How long a row let go of would coast for, which decides where it ends up. */
const COAST = 120; // ms
/** Speed is taken over at least this long, as in useSheetDrag. */
const WINDOW = 100; // ms

const root = ref<HTMLElement | null>(null);
/** The same, but kept after a delete: the row is still sliding while its list animates it out. */
let bound: HTMLElement | null = null;
/** Uncovered and waiting, so the next tap anywhere else puts it back. */
let open = false;

/** How far the row has slid, in px, and how far its label has gone over to the row's side. */
const slide = new Spring();
const label = new Spring(26);
let width = 0;
let busy = false;

let start: { x: number; y: number } | null = null;
let drag: { from: number; x: number } | null = null;
let trail: { t: number; x: number }[] = [];
/** Letting go here, at rest, would leave the button showing / would delete. */
let latched = false;
let armed = false;

function render() {
  if (!bound) return;
  const { style } = bound;
  // A flick shut can carry it past closed.
  const shown = Math.max(0, slide.value);
  style.setProperty("--slide", `${shown}px`);
  style.setProperty("--label", `${-label.value * Math.max(0, shown - OPEN)}px`);
  style.setProperty("--shown", String(Math.min(1, Math.max(0, (shown - 24) / (OPEN - 40)))));
}

let frame = 0;
let last = 0;
let settled: (() => void)[] = [];

function animate() {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
    if (!drag) slide.set(slide.target);
    label.set(label.target);
  }
  if (frame) return;
  last = performance.now();
  frame = requestAnimationFrame(run);
}

function run(now: number) {
  // A stalled frame picks up where it left off rather than jumping.
  const seconds = Math.min(Math.max(now - last, 0), 32) / 1000;
  last = now;
  // While it's held, the finger says where it is.
  if (!drag) slide.step(seconds, 0.3);
  label.step(seconds, 0.005);
  render();
  const moving = !label.resting || (!drag && !slide.resting);
  frame = moving ? requestAnimationFrame(run) : 0;
  if (!moving && !drag) {
    for (const done of settled) done();
    settled = [];
  }
}

/** Resolves once the row is there, or wherever it was sent since. */
function slideTo(to: number) {
  open = to > 0;
  slide.target = to;
  if (to <= OPEN) label.target = 0;
  animate();
  return new Promise<void>((resolve) => settled.push(resolve));
}

function onStart(event: TouchEvent) {
  // A second finger ends the swipe.
  if (drag) release(0, false);
  start = null;
  if (!props.enabled || busy || event.touches.length !== 1) return;
  // Dragging out a text selection.
  const selection = window.getSelection();
  if (selection && !selection.isCollapsed && selection.containsNode(root.value as Node, true)) {
    return;
  }
  const [{ clientX: x, clientY: y }] = event.touches;
  start = { x, y };
}

function onMove(event: TouchEvent) {
  const [{ clientX: x, clientY: y }] = event.touches;
  if (start && !drag) {
    // Settled by the first move, which is also when useSheetDrag and the browser choose.
    const dx = x - start.x;
    const sideways = Math.abs(dx) > Math.abs(y - start.y);
    start = null;
    if (!sideways || !event.cancelable || (dx > 0 && slide.value <= 0)) {
      if (open) slideTo(0);
      return;
    }
    width = root.value?.offsetWidth ?? 0;
    // From here rather than from the touch, or it would jump by however far that was.
    drag = { from: Math.max(0, slide.value), x };
    trail = [{ t: event.timeStamp, x }];
    latched = open;
    armed = false;
  }
  if (!drag) return;
  event.preventDefault();
  trail.push({ t: event.timeStamp, x });
  slide.set(Math.min(width, Math.max(0, drag.from + drag.x - x)));

  const full = width * FULL;
  const nowArmed = slide.value > (armed ? full - SLACK : full);
  const nowLatched = slide.value > OPEN / 2 + (latched ? -SLACK / 2 : SLACK / 2);
  if (nowArmed !== armed) tick(armed ? 8 : 16);
  else if (nowLatched && !latched) tick(8);
  armed = nowArmed;
  latched = nowLatched;
  label.target = armed ? 1 : 0;
  animate();
}

function onEnd(event: TouchEvent) {
  start = null;
  if (!drag) return;
  const end = trail[trail.length - 1];
  // Up to now, not to the last move: a finger that stopped before lifting isn't a flick.
  const first = trail.findLast(({ t }) => event.timeStamp - t >= WINDOW) ?? trail[0];
  const speed = (first.x - end.x) / Math.max(event.timeStamp - first.t, 1);
  release(speed, event.type === "touchend");
}

/** `speed` is leftwards, in px per ms. */
function release(speed: number, deliberate: boolean) {
  drag = null;
  slide.velocity = speed * 1000;
  const landing = slide.value + speed * COAST;
  if (deliberate && armed && landing > width * FULL - SLACK) ask();
  else slideTo(landing > OPEN / 2 ? OPEN : 0);
}

async function ask() {
  if (busy) return;
  busy = true;
  try {
    // Back to where the row can be read, and still: the question freezes the page.
    if (slide.value > 0) await slideTo(OPEN);
    // Lets that be drawn, and a tapped switch give its tick.
    await new Promise((resolve) => setTimeout(resolve, 50));
    if (!root.value) return;
    if (!window.confirm(props.question)) {
      slideTo(0);
      return;
    }
    tick(16);
    if (slide.value > 0) {
      label.target = 1;
      slideTo(root.value.offsetWidth + GAP);
    }
    if (!(await props.remove())) slideTo(0);
  } finally {
    busy = false;
  }
}

/** With the button showing, a tap on the row only puts it back. */
function onClick(event: MouseEvent) {
  if (!open) return;
  event.preventDefault();
  event.stopPropagation();
  if (!busy) slideTo(0);
}

function onOutside(event: Event) {
  if (open && !busy && !root.value?.contains(event.target as Node)) slideTo(0);
}

onMounted(() => {
  // Not passive: preventDefault is what keeps the browser from scrolling as well.
  bound = root.value;
  bound?.addEventListener("touchmove", onMove, { passive: false });
  document.addEventListener("pointerdown", onOutside, true);
});
onBeforeUnmount(() => {
  // The animation is left to finish, which it does by itself.
  document.removeEventListener("pointerdown", onOutside, true);
});
</script>

<template>
  <div
    ref="root"
    class="swipe"
    :class="{ 'swipe--enabled': enabled }"
    @touchstart.passive="onStart"
    @touchend="onEnd"
    @touchcancel="onEnd"
  >
    <!-- A switch because tapping one is the only haptic iOS has for the web; `change` is the
         tap. Hidden from screen readers, which have the slot's own button. -->
    <label v-if="enabled" class="swipe__action" aria-hidden="true">
      <input v-bind="{ switch: '' }" class="swipe__switch" type="checkbox" tabindex="-1" @change="ask" />
      <span class="swipe__label"><AppIcon name="trash" :size="20" /> Delete</span>
    </label>
    <div class="swipe__row" @click.capture="onClick">
      <slot :ask="ask" />
    </div>
  </div>
</template>

<style scoped>
.swipe {
  --slide: 0px;
  --label: 0px;
  --shown: 0;

  position: relative;
}

/* Sideways is ours; up and down is still the browser's. */
.swipe--enabled {
  touch-action: pan-y pinch-zoom;
}

.swipe__row {
  transform: translateX(calc(-1 * var(--slide)));
}

/* As wide as the row and clipped to what has been uncovered, which also keeps it from being
   tapped while it's shut. */
.swipe__action {
  position: absolute;
  inset: 0;
  overflow: hidden;
  clip-path: inset(0 0 0 max(0px, 100% - max(0px, var(--slide) - 8px)) round 18px);
  background: var(--color-delete);
  color: #fff;
  cursor: pointer;
}

.swipe__switch {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: 0;
  visibility: hidden;
}

.swipe__label {
  position: absolute;
  inset: 0 0 0 auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  width: 80px;
  font-size: var(--font-size-sm);
  font-weight: 500;
  line-height: 1.2;
  opacity: var(--shown);
  transform: translateX(var(--label)) scale(calc(0.7 + 0.3 * var(--shown)));
}

.swipe__action:active .swipe__label {
  opacity: 0.55;
}
</style>
