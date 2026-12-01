import { z } from 'zod';
import { staffWorkspaceParams } from '../../../../utils/staff-applications';
import {
    DATA_EDIT_REASON_REQUIRED,
    DATA_EDIT_REASON_TOO_LONG,
    DATA_EDIT_TRANSFER_LOCKED
} from '~~/casework-layer/app/utils/application-data-corrections';

const CONFLICT_CODE = 'errors.applications.dataConflict';
const SAVE_REFUSED_CODE = 'errors.applications.saveRefused';
const fieldRefusal = z.object({
    field: z.string().min(1),
    section: z.string().min(1).nullable(),
    entry: z.int().nonnegative().max(Number.MAX_SAFE_INTEGER - 1).nullable(),
    reason: z.enum(['required', 'type', 'pattern', 'min', 'max', 'option', 'length', 'hidden', 'unknown', 'read_only', 'step'])
});

function projectCorrectionRefusal(statusCode: number, upstreamCode: string | undefined, body: string) {
    if (statusCode !== 422 || upstreamCode !== 'application.data_edit_invalid') return;
    let details: unknown;
    try {
        details = JSON.parse(body)?.error?.details;
    } catch {
        return;
    }
    // Drupal stops at the first refusal. Project only the metadata that the editor needs.
    const refusal = fieldRefusal.safeParse(Array.isArray(details) ? details[0] : undefined);
    if (!refusal.success) return;
    const { field, section, entry, reason } = refusal.data;
    if (reason === 'unknown') return { code: 'errors.applications.unknownField' };
    return {
        code: entry === null ? 'errors.applications.fieldRefused' : 'errors.applications.entryRefused',
        field,
        sectionId: section,
        ...(entry === null ? {} : { number: entry + 1 }),
        validationReason: reason
    };
}

function correctionError(statusCode: number, code: string) {
    return createSafeError({ statusCode, message: code, data: { code } });
}

function mapCorrectionError(error: unknown) {
    const { statusCode, data } = (error ?? {}) as {
        statusCode?: number
        data?: { upstreamCode?: unknown, projectedDetails?: ReturnType<typeof projectCorrectionRefusal> }
    };
    const code = data?.upstreamCode;
    if (statusCode === 428 || code === 'application.version_required') return correctionError(409, CONFLICT_CODE);
    switch (statusCode) {
        case 400:
            return correctionError(400, code === DATA_EDIT_REASON_REQUIRED || code === DATA_EDIT_REASON_TOO_LONG
                ? code
                : 'errors.applications.dataInvalid');
        case 401:
            return correctionError(401, 'errors.auth.notAuthenticated');
        case 403:
            return correctionError(403, code === 'csrf.invalid' ? 'errors.auth.csrfInvalid' : 'errors.applications.dataEditNotAllowed');
        case 404:
            return correctionError(404, 'errors.applications.notFound');
        case 409:
            return correctionError(409, code === DATA_EDIT_TRANSFER_LOCKED ? code : CONFLICT_CODE);
        case 413:
            return correctionError(413, 'errors.applications.dataTooLarge');
        case 415:
            return correctionError(415, 'errors.applications.dataInvalid');
        case 422:
            return createSafeError({
                statusCode: 422,
                message: data?.projectedDetails?.code ?? SAVE_REFUSED_CODE,
                data: data?.projectedDetails ?? { code: SAVE_REFUSED_CODE }
            });
        case 423:
            return correctionError(423, 'errors.applications.dataBusy');
        default:
            return correctionError(500, 'errors.applications.updateFailed');
    }
}

export default defineEventHandler(async (event) => {
    await requireStaff(event);
    requireSameOriginRequest(event);
    setPrivateNoStore(event);

    const id = getRouterParam(event, 'id');
    if (!id) throw correctionError(400, 'errors.applications.idMissing');
    validateUuid(id, 'applicationId');

    const body = await readBody<{ data?: unknown, expectedVersion?: unknown, reason?: unknown } | null>(event);
    if (!body?.data || typeof body.data !== 'object' || Array.isArray(body.data)) {
        throw correctionError(400, 'errors.applications.dataInvalid');
    }
    const { data, expectedVersion, reason } = body;
    if (typeof expectedVersion !== 'string' || !expectedVersion) {
        throw correctionError(409, CONFLICT_CODE);
    }
    if (Buffer.byteLength(JSON.stringify(data)) > 1_048_576) {
        throw correctionError(413, 'errors.applications.dataTooLarge');
    }

    const workspace = await resolveRequiredAdminWorkspace(event);
    const response = await drupalSessionFetch<{ meta: { version: string } }>(
        event,
        `/api/v1/staff/applications/${id}/data?${staffWorkspaceParams(workspace)}`,
        { method: 'PATCH', json: true, body: { expectedVersion, data, reason }, projectErrorDetails: projectCorrectionRefusal }
    ).catch((error: unknown) => {
        throw mapCorrectionError(error);
    });

    return { success: true, version: response.meta.version };
});
