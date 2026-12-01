import { validateUuid } from '~~/server/utils/validation';
import { requireStaffMessageContext, requestStaffMessageApi } from '~~/casework-layer/server/utils/staff-application-messages';

export default defineEventHandler(async (event) => {
    const { path } = await requireStaffMessageContext(event);
    const messageId = validateUuid(getRouterParam(event, 'messageId'), 'messageId');
    const fileId = validateUuid(getRouterParam(event, 'fileId'), 'fileId');
    const response = await requestStaffMessageApi(event, path(`messages/${messageId}/attachments/${fileId}/file`), 'download');
    const headers = new Headers({
        'Cache-Control': 'private, no-store',
        'Content-Security-Policy': 'sandbox; default-src \'none\'',
        'X-Content-Type-Options': 'nosniff'
    });
    const type = response.headers['content-type'];
    const disposition = response.headers['content-disposition'];
    headers.set('Content-Type', typeof type === 'string' ? type : 'application/octet-stream');
    headers.set('Content-Disposition', typeof disposition === 'string' && /^attachment(?:;|$)/iu.test(disposition) ? disposition : 'attachment');
    return new Response(await response.arrayBuffer(), { headers });
});
