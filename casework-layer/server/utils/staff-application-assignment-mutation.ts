import type { H3Event } from 'h3';
import { setPrivateNoStore } from '~~/server/utils/request-security';
import { staffWorkspaceParams } from './staff-applications';

const mutationSettings = {
    assignment: {
        method: 'PUT',
        conflict: 'errors.admin.assignmentConflict',
        invalid: 'errors.admin.assignmentUpdateFailed',
        ineligible: 'errors.admin.assignmentTargetIneligible',
        failed: 'errors.admin.assignmentUpdateFailed'
    },
    delegation: {
        method: 'POST',
        conflict: 'errors.admin.delegationConflict',
        invalid: 'errors.admin.delegationInvalidRequest',
        ineligible: 'errors.admin.delegationTargetIneligible',
        failed: 'errors.admin.delegationFailed'
    }
} as const;

type Operation = keyof typeof mutationSettings;
const NOTE_REQUIRED_CODE = 'errors.admin.delegationNoteRequired';

interface StaffAssignmentMutationResponse {
    data: {
        notifications: Array<{
            key: 'assignment_alert' | 'delegation_alert'
            recipient_kind: 'person' | 'org_mailbox' | null
            status: string
        }>
    }
    meta: { version: string }
}

function mutationError(statusCode: number, code: string) {
    return createSafeError({ statusCode, message: code, data: { code } });
}

function mapMutationError(error: unknown, operation: Operation) {
    const settings = mutationSettings[operation];
    const { statusCode, data } = (error ?? {}) as {
        statusCode?: number
        data?: { upstreamCode?: unknown, detail?: unknown }
    };
    switch (statusCode) {
        case 400:
            if (operation === 'delegation' && data?.upstreamCode === 'request.invalid' && data.detail === 'Delegation note is required.') {
                return mutationError(400, NOTE_REQUIRED_CODE);
            }
            return mutationError(400, settings.invalid);
        case 401:
            return mutationError(401, 'errors.auth.notAuthenticated');
        case 403:
            return mutationError(403, data?.upstreamCode === 'csrf.invalid' ? 'errors.auth.csrfInvalid' : 'errors.admin.accessDenied');
        case 404:
            return mutationError(404, 'errors.applications.notFound');
        case 409:
        case 428:
            return mutationError(409, settings.conflict);
        case 415:
            return mutationError(415, settings.invalid);
        case 422:
            return mutationError(422, data?.upstreamCode === `${operation}.invalid` ? settings.ineligible : settings.failed);
        case 423:
            return mutationError(423, 'errors.applications.dataBusy');
        case 503:
            return mutationError(503, settings.failed);
        default:
            return mutationError(500, settings.failed);
    }
}

export async function mutateStaffApplicationAssignment(event: H3Event, operation: Operation) {
    await requireStaff(event);
    requireSameOriginRequest(event);
    setPrivateNoStore(event);

    const id = getRouterParam(event, 'id');
    if (!id) throw mutationError(400, 'errors.applications.idMissing');
    validateUuid(id, 'applicationId');

    const settings = mutationSettings[operation];
    const body = await readBody<{
        expectedVersion?: unknown
        assigneeId?: unknown
        teamId?: unknown
        targetOrgUuid?: unknown
        note?: unknown
    } | null>(event);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
        throw mutationError(400, settings.invalid);
    }
    const { expectedVersion, note } = body;
    if (typeof expectedVersion !== 'string' || !expectedVersion) {
        throw mutationError(409, settings.conflict);
    }

    const workspace = await resolveRequiredAdminWorkspace(event);
    const response = await drupalSessionFetch<StaffAssignmentMutationResponse>(
        event,
        `/api/v1/staff/applications/${id}/${operation}?${staffWorkspaceParams(workspace)}`,
        {
            method: settings.method,
            json: true,
            body: {
                expectedVersion,
                note,
                ...(operation === 'assignment'
                    ? { assigneeId: body.assigneeId, teamId: body.teamId }
                    : { targetOrganisationId: body.targetOrgUuid })
            }
        }
    ).catch((error: unknown) => {
        throw mapMutationError(error, operation);
    });

    return {
        success: true,
        version: response.meta.version,
        notifications: response.data.notifications.map(({ key, recipient_kind, status }) => ({ key, recipient_kind, status }))
    };
}
