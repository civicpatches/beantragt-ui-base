<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import type { AdminApplicationEventKind } from '~/types';
import { APPLICATION_EVENTS } from '~/utils/application-events';
import ApplicationEventPill from '~/components/ApplicationEventPill.vue';

type WidgetItem = typeof APPLICATION_EVENTS[number] & { count: number, offset?: number, angle?: number, direction?: 'up' | 'right' | 'down' };
const props = defineProps<{ items: WidgetItem[], dynamic: boolean }>();
const emit = defineEmits<{ select: [kind: AdminApplicationEventKind], fit: [fits: boolean] }>();
const { t } = useI18n();
const announcement = ref('');
const container = ref<HTMLElement | null>(null);
const rail = ref<HTMLElement | null>(null);
const fits = ref(false);
const gutter = ref(0);
const left = ref(0);
const availableHeight = ref(0);
let resize: ResizeObserver | undefined;
let frame = 0;
let page: HTMLElement | null = null;
let scrollRoot: HTMLElement | null = null;
// Reserve only kinds that occurred on this page, retaining their slots after
// acknowledgement so the remaining jump targets do not move.
const occurredKinds = ref(new Set<AdminApplicationEventKind>());
watch(() => props.items.map(item => item.kind), (kinds) => {
    if (kinds.some(kind => !occurredKinds.value.has(kind))) {
        occurredKinds.value = new Set([...occurredKinds.value, ...kinds]);
    }
}, { immediate: true });
const slots = computed(() => APPLICATION_EVENTS
    .filter(event => occurredKinds.value.has(event.kind))
    .map(event => ({ ...event, item: props.items.find(item => item.kind === event.kind) })));
const total = computed(() => props.items.reduce((sum, item) => sum + item.count, 0));
const focused = ref<AdminApplicationEventKind>();

// Sample actual panel movement, not wheel deltas (which vary by input device).
// Separate thresholds keep the rail stable during trackpad deceleration.
const fastScroll = ref(false);
// A returning rail is initially transparent. Re-enable hits partway through
// the fade, and cancel that release if another fast scroll interrupts it.
const pointerBlocked = ref(false);
watch(fastScroll, (hidden, _, onCleanup) => {
    if (hidden) {
        pointerBlocked.value = true;
        return;
    }
    const timer = setTimeout(() => {
        pointerBlocked.value = false;
    }, 100);
    onCleanup(() => clearTimeout(timer));
});
const hideSpeed = 1500;
const showSpeed = 700;
let sample: { time: number, top: number } | undefined;
let idleTimer: ReturnType<typeof setTimeout> | undefined;

function restoreRail() {
    clearTimeout(idleTimer);
    sample = undefined;
    fastScroll.value = false;
}
function stopMotion() {
    restoreRail();
    for (const animation of page?.getAnimations?.({ subtree: true }) ?? []) {
        if (animation.id === 'application-event-pulse') animation.cancel();
    }
}
watch(() => props.dynamic, (dynamic) => {
    if (!dynamic) stopMotion();
});
function armManualScroll(event: WheelEvent | TouchEvent | PointerEvent) {
    if (event.type === 'pointerdown') {
        restoreRail();
        // Only a drag on the panel scrollbar, not clicks on form controls.
        if (event.target !== scrollRoot || !scrollRoot || !('clientX' in event)
          || event.clientX < scrollRoot.getBoundingClientRect().left + scrollRoot.clientWidth) return;
    }
    if (!props.dynamic || !scrollRoot || sample || !fits.value || focused.value || event.ctrlKey
      || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    sample = { time: performance.now(), top: scrollRoot.scrollTop };
    idleTimer = setTimeout(restoreRail, 150);
}
function trackScroll() {
    if (!sample || !scrollRoot) return;
    clearTimeout(idleTimer);
    idleTimer = setTimeout(restoreRail, 150);
    const time = performance.now();
    const elapsed = time - sample.time;
    if (elapsed < 50) return;
    const top = scrollRoot.scrollTop;
    const speed = Math.abs(top - sample.top) * 1000 / elapsed;
    if (speed >= hideSpeed) fastScroll.value = true;
    else if (speed < showSpeed) fastScroll.value = false;
    sample = { time, top };
}

function select(event: MouseEvent, kind: AdminApplicationEventKind) {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    restoreRail();
    emit('select', kind);
}
function focusAvailableTarget(sectionId?: string) {
    if (!page?.isConnected) return;
    const link = rail.value?.querySelector<HTMLElement>('a:not([tabindex="-1"])');
    const section = sectionId && document.getElementById(sectionId);
    const target = link ?? (section || page.querySelector('h1'));
    if (target && !link && !target.hasAttribute('tabindex')) target.tabIndex = -1;
    target?.focus({ preventScroll: true });
}

// A fast scroll may cross the marker between frames. Finish the pulse even
// when the arrow has already turned away from the horizontal.
watch(() => props.items, (items, previous) => {
    if (!props.dynamic || !fits.value || fastScroll.value) return;
    for (const item of items) {
        const before = previous.find(entry => entry.kind === item.kind);
        if (before?.angle == null || item.angle == null || before.direction === 'right' || before.direction === item.direction) continue;
        if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
        const icons = page?.querySelectorAll<HTMLElement>(
            `[data-event-slot="${item.kind}"] [data-event-icon], [data-section-event="${item.kind}"] [data-event-icon]`
        );
        for (const icon of icons ?? []) {
            icon.getAnimations?.().find(animation => animation.id === 'application-event-pulse')?.cancel();
            const color = getComputedStyle(icon).color;
            const peak = `color-mix(in srgb, ${color} 40%, var(--ui-text-highlighted))`;
            icon.animate?.({ scale: [1, 1.65, 1], color: [color, peak, color] }, { id: 'application-event-pulse', duration: 3000, easing: 'ease-in-out' });
        }
    }
}, { flush: 'post' });
// A background acknowledgement can remove the focused link before it blurs.
watch(() => props.items, (items) => {
    const kind = focused.value;
    if (!kind || items.some(item => item.kind === kind) || !rail.value?.contains(document.activeElement)) return;
    focused.value = undefined;
    const sectionId = APPLICATION_EVENTS.find(item => item.kind === kind)?.sectionId;
    void nextTick(() => focusAvailableTarget(sectionId));
});
// The page keeps its existing header dropdown wherever the rail cannot fit.
watch(fits, (value) => {
    const fromRail = !value && rail.value?.contains(document.activeElement);
    // While the dropdown is open its focus lives in a teleported menu.
    const fromMenu = value && page?.querySelector('[data-event-menu-trigger]:is(:focus, [aria-expanded="true"])');
    emit('fit', value);
    if (fromRail) void nextTick(() => page?.querySelector<HTMLElement>('[data-event-menu-trigger]')?.focus());
    if (fromMenu) void nextTick(() => focusAvailableTarget());
}, { immediate: true });
function measure() {
    if (!page || !rail.value || !scrollRoot) return;
    const pageRect = page.getBoundingClientRect();
    const bodyRect = scrollRoot.getBoundingClientRect();
    const contentLeft = pageRect.left + parseFloat(getComputedStyle(page).paddingLeft || '0');
    gutter.value = Math.max(0, contentLeft - bodyRect.left);
    left.value = bodyRect.left - pageRect.left;
    availableHeight.value = Math.max(0, Math.min(window.innerHeight, bodyRect.bottom) - Math.max(0, bodyRect.top) - 32);
    // Measure only the rail. The trailing spacer shrinks before the menu takes over.
    const required = Math.max(rail.value.scrollWidth, rail.value.getBoundingClientRect().width);
    fits.value = window.innerWidth >= 1024 && gutter.value >= required;
}
function queueMeasure() {
    if (!frame) frame = requestAnimationFrame(() => {
        frame = 0;
        measure();
    });
}
onMounted(() => {
    page = container.value?.parentElement ?? null;
    let parent = page?.parentElement;
    while (parent) {
        if (/(auto|scroll)/.test(getComputedStyle(parent).overflowY)) {
            scrollRoot = parent;
            break;
        }
        parent = parent.parentElement;
    }
    if (!scrollRoot || typeof ResizeObserver === 'undefined') return;
    scrollRoot.addEventListener('wheel', armManualScroll, { passive: true });
    scrollRoot.addEventListener('touchmove', armManualScroll, { passive: true });
    scrollRoot.addEventListener('pointerdown', armManualScroll, { passive: true });
    scrollRoot.addEventListener('scroll', trackScroll, { passive: true });
    scrollRoot.addEventListener('keydown', restoreRail);
    resize = new ResizeObserver(queueMeasure);
    for (const element of [page, scrollRoot, rail.value]) if (element) resize.observe(element);
    window.addEventListener('resize', queueMeasure);
    measure();
});
onUnmounted(() => {
    stopMotion();
    scrollRoot?.removeEventListener('wheel', armManualScroll);
    scrollRoot?.removeEventListener('touchmove', armManualScroll);
    scrollRoot?.removeEventListener('pointerdown', armManualScroll);
    scrollRoot?.removeEventListener('scroll', trackScroll);
    scrollRoot?.removeEventListener('keydown', restoreRail);
    resize?.disconnect();
    cancelAnimationFrame(frame);
    window.removeEventListener('resize', queueMeasure);
});
let announced = false;
watch(total, (count) => {
    if (announced || !count) return;
    announced = true;
    // Insert the one initial announcement after its live region exists.
    void nextTick(() => {
        announcement.value = t('admin.detail.eventWidget.announcement', { count }, count);
    });
}, { immediate: true });
</script>

<template>
  <!-- The absolute gutter occupies no content width or height. Its full-page height
       lets the native sticky nav follow the panel's scroll container. The trailing
       spacer gives the form breathing room without narrowing either column. -->
  <div
    ref="container"
    data-event-widget-container
    class="pointer-events-none absolute inset-y-0 z-20 flex justify-center pt-5 after:w-[19px] print:hidden"
    :style="{ left: `${left}px`, width: `${gutter}px` }"
  >
    <p
      class="sr-only"
      aria-live="polite"
      aria-atomic="true"
    >
      {{ announcement }}
    </p>
    <nav
      v-show="items.length"
      ref="rail"
      data-event-rail
      :aria-label="t('admin.detail.eventWidget.label')"
      :aria-hidden="!fits || !items.length ? true : undefined"
      :inert="!fits || !items.length"
      class="sticky top-4 flex w-max shrink-0 flex-col items-center gap-7.5 overflow-y-auto px-1 py-4"
      :class="[
        gutter >= 68 ? 'min-w-[51px]' : 'min-w-[49px]',
        !focused && (fastScroll ? 'motion-safe:duration-[240ms]' : 'motion-safe:duration-[220ms]'),
        { 'invisible': !fits, 'opacity-0': fastScroll, 'motion-safe:transition-opacity motion-safe:ease-in-out': !focused },
      ]"
      :style="{ height: availableHeight ? `${availableHeight}px` : undefined, maxHeight: availableHeight ? `${availableHeight}px` : undefined }"
      data-testid="application-event-widget"
      @focusin="restoreRail"
    >
      <span
        v-for="slot in slots"
        :key="slot.kind"
        :data-event-slot="slot.kind"
        class="relative flex shrink-0 items-center justify-center py-1 motion-safe:transition-opacity motion-safe:duration-200"
        :style="{ translate: dynamic && slot.item?.offset ? `0 ${slot.item.offset}px` : undefined }"
        :class="[slot.item ? 'opacity-100' : 'opacity-0', slot.item && (!pointerBlocked || focused) ? 'pointer-events-auto' : 'pointer-events-none']"
        :inert="!slot.item"
        :aria-hidden="!slot.item ? true : undefined"
        @focusin="focused = slot.kind"
        @focusout="focused = undefined"
      >
        <ApplicationEventPill
          :kind="slot.kind"
          :count="slot.item?.count ?? 0"
          :aria-suffix="slot.item?.direction ? t(`admin.detail.eventWidget.${slot.item.direction}`) : undefined"
          :tabindex="!fits || !slot.item ? -1 : undefined"
          @click="select($event, slot.kind)"
        />
        <!-- Only the arrow rotates. Its fixed box below the pill stays out of the slot measurement. -->
        <span
          class="pointer-events-none absolute top-full left-1/2 -mt-1 flex -translate-x-1/2 overflow-clip"
          :class="gutter >= 68 ? 'size-4.5' : 'size-4'"
          aria-hidden="true"
        >
          <UIcon
            data-event-arrow
            name="i-lucide-arrow-right"
            class="size-full text-toned"
            :style="{ rotate: slot.item?.angle == null ? undefined : `${slot.item.angle}deg` }"
            :class="{ invisible: slot.item?.angle == null }"
            aria-hidden="true"
          />
        </span>
      </span>
    </nav>
  </div>
</template>
