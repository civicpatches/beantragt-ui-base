import type { H3Event } from 'h3';

/**
 * Supplies the resource relationships, intake form and ids needed by the
 * legacy protected-data, attachment and assignment views.
 */
export async function fetchLegacyApplicationDetail(event: H3Event, id: string) {
    const apiQuery = new URLSearchParams({
        'filter[id]': id,
        'include': 'field_schema,field_workflow_status,field_workflow_status.field_allowed_next,field_workflow_status.field_group',
        'fields[application--application]': [
            'drupal_internal__id',
            'drupal_internal__revision_id',
            'field_reference_number',
            'field_origin',
            'field_schema_version',
            'changed',
            'created',
            'field_schema',
            'field_workflow_status',
            'field_due_date'
        ].join(','),
        'fields[form_schema--form_schema]': 'label,field_schema,field_workflow_definition,field_version,changed',
        'fields[workflow_status--workflow_status]': 'label,field_machine_name,field_color,field_icon,field_weight,field_semantic_flags,field_citizen_label_de,field_citizen_label_en,field_allowed_next,field_group',
        'page[limit]': '1'
    });
    await applyAdminJurisdictionFilter(event, apiQuery, 'field_jurisdiction', { required: true });

    return await drupalSessionFetch<{
        data?: unknown[]
        included?: unknown[]
        meta?: unknown
        links?: unknown
    }>(
        event,
        `/jsonapi/application/application?${apiQuery.toString()}`
    );
}

export function legacyApplicationId(resource: { attributes?: Record<string, unknown> }): number {
    return Number(resource.attributes?.drupal_internal__id);
}

/** Display text for the governing revision. The v1 workflow supplies the rules. */
export async function fetchLegacyWorkflowDisplay(event: H3Event, internalId: number): Promise<string | null> {
    try {
        const response = await drupalSessionFetch<{ override?: boolean, definition?: string | null }>(
            event,
            `/api/admin/applications/${internalId}/workflow`
        );
        return response?.override === true && typeof response.definition === 'string' ? response.definition : null;
    } catch {
        return null;
    }
}
