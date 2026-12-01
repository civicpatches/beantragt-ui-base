const visibilityCheckInterval = 5 * 60 * 1000;
const attemptedBuildPairsKey = 'beantragt:reload-build-pairs';

export default defineNuxtPlugin((nuxtApp) => {
    if (import.meta.dev) return;

    const router = useRouter();
    const { app } = useRuntimeConfig();
    const chunkErrors = new Set<unknown>();
    let advertisedBuildId: string | undefined;
    let nextVisibilityCheck = 0;

    const publicBase = (app.cdnURL || app.baseURL).replace(/\/+$/, '');
    const assetsDir = app.buildAssetsDir.replace(/^\/+|\/+$/g, '');
    const latestManifest = `${publicBase}/${assetsDir ? `${assetsDir}/` : ''}builds/latest.json`;

    async function fetchLatestManifest(now: number) {
        const response = await fetch(`${latestManifest}?t=${now}`);
        if (response.ok) return response.json();
    }

    function isNewBuild(id: unknown): id is string {
        return typeof id === 'string' && id !== '' && id !== app.buildId;
    }

    const removeHook = nuxtApp.hook('app:manifest:update', async (meta) => {
        if (meta) {
            if (isNewBuild(meta.id)) advertisedBuildId = meta.id;
            return;
        }

        try {
            const manifest = await nuxtApp.runWithContext(getAppManifest);
            if (isNewBuild(manifest.id)) {
                advertisedBuildId = manifest.id;
                return;
            }
        } catch {
            // The running build's manifest may already have been removed.
        }

        // Nuxt's payload hook omits the ID. The app manifest can still describe the running build.
        try {
            const latest = await fetchLatestManifest(Date.now());
            if (isNewBuild(latest?.id)) advertisedBuildId = latest.id;
        } catch {
            // Try again on the next visibility check.
        }
    });

    function tryReload(path: string) {
        try {
            // Match Nuxt's path and expiry check so a suppressed reload leaves navigation alone.
            const marker = JSON.parse(sessionStorage.getItem('nuxt:reload') || '{}');
            if (marker?.path === path && !(marker.expires < Date.now())) return false;
        } catch {
            // Nuxt also proceeds when the marker cannot be read.
        }

        if (advertisedBuildId) {
            try {
                const pair = JSON.stringify([app.buildId, advertisedBuildId]);
                const attempts: string[] = JSON.parse(sessionStorage.getItem(attemptedBuildPairsKey) || '[]');
                if (attempts.includes(pair)) return false;
                sessionStorage.setItem(attemptedBuildPairsKey, JSON.stringify([...attempts, pair]));
            } catch {
                // Reload as usual when session storage is unavailable.
            }
        }

        reloadNuxtApp({ path, persistState: false });
        return true;
    }

    const removeChunkErrorHook = nuxtApp.hook('app:chunkError', ({ error }) => {
        chunkErrors.add(error);
    });
    const removeRouterErrorHandler = router.onError((error, to) => {
        if (chunkErrors.has(error)) {
            tryReload(router.resolve(to.fullPath).href);
        }
    });

    const removeChunkErrorClear = router.beforeEach(() => {
        chunkErrors.clear();
    });
    const removeGuard = router.beforeResolve((to, from) => {
        if (!advertisedBuildId || to.path === from.path) return;
        // A parameter change on the same form record does not run its leave guard.
        if (from.matched.some(record => /\/form\/:id(?:\(\))?$/.test(record.path) && to.matched.includes(record))) return;

        if (tryReload(router.resolve(to.fullPath).href)) return false;
    });

    async function checkOnVisible() {
        if (document.visibilityState !== 'visible') return;
        const now = Date.now();
        if (now < nextVisibilityCheck) return;
        nextVisibilityCheck = now + visibilityCheckInterval;

        try {
            const manifest = await fetchLatestManifest(now);
            if (isNewBuild(manifest?.id) && manifest.id !== advertisedBuildId) {
                await nuxtApp.callHook('app:manifest:update', manifest);
            }
        } catch {
            // A failed check leaves the current build running.
        }
    }

    document.addEventListener('visibilitychange', checkOnVisible);
    nuxtApp.vueApp.onUnmount(() => {
        document.removeEventListener('visibilitychange', checkOnVisible);
        removeHook();
        removeChunkErrorHook();
        removeRouterErrorHandler();
        removeChunkErrorClear();
        removeGuard();
    });
});
