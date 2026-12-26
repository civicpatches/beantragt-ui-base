import { BRANDING_FONT_MAX_BYTES } from '#shared/jurisdiction-branding';
import { readBoundedBodyBytes } from '~~/server/utils/bounded-body';
import { createSafeError } from '~~/server/utils/error-handling';
import { safeErrorFromDrupal, validateJurisdictionIdentifier } from '~~/server/utils/jurisdiction-settings';
import { requireSameOriginRequest, setPrivateNoStore } from '~~/server/utils/request-security';

const FALLBACK_CODE = 'errors.admin.branding.fonts.uploadFailed';

export default defineEventHandler(async (event) => {
    requireSameOriginRequest(event);
    setPrivateNoStore(event);
    await requireAdmin(event);
    checkRateLimit(getClientIp(event), 'admin', event);

    const jurisdiction = validateJurisdictionIdentifier(getRouterParam(event, 'jurisdiction'));
    const contentType = getHeader(event, 'content-type');
    if (!contentType?.toLowerCase().startsWith('multipart/form-data;')) {
        const code = 'errors.admin.branding.fonts.singleFileRequired';
        throw createSafeError({ statusCode: 400, message: code, data: { code } });
    }
    const body = await readBoundedBodyBytes(event, BRANDING_FONT_MAX_BYTES + 16 * 1024, () => {
        const code = 'errors.admin.branding.fonts.tooLarge';
        throw createSafeError({ statusCode: 413, message: code, data: { code } });
    });
    const cookieHeader = getHeader(event, 'cookie') || '';
    const headers = buildDrupalRequestHeaders(event, { accept: 'application/json', contentType, cookieHeader });
    headers['X-CSRF-Token'] = await fetchCsrfToken(cookieHeader, event);
    const response = await drupalSessionRequest(
        event,
        `/api/admin/jurisdictions/${encodeURIComponent(jurisdiction)}/settings/branding/fonts`,
        { method: 'POST', headers, body }
    );
    if (!response.ok) {
        throw safeErrorFromDrupal(response.status, await response.text().catch(() => ''), FALLBACK_CODE, 'branding');
    }
    return await response.json();
});
