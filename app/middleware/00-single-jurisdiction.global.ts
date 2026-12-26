import { useSingleJurisdiction } from '~/composables/useSingleJurisdiction';
import { RESERVED_TOP_LEVEL_SEGMENTS } from '../../scripts/ui-mode/workspace-route-segments.mjs';
import { publicJurisdictionConfigEndpoint } from '~/utils/public-jurisdiction-config';
import { legacySingleJurisdictionTarget, publicWorkspaceFromRoute } from '~/utils/public-form-path';

export default defineNuxtRouteMiddleware(async (to) => {
    const singleJurisdiction = useSingleJurisdiction();
    if (!singleJurisdiction) {
        if (to.name === 'single-jurisdiction-content') {
            throw createError({ statusCode: 404, statusMessage: 'Page not found', fatal: true });
        }
        return;
    }

    // Vue Router keeps redirectedFrom on the canonical navigation too.
    const target = legacySingleJurisdictionTarget(to.fullPath, singleJurisdiction);
    if (target === null || (to.matched.some(record => record.path.startsWith('/:workspace/:organisation')) && !target)) {
        throw createError({ statusCode: 404, statusMessage: 'Workspace not found', fatal: true });
    }
    if (target) return navigateTo(target, { replace: true });
    if (to.path === '/') return navigateTo({ path: '/start', query: to.query, hash: to.hash }, { replace: true });

    const { organisationSlug } = publicWorkspaceFromRoute(to, singleJurisdiction);
    if (to.matched.some(record => record.path.startsWith('/:workspace'))
      && (!organisationSlug || organisationSlug === 'tenant-reserved' || RESERVED_TOP_LEVEL_SEGMENTS.has(organisationSlug))) {
        throw createError({ statusCode: 404, statusMessage: 'Workspace not found', fatal: true });
    }

    // Document requests are checked by Nitro. Check scoped SPA transitions
    // through the existing public config endpoint, using its HTTP cache.
    if (!organisationSlug || useNuxtApp().isHydrating) return;
    const endpoint = publicJurisdictionConfigEndpoint(singleJurisdiction, organisationSlug);
    if (!endpoint) return;
    try {
        await $fetch(endpoint);
    } catch (error) {
        if ((error as { statusCode?: number })?.statusCode !== 404) return;
        throw createError({ statusCode: 404, statusMessage: 'Workspace not found', fatal: true });
    }
});
