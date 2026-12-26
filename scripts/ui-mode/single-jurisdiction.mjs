import { RESERVED_TOP_LEVEL_SEGMENTS } from './workspace-route-segments.mjs';

const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,126}[a-z0-9])?$/u;

export function parseSingleJurisdiction(slug = '', defaultWorkspace = '') {
    if (slug && (slug === 'tenant-reserved' || /^[0-9]{1,12}$/u.test(slug) || !SLUG.test(slug) || slug !== slug.trim())) {
        throw new Error('NUXT_PUBLIC_SINGLE_JURISDICTION must be a lowercase jurisdiction slug other than tenant-reserved.');
    }
    if (RESERVED_TOP_LEVEL_SEGMENTS.has(slug) || slug === 'dashboard') {
        throw new Error('NUXT_PUBLIC_SINGLE_JURISDICTION must not collide with a frontend route.');
    }
    if (slug && defaultWorkspace) {
        throw new Error('NUXT_PUBLIC_SINGLE_JURISDICTION and NUXT_PUBLIC_DEFAULT_WORKSPACE cannot be used together.');
    }
    return slug;
}
