/**
 * Interprets the runtime switch (`NUXT_PUBLIC_ROBOTS_NOINDEX`) that turns an
 * installation into a non-indexed deployment such as the public demo.
 */
export function isRobotsNoindex(value: unknown): boolean {
    if (typeof value === 'boolean') return value;
    if (typeof value === 'number') return value === 1;
    if (typeof value !== 'string') return false;
    const normalized = value.trim().toLowerCase();
    return normalized === 'true' || normalized === '1' || normalized === 'yes';
}

export function robotsMetaContent(noindex: boolean): 'noindex, nofollow' | 'index, follow' {
    return noindex ? 'noindex, nofollow' : 'index, follow';
}
