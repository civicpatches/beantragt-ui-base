import type { H3Event } from 'h3';
import type { AdminApplicationTransition } from '~~/app/types/admin';
import type { WorkflowAttributeDefinition } from '~~/app/types/form';
import { staffWorkspaceParams, type StaffWorkflowStatusProjection, type StaffWorkspaceScope } from './staff-applications';

interface WorkflowAttributeRule {
    code: string
    datatype: WorkflowAttributeDefinition['datatype']
    required: boolean
    description: string
    order: number
    datatypeDescription?: string
    defaultValue?: string | number
    values?: Array<{ key: string, name: string }>
}

export interface ApplicationWorkflowSource {
    statuses: StaffWorkflowStatusProjection[]
    allowedTargets: Array<{
        status: StaffWorkflowStatusProjection
        targetDescription?: string
        condition?: string
        attributes: WorkflowAttributeRule[]
    }>
    rollbackTarget: StaffWorkflowStatusProjection | null
    rollbackPreview: {
        unavailableReason: 'target_not_in_workflow' | null
        excludedStatus: StaffWorkflowStatusProjection | null
        currentStatusRevision: { created: number | null, authorName: string | null, authorSystem: boolean } | null
    } | null
    correctionTargets: StaffWorkflowStatusProjection[]
}

export async function fetchApplicationWorkflowSource(
    event: H3Event,
    workspace: StaffWorkspaceScope,
    applicationId: string
): Promise<ApplicationWorkflowSource> {
    try {
        const { data } = await drupalSessionFetch<{ data: ApplicationWorkflowSource }>(
            event,
            `/api/v1/staff/applications/${applicationId}/workflow?${staffWorkspaceParams(workspace)}`,
            { json: true }
        );
        if (!Array.isArray(data?.statuses) || !Array.isArray(data.allowedTargets) || !Array.isArray(data.correctionTargets)
          || (data.rollbackTarget !== null && typeof data.rollbackTarget?.id !== 'string')
          || data.allowedTargets.some(target => typeof target?.status?.id !== 'string' || !Array.isArray(target.attributes)
            || target.attributes.some(rule => typeof rule?.code !== 'string' || typeof rule.required !== 'boolean'
              || !['string', 'number', 'text', 'datetime', 'singlevaluelist', 'multivaluelist', 'imagelist'].includes(rule.datatype)
              || typeof rule.description !== 'string' || !Number.isInteger(rule.order)
              || (rule.values !== undefined && (!Array.isArray(rule.values)
                || rule.values.some(value => typeof value?.key !== 'string' || typeof value.name !== 'string')))))
              || [...data.statuses, ...data.correctionTargets].some(status => typeof status?.id !== 'string')) {
            throw new Error('Invalid staff application workflow');
        }
        return data;
    } catch (error: unknown) {
        const status = (error as { statusCode?: number })?.statusCode;
        const statusCode = status === 403 ? 403 : 502;
        const code = statusCode === 403 ? 'errors.admin.accessDenied' : 'errors.server.drupalRequestFailed';
        console.warn(`[admin] Could not read workflow of application ${applicationId} (${statusCode})`);
        throw createSafeError({ statusCode, message: code, data: { code } });
    }
}

export function workflowStatusResource(status: StaffWorkflowStatusProjection) {
    return {
        id: status.id,
        type: 'workflow_status--workflow_status',
        attributes: {
            label: status.label,
            field_machine_name: status.machineName,
            field_citizen_label_de: status.citizenLabel?.de,
            field_citizen_label_en: status.citizenLabel?.en,
            field_color: status.color,
            field_icon: status.icon,
            field_weight: status.weight,
            field_semantic_flags: status.semanticFlags
        }
    };
}

/** Adapt the workflow's permitted targets and dialog fields to the page's response shape. */
export function projectWorkflowTransitions(
    workflow: ApplicationWorkflowSource,
    allowedNextIds: string[],
    from: string
): AdminApplicationTransition[] {
    const allowed = new Set(allowedNextIds);
    return workflow.allowedTargets.filter(({ status }) => allowed.has(status.id)).map((target) => {
        const attributes = target.attributes.map(rule => ({
            code: rule.code,
            datatype: rule.datatype,
            required: rule.required,
            description: rule.description,
            order: rule.order,
            variable: true,
            datatype_description: rule.datatypeDescription,
            default_value: rule.defaultValue,
            values: rule.values
        }));
        return {
            targetStatusId: target.status.id,
            from,
            to: target.status.machineName ?? '',
            targetDescription: target.targetDescription,
            condition: target.condition,
            attributes,
            requiresAttributes: attributes.some(attribute => attribute.required)
        };
    });
}

/** Targets reachable without transition attributes, as the inline list select needs them. */
export function allowedNextWithoutAttributes(transitions: AdminApplicationTransition[]): string[] {
    return [...new Set(
        transitions
            .filter(transition => transition.attributes.length === 0)
            .map(transition => transition.targetStatusId)
    )];
}
