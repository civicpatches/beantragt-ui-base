import type { H3Event } from 'h3';
import type { EffectiveApplicationTransition, ApplicationWorkflowJsonApiResource } from './application-workflow-transitions';
import type { SchemaWorkflowAttribute } from './schema-workflow-definition';
import { staffWorkspaceParams, type StaffWorkflowStatusProjection, type StaffWorkspaceScope } from './staff-applications';

interface WorkflowAttributeRule {
    code: string
    datatype: SchemaWorkflowAttribute['datatype']
    required: boolean
    allowedValues?: string[]
}

export interface ApplicationWorkflowSource {
    statuses: StaffWorkflowStatusProjection[]
    allowedTargets: Array<{ status: StaffWorkflowStatusProjection, attributes: WorkflowAttributeRule[] }>
    rollbackTarget: StaffWorkflowStatusProjection | null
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
              || (rule.allowedValues !== undefined && (!Array.isArray(rule.allowedValues) || rule.allowedValues.some(value => typeof value !== 'string')))))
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

/** Adds statuses that the detail's existing status map has not loaded. */
export function includeWorkflowStatuses(included: Map<string, unknown>, workflow: ApplicationWorkflowSource): void {
    const statuses = [...workflow.statuses, ...workflow.allowedTargets.map(target => target.status), ...workflow.correctionTargets];
    for (const status of statuses) {
        const key = `workflow_status--workflow_status:${status.id}`;
        const resource = included.get(key) as ApplicationWorkflowJsonApiResource | undefined;
        included.set(key, {
            ...resource,
            id: status.id,
            type: 'workflow_status--workflow_status',
            attributes: {
                ...resource?.attributes,
                label: status.label,
                field_machine_name: status.machineName,
                field_color: status.color,
                field_icon: status.icon,
                field_weight: status.weight,
                field_semantic_flags: status.semanticFlags
            }
        });
    }
}

/** Uses v1 to decide which inputs to offer, retaining their labels and help text. */
export function projectWorkflowTransitions(
    workflow: ApplicationWorkflowSource,
    allowedNextIds: string[],
    from: string,
    displayTransitions: EffectiveApplicationTransition[]
): EffectiveApplicationTransition[] {
    const allowed = new Set(allowedNextIds);
    return workflow.allowedTargets.filter(({ status }) => allowed.has(status.id)).map(({ status, attributes: rules }) => {
        const display = displayTransitions.find(transition => transition.targetStatusId === status.id);
        const attributes = rules.map(({ code, datatype, required, allowedValues }, index) => {
            const field = display?.attributes.find(attribute => attribute.code === code && attribute.datatype === datatype);
            return {
                description: code,
                order: index,
                ...field,
                code,
                datatype,
                required,
                variable: true,
                ...(allowedValues && {
                    values: allowedValues.map(key => ({ key, name: field?.values?.find(value => value.key === key)?.name ?? key }))
                })
            };
        }).sort((a, b) => a.order - b.order || a.code.localeCompare(b.code));
        return {
            ...display,
            targetStatusId: status.id,
            from,
            to: status.machineName ?? '',
            attributes,
            requiresAttributes: attributes.some(attribute => attribute.required)
        };
    });
}

/** Targets reachable without transition attributes, as the inline list select needs them. */
export function allowedNextWithoutAttributes(transitions: EffectiveApplicationTransition[]): string[] {
    return [...new Set(
        transitions
            .filter(transition => transition.attributes.length === 0)
            .map(transition => transition.targetStatusId)
    )];
}
