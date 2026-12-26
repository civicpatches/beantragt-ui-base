import type { H3Event } from 'h3';

/** Authorize a related citizen resource against the configured jurisdiction. */
export async function assertSingleJurisdictionApplication(event: H3Event, uuid: string | undefined): Promise<void> {
    const jurisdiction = useRuntimeConfig(event).public?.singleJurisdiction;
    if (!jurisdiction) return;

    const id = validateUuid(uuid, 'applicationId');
    const query = new URLSearchParams({ jurisdiction });
    const cookieHeader = getHeader(event, 'cookie') || '';
    const response = await drupalSessionRequest(event, `/api/citizen/applications/${id}?${query}`, {
        headers: buildDrupalRequestHeaders(event, { accept: 'application/json', cookieHeader })
    });
    if (response.ok) return;

    const statusCode = response.status === 403 ? 404 : response.status;
    throw createSafeError({
        statusCode,
        message: 'errors.applications.notFound',
        data: { code: 'errors.applications.notFound' }
    });
}
