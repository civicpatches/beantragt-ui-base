import { computed, onMounted, onScopeDispose, ref } from 'vue';

export type EventRailMode = 'off' | 'static' | 'dynamic';

export function normalizeEventRailMode(value: unknown): EventRailMode {
    return value === 'static' || value === 'off' ? value : 'dynamic';
}

/** Keep the saved tenant preference intact when a user requests less motion. */
export function useEventRailMode(preference: () => unknown) {
    const reduced = ref(true);
    let query: MediaQueryList | undefined;
    function update() {
        reduced.value = query?.matches ?? true;
    }
    onMounted(() => {
        query = window.matchMedia?.('(prefers-reduced-motion: reduce)');
        update();
        query?.addEventListener?.('change', update);
    });
    onScopeDispose(() => query?.removeEventListener?.('change', update));
    const mode = computed(() => normalizeEventRailMode(preference()));
    return {
        enabled: computed(() => mode.value !== 'off'),
        dynamic: computed(() => mode.value === 'dynamic' && !reduced.value)
    };
}
