import { staffMessagesPath } from '#shared/staff-message-path';
import { requireStaffMessageContext, requestStaffMessageApi } from '../../../../utils/staff-application-messages';

interface StaffMessage {
    id: string
    body: string
    authorRole: 'staff' | 'citizen'
    visibility: 'public' | 'internal'
    createdAt: string
    attachments: Array<{ id: string, filename: string, size: number }>
}

export default defineEventHandler(async (event) => {
    const { applicationId, path, query } = await requireStaffMessageContext(event, true);
    const response = await requestStaffMessageApi(event, path('messages'), 'list');
    const { data } = await response.json<{ data: StaffMessage[] }>();
    return data.map(({ id, body, authorRole, visibility, createdAt, attachments }) => ({
        id,
        uuid: id,
        body,
        authorRole,
        visibility,
        createdAt,
        attachments: attachments.map(file => ({
            id: file.id,
            filename: file.filename,
            size: file.size,
            url: `${staffMessagesPath(applicationId)}/${id}/attachments/${file.id}/download?${query}`
        }))
    }));
});
