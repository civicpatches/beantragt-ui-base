import { isRobotsNoindex } from '#shared/robots';
import { isUnknownNonPagePath } from '../utils/public-robots';

/**
 * Answers unknown non-page paths (`/.well-known/*`, `/llms.txt`,
 * `/llms-full.txt`, unshipped static file probes) with a plain 404 instead of
 * the SPA HTML shell and without applying workspace rate limits.
 *
 * Also adds `X-Robots-Tag: noindex, nofollow` on non-indexed installations so
 * search engines respect the setting before client JavaScript runs.
 */
export default defineEventHandler((event) => {
    const config = useRuntimeConfig(event);
    const url = getRequestURL(event);
    const base = (config.app?.baseURL || '/').replace(/\/$/u, '');
    if (base && url.pathname !== base && !url.pathname.startsWith(`${base}/`)) return;
    const pathname = url.pathname.slice(base.length) || '/';

    if (isRobotsNoindex(config.public?.robotsNoindex) && pathname !== '/robots.txt') {
        setHeader(event, 'X-Robots-Tag', 'noindex, nofollow');
    }

    const method = getMethod(event).toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') return;
    if (!isUnknownNonPagePath(pathname)) return;

    setResponseStatus(event, 404, 'Not Found');
    setHeader(event, 'Content-Type', 'text/plain; charset=utf-8');
    setHeader(event, 'Cache-Control', 'private, no-store, max-age=0');
    return method === 'HEAD' ? '' : 'Not Found\n';
});
