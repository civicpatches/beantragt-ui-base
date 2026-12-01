import type { H3Event } from 'h3';
import { staffWorkspaceParams } from './staff-applications';

interface WorkflowMutationBody {
    expectedVersion?: string
    statusId?: string
    attributes?: Record<string, unknown>
    note?: string
    publicRejectionReason?: string
    dueDate?: string | null
}

type WorkflowOperation = 'transitions' | 'status-rollback' | 'status-correction' | 'deadline';

const failureCodes: Record<WorkflowOperation, string> = {
    'transitions': 'errors.admin.statusUpdateFailed',
    'status-rollback': 'errors.admin.statusRollbackFailed',
    'status-correction': 'errors.admin.statusCorrectionFailed',
    'deadline': 'errors.admin.deadlineUpdateFailed'
};

function workflowError(statusCode: number, code: string) {
    return createSafeError({ statusCode, message: code, data: { code } });
}

function mutationError(error: unknown, operation: WorkflowOperation, conflictCode: string) {
    const { statusCode, data } = (error ?? {}) as { statusCode?: number, data?: { upstreamCode?: unknown } };
    if (statusCode === 428 || data?.upstreamCode === 'application.version_required') {
        return workflowError(409, conflictCode);
    }
    switch (statusCode) {
        case 400:
            return workflowError(400, 'errors.validation.invalidField');
        case 401:
            return workflowError(401, 'errors.auth.notAuthenticated');
        case 403:
            return workflowError(403, data?.upstreamCode === 'csrf.invalid' ? 'errors.auth.csrfInvalid' : 'errors.admin.accessDenied');
        case 404:
            return workflowError(404, 'errors.applications.notFound');
        case 409:
            return workflowError(409, conflictCode);
        case 413:
            return workflowError(413, 'errors.validation.payloadTooLarge');
        case 422: {
            const code = data?.upstreamCode;
            if (code === 'workflow.rollback_target_not_in_workflow') {
                return workflowError(422, 'errors.admin.statusRollbackTargetNotInWorkflow');
            }
            return workflowError(422, code === 'workflow.attributes_invalid' ? 'errors.validation.invalidField' : failureCodes[operation]);
        }
        case 423:
            return workflowError(423, 'errors.applications.dataBusy');
        default:
            return workflowError(operation === 'deadline' ? 502 : 500, failureCodes[operation]);
    }
}

export async function mutateStaffApplicationWorkflow(event: H3Event, operation: WorkflowOperation) {
    await requireStaff(event);
    requireSameOriginRequest(event);
    setPrivateNoStore(event);

    const id = getRouterParam(event, 'id');
    if (!id) throw workflowError(400, 'errors.applications.idMissing');
    validateUuid(id, 'applicationId');

    const body = await readBody<WorkflowMutationBody | null>(event) ?? {};
    const deadline = operation === 'deadline';
    const conflictCode = deadline ? 'errors.admin.deadlineConflict' : 'errors.admin.statusConflict';
    const hasTarget = operation === 'transitions' || operation === 'status-correction';
    if (hasTarget && (typeof body.statusId !== 'string' || !body.statusId)) {
        throw workflowError(400, 'errors.admin.statusRequired');
    }

    const workspace = await resolveRequiredAdminWorkspace(event);
    const { expectedVersion } = body;
    if (typeof expectedVersion !== 'string' || !expectedVersion) {
        throw workflowError(409, conflictCode);
    }

    const dueDate = body.dueDate ?? null;
    const note = typeof body.note === 'string' ? body.note.trim() : undefined;
    const response = await drupalSessionFetch<{ meta: { version: string } }>(
        event,
        `/api/v1/staff/applications/${id}/${operation}?${staffWorkspaceParams(workspace)}`,
        {
            method: deadline ? 'PUT' : 'POST',
            json: true,
            body: {
                expectedVersion,
                ...(deadline ? { dueDate } : { note }),
                ...(hasTarget ? { targetStatusId: body.statusId } : {}),
                ...(operation === 'transitions' ? { attributes: body.attributes, publicRejectionReason: body.publicRejectionReason } : {})
            }
        }
    ).catch((error) => {
        throw mutationError(error, operation, conflictCode);
    });

    return {
        success: true,
        version: response.meta.version,
        ...(deadline ? { due_date: dueDate } : {})
    };
}
