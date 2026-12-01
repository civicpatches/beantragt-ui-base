import { fetchStaffApplicationDetail, staffWorkspaceParams } from '../../../../../utils/staff-applications';
import {
    DATA_EDIT_HISTORY_CURSOR_INVALID,
    type ApplicationDataCorrection,
    type ApplicationDataCorrectionPage
} from '~~/casework-layer/app/utils/application-data-corrections';

function invalidCursor() {
    return createSafeError({ statusCode: 400, message: DATA_EDIT_HISTORY_CURSOR_INVALID, data: { code: DATA_EDIT_HISTORY_CURSOR_INVALID } });
}

/** The default request reads event counts. Correction history requires an explicit opt-in. */
export default defineEventHandler(async (event) => {
    await requireStaff(event);
    setPrivateNoStore(event);
    const id = getRouterParam(event, 'id');
    if (!id) throw createSafeError({ statusCode: 400, message: 'errors.applications.idMissing' });
    validateUuid(id, 'applicationId');
    const workspace = await resolveRequiredAdminWorkspace(event);
    const query = getQuery(event);
    if (query.includeDataCorrections !== '1') {
        const { events } = await fetchStaffApplicationDetail(event, workspace, id, { eventsOnly: true });
        return { meta: { events } };
    }

    const before = query.dataCorrectionsBefore;
    if (before !== undefined && typeof before !== 'string') throw invalidCursor();
    const params = staffWorkspaceParams(workspace);
    if (before !== undefined) params.set('before', before);

    const response = await drupalSessionFetch<{
        data: ApplicationDataCorrection[]
        meta: { nextBefore: string | null }
    }>(event, `/api/v1/staff/applications/${id}/data-corrections?${params}`, { json: true }).catch((error: unknown) => {
        const failure = error as { statusCode?: number, data?: { upstreamCode?: unknown } } | undefined;
        if (before !== undefined && failure?.statusCode === 400 && failure.data?.upstreamCode === 'request.invalid') {
            throw invalidCursor();
        }
        throw error;
    });

    const meta: ApplicationDataCorrectionPage = {
        dataCorrections: response.data.map(({ id, timestamp, author, reason, changes }) => ({
            id,
            timestamp,
            author: author && { name: author.name },
            reason,
            changes
        })),
        dataCorrectionsNextBefore: response.meta.nextBefore
    };
    return { meta };
});
