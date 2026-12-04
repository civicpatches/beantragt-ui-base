/** Internal Phase 2 bridge for the attachment list and its background refresh. */
import { requireSameOriginRequest, setPrivateNoStore } from '~~/server/utils/request-security';
import { fetchLegacyApplicationAttachments } from '../../../../../utils/legacy-application-attachments';
import { fetchStaffApplicationEvents } from '../../../../../utils/staff-applications';

export default defineEventHandler(async (event) => {
    await requireStaff(event);
    requireSameOriginRequest(event);
    setPrivateNoStore(event);

    const id = validateUuid(getRouterParam(event, 'id'), 'applicationId');
    const workspace = await resolveRequiredAdminWorkspace(event);
    // Take the event snapshot before loading the rows they refer to.
    const events = await fetchStaffApplicationEvents(event, workspace, id);
    const attachmentMeta = await fetchLegacyApplicationAttachments(event, id);

    return { meta: { ...attachmentMeta, events } };
});
