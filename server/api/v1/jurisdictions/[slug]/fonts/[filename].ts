import { BRANDING_FONT_FILENAME_PATTERN } from '#shared/jurisdiction-branding';
import { createSafeError } from '../../../../../utils/error-handling';
import { validatePublicJurisdictionSlug } from '../../../../../utils/jurisdiction-settings';

function fontError(statusCode: number, code: string): never {
    throw createSafeError({ statusCode, message: code, data: { code } });
}

/** Same-origin delivery of the public v1 font. Drupal decides whether it is assigned and published. */
export default defineEventHandler(async (event) => {
    setHeader(event, 'Cache-Control', 'private, no-store');
    assertMethod(event, 'GET', true);
    checkRateLimit(getClientIp(event), 'schema_fetch', event);
    const slug = validatePublicJurisdictionSlug(getRouterParam(event, 'slug'));
    const filename = getRouterParam(event, 'filename');
    if (!filename || !BRANDING_FONT_FILENAME_PATTERN.test(filename)) fontError(404, 'jurisdiction.not_found');
    const { apiBase } = useRuntimeConfig();
    if (!apiBase) fontError(500, 'errors.server.configuration');

    const method = event.method;
    let upstream: Response;
    try {
        upstream = await fetch(`${apiBase}/api/v1/jurisdictions/${encodeURIComponent(slug)}/fonts/${filename}`, {
            method,
            headers: { Accept: 'font/woff2' },
            redirect: 'error',
            signal: AbortSignal.timeout(10_000)
        });
    } catch {
        fontError(502, 'errors.jurisdiction.configLoadFailed');
    }

    if (upstream.status !== 200 || upstream.headers.get('content-type') !== 'font/woff2') {
        await upstream.body?.cancel();
        if (upstream.status === 404 || upstream.status === 403) fontError(404, 'jurisdiction.not_found');
        if (upstream.status === 429) fontError(429, 'errors.rateLimit.tooManyRequests');
        fontError(502, 'errors.jurisdiction.configLoadFailed');
    }
    const headers = {
        'Content-Type': 'font/woff2',
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'public, max-age=31536000, immutable'
    };
    setHeader(event, 'Cache-Control', headers['Cache-Control']);
    return new Response(method === 'HEAD' ? null : upstream.body, { headers });
});
