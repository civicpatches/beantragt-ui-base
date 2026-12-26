import { computed, onMounted, onScopeDispose, ref, shallowRef, watch } from 'vue';
import type { Ref } from 'vue';
import type { AdminApplicationEventCounts, AdminApplicationEventKind, AdminApplicationEvents } from '~/types';
import { APPLICATION_EVENTS, flashEventTarget, registeredApplicationEvents } from '~/utils/application-events';

interface Target {
    kind: AdminApplicationEventKind
    id: string
    element: HTMLElement
    visible: boolean
    angle?: number
    direction: 'up' | 'right' | 'down'
}
interface Options {
    root: Ref<HTMLElement | null>
    dynamicRail?: Ref<boolean>
    counts: Ref<AdminApplicationEventCounts>
    snapshot: Ref<AdminApplicationEvents | null>
    scope: Ref<string | null | undefined>
    acknowledge: (kind: AdminApplicationEventKind, id: string) => Promise<boolean>
}
const stateKind = (kind: AdminApplicationEventKind) => kind === 'transfer' || kind === 'release' || kind === 'scan' || kind === 'agent';

/** One registry for exact event elements, visibility, focus and per-element reading receipts. */
export function useApplicationEventTargets(options: Options) {
    const targets = shallowRef<Target[]>([]);
    const offsets = shallowRef(new Map<string, number>());
    const seen = ref(new Set<string>());
    const cursor = ref<Partial<Record<AdminApplicationEventKind, HTMLElement>>>({});
    const failed = new Set<string>();
    const reading = ref(new Set<string>());
    const timers = new Map<HTMLElement, ReturnType<typeof setTimeout>>();
    let interacted = false;
    let generation = 0;
    let observer: IntersectionObserver | undefined;
    let mutations: MutationObserver | undefined;
    let resize: ResizeObserver | undefined;
    let scrollRoot: HTMLElement | null = null;
    let frame = 0;
    function ids(kind: AdminApplicationEventKind) {
        return options.snapshot.value?.newEventIds?.[kind] ?? (kind === 'message' ? options.snapshot.value?.newMessageIds : []) ?? [];
    }
    function key(target: Pick<Target, 'kind' | 'id'>) {
        const index = ids(target.kind).indexOf(target.id);
        const token = stateKind(target.kind) ? '' : options.snapshot.value?.seenTokens?.[target.kind]?.[index] ?? '';
        return `${target.kind}:${target.id}:${token}`;
    }
    function eligible(target: Target) {
        return registeredApplicationEvents().some(event => event.kind === target.kind) && Boolean(options.counts.value[target.kind]) && ids(target.kind).includes(target.id) && !seen.value.has(key(target));
    }
    function bounds() {
        const rect = scrollRoot?.getBoundingClientRect();
        return { top: Math.max(0, rect?.top ?? 0), bottom: Math.min(window.innerHeight, rect?.bottom ?? window.innerHeight) };
    }
    function candidatesFor(kind: AdminApplicationEventKind) {
        return targets.value.filter(target => target.kind === kind && eligible(target));
    }
    function next(kind: AdminApplicationEventKind, candidates = candidatesFor(kind)) {
        const outside = candidates.filter(target => !target.visible);
        const ordered = (outside.length ? outside : candidates).sort((a, b) => a.element.getBoundingClientRect().top - b.element.getBoundingClientRect().top);
        const last = stateKind(kind) ? cursor.value[kind] : undefined;
        if (last && ordered.length > 1) {
            const current = ordered.findIndex(target => target.element === last);
            if (current >= 0) return ordered[(current + 1) % ordered.length];
        }
        return ordered.find(target => target.element.getBoundingClientRect().top >= bounds().top) ?? ordered[0];
    }
    const items = computed(() => registeredApplicationEvents().flatMap((event) => {
        const count = options.counts.value[event.kind] ?? 0;
        if (!count) return [];
        const candidates = candidatesFor(event.kind);
        // A pending section load still has a pill. A fully read kind does not.
        if (!candidates.length && ids(event.kind).length && ids(event.kind).every(id => seen.value.has(key({ kind: event.kind, id }))) && [...reading.value].some(version => version.startsWith(`${event.kind}:`))) return [];
        const target = next(event.kind, candidates);
        return [{
            ...event, count: candidates.length || count,
            offset: offsets.value.get(event.kind),
            angle: target?.angle,
            direction: target?.direction
        }];
    }));
    function clearTimer(element: HTMLElement) {
        clearTimeout(timers.get(element));
        timers.delete(element);
    }
    async function read(target: Target) {
        if (stateKind(target.kind) || !eligible(target) || target.element.closest('[inert], [data-event-ready="false"]')) return;
        clearTimer(target.element);
        const version = key(target);
        const requestGeneration = generation;
        seen.value = new Set([...seen.value, version]);
        reading.value = new Set([...reading.value, version]);
        if (!await options.acknowledge(target.kind, target.id) && requestGeneration === generation) {
            failed.add(version);
            seen.value = new Set([...seen.value].filter(value => value !== version));
        }
        if (requestGeneration === generation) reading.value = new Set([...reading.value].filter(value => value !== version));
    }
    function schedule(target: Target) {
        clearTimer(target.element);
        if (!interacted || document.hidden || !target.visible || !eligible(target) || stateKind(target.kind) || failed.has(key(target))) return;
        const version = key(target);
        timers.set(target.element, setTimeout(() => {
            timers.delete(target.element);
            if (target.visible && target.element.isConnected && !document.hidden && key(target) === version) void read(target);
        }, 1000));
    }
    function scan() {
        if (!options.root.value || !observer) return;
        const previous = new Map(targets.value.map(target => [target.element, target]));
        const found: Target[] = [];
        for (const element of options.root.value.querySelectorAll<HTMLElement>('[data-event-target]')) {
            if (element.closest('[inert], [data-event-ready="false"]')) continue;
            const value = element.dataset.eventTarget ?? '';
            const split = value.indexOf(':');
            const kind = value.slice(0, split) as AdminApplicationEventKind;
            const id = value.slice(split + 1);
            if (split < 1 || !APPLICATION_EVENTS.some(event => event.kind === kind) || !id) continue;
            const existing = previous.get(element);
            const target: Target = existing?.id === id && existing.kind === kind ? existing : { element, kind, id, visible: false, direction: 'down' };
            found.push(target);
            if (target !== existing) {
                clearTimer(element);
                observer.unobserve(element);
                observer.observe(element);
            }
            previous.delete(element);
        }
        for (const target of previous.values()) {
            clearTimer(target.element);
            observer.unobserve(target.element);
        }
        const prunedCursor = Object.fromEntries(
            Object.entries(cursor.value).filter(([kind, element]) => element && found.some(target => target.kind === kind && target.element === element))
        ) as Partial<Record<AdminApplicationEventKind, HTMLElement>>;
        if (Object.keys(prunedCursor).length !== Object.keys(cursor.value).length) cursor.value = prunedCursor;
        if (found.length !== targets.value.length || found.some((target, index) => target !== targets.value[index])) targets.value = found;
    }
    function onInteraction() {
        interacted = true;
        failed.clear();
        for (const target of targets.value) if (!timers.has(target.element)) schedule(target);
    }
    function railOrigins() {
        const root = options.root.value;
        const rail = root?.querySelector<HTMLElement>('[data-event-rail]');
        const bounds = rail?.getBoundingClientRect();
        const origins = new Map<string, { x: number, y: number, offset: number, marker?: DOMRect }>();
        const rows = [];
        for (const slot of root?.querySelectorAll<HTMLElement>('[data-event-slot]') ?? []) {
            const kind = slot.dataset.eventSlot as AdminApplicationEventKind;
            // Align the two icons, independent of the arrow below the rail icon.
            const icon = slot.querySelector('[data-event-icon]')?.getBoundingClientRect();
            if (!kind || !icon?.height || slot.hasAttribute('inert')) continue;
            const marker = root?.querySelector(`[data-section-event="${kind}"]`)?.getBoundingClientRect();
            const origin = {
                x: icon.left + icon.width / 2, y: icon.top + icon.height / 2, offset: 0,
                marker: marker?.height ? marker : undefined
            };
            origins.set(kind, origin);
            if (options.dynamicRail?.value === false || !rail || !bounds || rail.scrollHeight > rail.clientHeight) continue;
            const anchor = origin.marker ?? next(kind)?.element.getBoundingClientRect();
            const desired = anchor ? anchor.top + anchor.height / 2 : Infinity;
            rows.push({ origin, desired, start: slot.offsetTop, height: slot.offsetHeight });
        }
        // Pack markers in form order at either edge. A short rail keeps its native scrollbar.
        if (rail && bounds && rows.length) {
            const gap = parseFloat(getComputedStyle(rail).rowGap) || 0;
            const padding = parseFloat(getComputedStyle(rail).paddingTop) || 0;
            let floor = bounds.top + padding;
            let remaining = rows.reduce((sum, row) => sum + row.height + gap, -gap);
            // Start with all pending events together. Let the stack travel with
            // the scroll until each marker meets its section, including on short pages.
            const scroller = scrollRoot ?? document.scrollingElement;
            const distance = Math.max(0, scroller?.scrollTop ?? window.scrollY);
            const range = scroller ? scroller.scrollHeight - scroller.clientHeight : 0;
            const freeSpace = Math.max(0, bounds.height - 2 * padding - remaining);
            const travel = range > 0 ? distance * Math.max(1, freeSpace / range) : distance;
            const limit = Math.min(bounds.bottom - padding, floor + remaining + travel);
            for (const row of rows.sort((a, b) => a.desired - b.desired)) {
                const ceiling = limit - remaining;
                const top = Math.min(ceiling, Math.max(floor, row.desired - row.height / 2));
                row.origin.y = top + row.height / 2;
                row.origin.offset = top - bounds.top - row.start;
                floor = top + row.height + gap;
                remaining -= row.height + gap;
            }
        }
        return origins;
    }
    function updateGeometry() {
        const viewport = bounds();
        const origins = railOrigins();
        if (origins.size !== offsets.value.size || [...origins].some(([kind, origin]) => offsets.value.get(kind) !== origin.offset)) {
            offsets.value = new Map([...origins].map(([kind, origin]) => [kind, origin.offset]));
        }
        let changed = false;
        for (const target of targets.value) {
            const rect = target.element.getBoundingClientRect();
            let top = Math.max(rect.top, viewport.top);
            let bottom = Math.min(rect.bottom, viewport.bottom);
            for (let parent = target.element.parentElement; parent && parent !== scrollRoot; parent = parent.parentElement) {
                if (/(auto|scroll|hidden|clip)/.test(getComputedStyle(parent).overflowY)) {
                    const clip = parent.getBoundingClientRect();
                    top = Math.max(top, clip.top);
                    bottom = Math.min(bottom, clip.bottom);
                }
            }
            // The section icon can be far above the row used for reading receipts.
            const origin = origins.get(target.kind);
            const anchor = origin?.marker ?? rect;
            const y = origin?.y ?? viewport.top;
            const direction = anchor.bottom < y ? 'up' : anchor.top > y ? 'down' : 'right';
            const angle = origin
                ? Math.atan2(anchor.top + anchor.height / 2 - y, anchor.left + anchor.width / 2 - origin.x) * 180 / Math.PI
                : undefined;
            if (target.direction !== direction || target.angle !== angle) {
                target.angle = angle;
                target.direction = direction;
                changed = true;
            }
            const visible = rect.width > 0 && rect.height > 0 && bottom - top >= Math.min(48, rect.height);
            if (visible !== target.visible) {
                changed = true;
                target.visible = visible;
                schedule(target);
            }
        }
        if (changed) targets.value = [...targets.value];
    }
    function onScroll() {
        if (!frame) frame = requestAnimationFrame(() => {
            frame = 0;
            updateGeometry();
        });
    }
    if (options.dynamicRail) watch(options.dynamicRail, onScroll, { flush: 'post' });
    watch(() => items.value.map(item => item.kind).join(','), onScroll, { flush: 'post' });
    function onVisibility() {
        if (!document.hidden) updateGeometry();
        for (const target of targets.value) schedule(target);
    }
    function focus(kind: AdminApplicationEventKind) {
        scan();
        const target = next(kind);
        if (!target) return false;
        interacted = true;
        cursor.value = { ...cursor.value, [kind]: target.element };
        target.element.setAttribute('tabindex', '-1');
        target.element.focus({ preventScroll: true });
        // Scroll only as far as needed, so the case header stays in view when it can.
        target.element.scrollIntoView({ block: 'nearest', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
        flashEventTarget(target.element);
        // Clicking a pill is an explicit read of this element only.
        void read(target);
        return true;
    }
    watch(options.scope, () => {
        generation++;
        interacted = false;
        seen.value = new Set();
        reading.value = new Set();
        cursor.value = {};
        failed.clear();
        for (const target of targets.value) {
            clearTimer(target.element);
            target.visible = false;
        }
        observer?.disconnect();
        targets.value = [];
        scan();
    }, { flush: 'post' });
    watch(options.snapshot, () => {
        scan();
        for (const target of targets.value) schedule(target);
    }, { flush: 'post' });
    onMounted(() => {
        let parent = options.root.value?.parentElement;
        while (parent) {
            if (/(auto|scroll)/.test(getComputedStyle(parent).overflowY)) {
                scrollRoot = parent;
                break;
            }
            parent = parent.parentElement;
        }
        observer = new IntersectionObserver((entries) => {
            for (const entry of entries) {
                const target = targets.value.find(target => target.element === entry.target);
                if (!target) continue;
                target.visible = entry.isIntersecting && entry.intersectionRect.height >= Math.min(48, entry.boundingClientRect.height);
                schedule(target);
            }
            targets.value = [...targets.value];
            onScroll();
        }, { root: scrollRoot, threshold: [0, 0.1, 0.5, 1] });
        mutations = new MutationObserver((records) => {
            if (records.every(record => record.target instanceof Element && record.target.closest('[data-event-widget-container]'))) return;
            scan();
            onScroll();
        });
        if (options.root.value && typeof ResizeObserver !== 'undefined') {
            resize = new ResizeObserver(onScroll);
            resize.observe(options.root.value);
        }
        if (options.root.value) mutations.observe(options.root.value, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-event-target', 'data-event-ready', 'inert'] });
        scan();
        onScroll();
        window.addEventListener('resize', onScroll);
        for (const type of ['wheel', 'touchmove', 'keydown', 'pointerdown', 'click']) document.addEventListener(type, onInteraction, { capture: true, passive: true });
        document.addEventListener('scroll', onScroll, { capture: true, passive: true });
        document.addEventListener('visibilitychange', onVisibility);
    });
    onScopeDispose(() => {
        generation++;
        cursor.value = {};
        observer?.disconnect();
        mutations?.disconnect();
        resize?.disconnect();
        cancelAnimationFrame(frame);
        for (const target of targets.value) clearTimer(target.element);
        for (const type of ['wheel', 'touchmove', 'keydown', 'pointerdown', 'click']) document.removeEventListener(type, onInteraction, true);
        document.removeEventListener('scroll', onScroll, true);
        window.removeEventListener('resize', onScroll);
        document.removeEventListener('visibilitychange', onVisibility);
    });
    return { items, focus };
}
