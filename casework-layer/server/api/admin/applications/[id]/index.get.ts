/** Internal Nuxt response for the case detail and print views. */
import { requireSameOriginRequest, setPrivateNoStore } from '~~/server/utils/request-security';
import { normalizeApplicationConsents } from '~~/app/utils/application-consent';
import type { AdminApplicationRollbackStatus, ApplicationDataEditBlockedReason } from '~~/app/types/admin';
import {
    allowedNextWithoutAttributes,
    fetchApplicationWorkflowSource,
    projectWorkflowTransitions,
    workflowStatusResource
} from '../../../../utils/application-workflow-source';
import {
    fetchStaffApplicationDetail,
    staffApplicationJsonApiAttributes,
    staffWorkspaceParams,
    type StaffWorkflowStatusProjection
} from '../../../../utils/staff-applications';
import { fetchLegacyApplicationAttachments } from '../../../../utils/legacy-application-attachments';

interface SubmittedForm {
    id: string
    title: string
    schemaVersion: number
    pinned: boolean
    fallbackReason: 'revision_missing' | 'no_pin' | null
    changedAt: string
    schema: Record<string, unknown>
    workflowDefinition: {
        statuses: Array<{ attributes: Array<{ code: string, description: string }> }>
        transitions: Array<{ attributes: Array<{ code: string, description: string }> }>
    } | null
}

const schemaType = 'form_schema--form_schema';
const statusType = 'workflow_status--workflow_status';

function rollbackStatusSummary(status: StaffWorkflowStatusProjection): AdminApplicationRollbackStatus {
    return {
        id: status.id,
        label: status.label ?? undefined,
        machineName: status.machineName ?? undefined,
        color: status.color ?? undefined,
        icon: status.icon ?? undefined
    };
}

function detailError(statusCode: number, code: string) {
    return createSafeError({ statusCode, message: code, data: { code } });
}

export default defineEventHandler(async (event) => {
    await requireStaff(event);
    requireSameOriginRequest(event);
    setPrivateNoStore(event);

    const id = getRouterParam(event, 'id');
    if (!id) throw detailError(400, 'errors.applications.idMissing');
    validateUuid(id, 'applicationId');

    try {
        const workspace = await resolveRequiredAdminWorkspace(event);
        // This is the only read in the view that can reveal protected answers.
        const { application, version, events, protectedDataRedacted } = await fetchStaffApplicationDetail(event, workspace, id);
        const [submittedForm, workflow, attachmentMeta] = await Promise.all([
            drupalSessionFetch<{ data: SubmittedForm }>(
                event,
                `/api/v1/staff/applications/${id}/submitted-form?${staffWorkspaceParams(workspace)}`,
                { json: true }
            ).then(({ data }) => data).catch((error: unknown) => {
                const failure = error as { statusCode?: number, data?: { upstreamCode?: unknown } } | null;
                if (failure?.statusCode === 404 && failure.data?.upstreamCode === 'form.revision_not_found') return null;
                throw error;
            }),
            fetchApplicationWorkflowSource(event, workspace, id).catch(() => null),
            fetchLegacyApplicationAttachments(event, id)
        ]);

        const schemaId = submittedForm?.id ?? application.form?.id;
        const statusId = application.status?.id;
        const currentStatus = statusId ? { ...application.status, id: statusId } : null;
        const canChangeStatus = workflow !== null && application.canChangeStatus === true;
        const transitions = canChangeStatus && currentStatus
            ? projectWorkflowTransitions(workflow, currentStatus.allowedNextIds ?? [], currentStatus.machineName ?? currentStatus.code ?? '')
            : [];
        const correctionTargetIds = canChangeStatus ? workflow.correctionTargets.map(target => target.id) : [];
        const reviewCode = workflow ? application.status?.reviewCode : null;
        const rollback = canChangeStatus ? workflow.rollbackPreview : null;
        const rollbackRefused = rollback?.unavailableReason === 'target_not_in_workflow';
        const candidate = canChangeStatus ? workflow.rollbackTarget ?? (rollbackRefused ? rollback.excludedStatus : null) : null;
        // The workflow read follows the versioned detail. Avoid pairing a
        // colleague's newer rollback preview with the previous status snapshot.
        const latest = application.timeline?.at(-1);
        const previous = application.timeline?.at(-2);
        const rollbackStatus = candidate && candidate.id !== statusId
          && (!latest?.id || latest.id === statusId)
          && (!previous?.id || previous.id === candidate.id)
            ? candidate
            : null;
        const previewRevision = rollback?.currentStatusRevision;
        const revision = !latest?.timestamp || !previewRevision?.created
          || Date.parse(latest.timestamp) === previewRevision.created * 1000
            ? previewRevision
            : null;

        const statuses = new Map((workflow?.statuses ?? []).map(status => [status.id, status]));
        for (const { status } of workflow?.allowedTargets ?? []) statuses.set(status.id, status);
        for (const status of workflow?.correctionTargets ?? []) statuses.set(status.id, status);
        if (rollbackStatus) statuses.set(rollbackStatus.id, rollbackStatus);
        if (currentStatus) statuses.set(currentStatus.id, currentStatus);
        const included = [...statuses.values()].map(workflowStatusResource);
        const formResource = submittedForm
            ? {
                id: submittedForm.id,
                type: schemaType,
                attributes: {
                    label: submittedForm.title,
                    field_schema: { value: JSON.stringify(submittedForm.schema) },
                    field_workflow_definition: submittedForm.workflowDefinition
                        ? { value: JSON.stringify(submittedForm.workflowDefinition) }
                        : null,
                    field_version: submittedForm.schemaVersion,
                    changed: submittedForm.changedAt
                }
            }
            : schemaId
                ? { id: schemaId, type: schemaType, attributes: { label: application.form?.title } }
                : null;
        const blockedReason = application.canEditDataReason;
        const editDataBlockedReason: ApplicationDataEditBlockedReason | null
            = blockedReason === 'permission' || blockedReason === 'protected' || blockedReason === 'transfer' || blockedReason === 'schema'
                ? blockedReason
                : null;

        return {
            data: {
                id: application.id,
                type: 'application--application',
                attributes: {
                    field_reference_number: application.referenceNumberIsFallback ? null : application.referenceNumber ?? null,
                    field_origin: application.origin ?? null,
                    field_schema_version: application.schemaVersion ?? null,
                    created: application.submittedAt,
                    changed: application.updatedAt,
                    field_data: JSON.stringify(application.submittedData ?? {}),
                    ...staffApplicationJsonApiAttributes(application, { includeCrm: true, includeWorkflowAttributes: true })
                },
                relationships: {
                    field_schema: { data: schemaId ? { id: schemaId, type: schemaType } : null },
                    field_workflow_status: { data: statusId ? { id: statusId, type: statusType } : null }
                }
            },
            included: formResource ? [formResource, ...included] : included,
            meta: {
                effectiveAllowedNext: schemaId && statusId ? { [schemaId]: { [statusId]: allowedNextWithoutAttributes(transitions) } } : {},
                effectiveTransitions: schemaId && statusId ? { [schemaId]: { [statusId]: transitions } } : {},
                workflowReview: reviewCode === 'status_not_in_workflow'
                    ? { code: reviewCode, canCorrect: correctionTargetIds.length > 0, targetIds: correctionTargetIds }
                    : null,
                events,
                statusRollbackTarget: rollbackStatus
                    ? {
                        currentStatus: currentStatus ? rollbackStatusSummary(currentStatus) : undefined,
                        targetStatus: rollbackStatusSummary(rollbackStatus),
                        currentStatusRevision: revision
                            ? {
                                created: revision.created ?? undefined,
                                authorName: revision.authorName ?? undefined,
                                authorSystem: revision.authorSystem
                            }
                            : undefined,
                        ...(rollbackRefused ? { unavailableReason: 'target_not_in_workflow' as const } : {})
                    }
                    : null,
                revisionSequence: application.revisionSequence ?? null,
                protectedDataRedacted,
                version,
                canEditData: application.canEditData === true,
                canChangeStatus,
                canDelete: application.canDelete === true,
                editDataBlockedReason,
                ...attachmentMeta,
                consents: normalizeApplicationConsents(application)
            }
        };
    } catch (error: unknown) {
        const status = (error as { statusCode?: number } | null)?.statusCode;
        if (status === 401) throw detailError(401, 'errors.auth.notAuthenticated');
        if (status === 403) throw detailError(403, 'errors.applications.accessDenied');
        if (status === 404) throw detailError(404, 'errors.applications.notFound');
        throw detailError(500, 'errors.applications.loadFailed');
    }
});
