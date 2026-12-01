import type { H3Event } from 'h3';
import { buildDrupalRequestHeaders, drupalSessionRequest, fetchCsrfToken, invalidateCsrfToken, requireStaff } from '~~/server/utils/auth';
import { rateLimitCaseRead } from '~~/server/utils/case-read';
import { createSafeError } from '~~/server/utils/error-handling';
import { requireSameOriginRequest, setPrivateNoStore } from '~~/server/utils/request-security';
import { validateUuid } from '~~/server/utils/validation';
import { resolveRequiredAdminWorkspace } from './admin-workspace';
import { staffWorkspaceParams } from './staff-applications';

type Operation = 'list' | 'send' | 'upload' | 'download';

const errorKeys: Readonly<Record<string, string>> = {
    'auth.required': 'errors.auth.notAuthenticated',
    'auth.ambiguous': 'errors.auth.accessDenied',
    'auth.unsupported_profile': 'errors.auth.accessDenied',
    'csrf.invalid': 'errors.auth.csrfInvalid',
    'permission.denied': 'errors.auth.accessDenied',
    'workspace.required': 'errors.workspace.required',
    'workspace.forbidden': 'errors.auth.accessDenied',
    'workspace.not_found': 'errors.workspace.notFound',
    'application.forbidden': 'errors.auth.accessDenied',
    'application.not_found': 'errors.applications.notFound',
    'application.version_conflict': 'errors.admin.statusConflict',
    'application.version_required': 'errors.admin.statusConflict',
    'application.locked': 'errors.applications.dataBusy',
    'request.idempotency_conflict': 'errors.comments.deliveryUnconfirmed',
    'request.idempotency_key_required': 'errors.comments.invalidRequest',
    'attachment.claim_invalid': 'errors.attachments.invalidRequest',
    'attachment.claim_locked': 'errors.applications.dataBusy',
    'attachment.tenant_storage_quota_locked': 'errors.applications.dataBusy',
    'attachment.tenant_storage_quota_exceeded': 'errors.attachments.tenantStorageQuotaExceeded',
    'attachment.file_too_large': 'errors.attachments.fileTooLarge',
    'attachment.unsupported_file_type': 'errors.attachments.unsupportedType',
    'attachment.mime_mismatch': 'errors.attachments.unsupportedType',
    'attachment.quarantined': 'errors.attachments.quarantined',
    'attachment.not_found': 'errors.attachments.notFound',
    'attachment.save_failed': 'errors.attachments.uploadFailed',
    'comment.save_failed': 'errors.comments.sendFailed',
    'rate_limited': 'errors.rateLimit.tooManyRequests'
};

const operationErrors = {
    list: 'errors.comments.loadFailed',
    send: 'errors.comments.sendFailed',
    upload: 'errors.attachments.uploadFailed',
    download: 'errors.attachments.notFound'
} as const;

interface StaffError {
    error?: { code?: string, message?: string }
}

export function messageError(statusCode: number, code: string, params = {}) {
    return createSafeError({ statusCode, message: code, data: { code, ...params } });
}

export async function requireStaffMessageContext(event: H3Event, rateLimitRead = false) {
    setPrivateNoStore(event);
    requireSameOriginRequest(event);
    if (rateLimitRead) await rateLimitCaseRead(event, requireStaff);
    else await requireStaff(event);
    const applicationId = validateUuid(getRouterParam(event, 'id'), 'applicationId');
    const workspace = await resolveRequiredAdminWorkspace(event);
    const query = staffWorkspaceParams(workspace).toString();
    return {
        applicationId,
        query,
        path: (resource: string) => `/api/v1/staff/applications/${applicationId}/${resource}?${query}`
    };
}

function invalidRequestKey(operation: Operation, detail: string | undefined, body: Buffer | undefined) {
    if (operation === 'upload') return 'errors.attachments.fileMissing';
    if (operation === 'send' && detail?.startsWith('Text must be at most 5000 characters') && body) {
        const { text } = JSON.parse(body.toString('utf8')) as { text: string };
        return Array.from(text).length > 5000 ? 'errors.comments.bodyTooLong' : 'errors.comments.bodyEmpty';
    }
    return 'errors.comments.invalidRequest';
}

export async function requestStaffMessageApi(
    event: H3Event,
    path: string,
    operation: Operation,
    options: { body?: Buffer, contentType?: string, idempotencyKey?: string } = {}
) {
    const { body, contentType, idempotencyKey } = options;
    const cookieHeader = getHeader(event, 'cookie') || '';
    const headers = buildDrupalRequestHeaders(event, {
        cookieHeader,
        contentType,
        accept: operation === 'download' ? 'application/octet-stream, application/json' : 'application/json'
    });
    const write = operation === 'send' || operation === 'upload';
    if (write) headers['X-CSRF-Token'] = await fetchCsrfToken(cookieHeader, event);
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;

    const request = () => drupalSessionRequest(event, path, {
        method: write ? 'POST' : 'GET',
        headers,
        body,
        redirect: 'manual'
    });
    // A lost upstream response can be replayed with the same key and bytes.
    const response = await (idempotencyKey ? request().catch(request) : request()).catch(() => {
        throw messageError(502, operation === 'send' ? 'errors.comments.deliveryUnconfirmed' : operationErrors[operation]);
    });
    if (response.ok) return response;

    const payload = await response.json<StaffError>().catch(() => null);
    const refusal = payload?.error?.code;
    const status = response.status;
    if (write && status === 403 && refusal === 'csrf.invalid') invalidateCsrfToken(cookieHeader);
    const mapped = refusal && Object.hasOwn(errorKeys, refusal) ? errorKeys[refusal] : undefined;
    if (status === 428) throw messageError(409, 'errors.admin.statusConflict');
    if (status === 423) throw messageError(423, 'errors.applications.dataBusy');
    if (status === 429) {
        const delay = response.headers['retry-after'];
        const seconds = typeof delay === 'string' && /^\d{1,5}$/u.test(delay) ? Number(delay) : 60;
        throw messageError(429, 'errors.rateLimit.tooManyRequests', { seconds });
    }
    if (refusal === 'request.invalid' || refusal === 'request.unsupported_media_type') {
        throw messageError(status, invalidRequestKey(operation, payload?.error?.message, body));
    }
    const code = mapped ?? (status === 413 && operation === 'upload' ? 'errors.attachments.fileTooLarge' : operationErrors[operation]);
    throw messageError(status >= 400 ? status : 502, code);
}
