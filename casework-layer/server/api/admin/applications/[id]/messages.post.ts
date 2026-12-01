import { createHash } from 'node:crypto';
import { validateUuid } from '~~/server/utils/validation';
import { readBoundedBodyBytes } from '../../../../utils/bounded-body';
import { messageError, requireStaffMessageContext, requestStaffMessageApi } from '../../../../utils/staff-application-messages';

export default defineEventHandler(async (event) => {
    const { path } = await requireStaffMessageContext(event);
    const actionId = validateUuid(getHeader(event, 'x-beantragt-message-action'), 'actionId');
    const idempotencyKey = createHash('sha256').update(actionId.toLowerCase()).digest('hex');
    const body = await readBoundedBodyBytes(event, 64 * 1024, () => {
        throw messageError(413, 'errors.comments.bodyTooLong');
    });
    const response = await requestStaffMessageApi(event, path('messages'), 'send', {
        body,
        contentType: getHeader(event, 'content-type'),
        idempotencyKey
    });
    const { data: { id, statusChanged, statusId } } = await response.json<{
        data: { id: string, statusChanged: boolean, statusId: string | null }
    }>().catch(() => {
        throw messageError(502, 'errors.comments.deliveryUnconfirmed');
    });
    return { data: { id, statusChanged, statusId } };
});
