import { readBoundedBodyBytes } from '../../../../../utils/bounded-body';
import { messageError, requireStaffMessageContext, requestStaffMessageApi } from '../../../../../utils/staff-application-messages';

export default defineEventHandler(async (event) => {
    const { path } = await requireStaffMessageContext(event);
    // Allow room for the multipart envelope while bounding the bytes buffered by Nuxt.
    const body = await readBoundedBodyBytes(event, 10 * 1024 * 1024 + 64_000, () => {
        throw messageError(413, 'errors.attachments.fileTooLarge');
    });
    const response = await requestStaffMessageApi(event, path('message-attachments'), 'upload', {
        body,
        contentType: getHeader(event, 'content-type')
    });
    const { data: { id, filename } } = await response.json<{ data: { id: string, filename: string } }>();
    return { id, filename };
});
