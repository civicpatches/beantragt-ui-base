import type { AdminApplicationAssigneesResponse } from '~/types';
import { setPrivateNoStore } from '~~/server/utils/request-security';
import { staffWorkspaceParams } from '../../../../utils/staff-applications';

interface OrganisationOption {
    id: string
    label: string
    slug: string | null
    parentOrgId: string | null
}

interface StaffAssignees {
    assignees: Array<{ id: string, name: string }>
    teams: OrganisationOption[]
    delegationTargets: OrganisationOption[]
    current: { type: 'user' | 'team', id: string | null, label: string, outOfScope?: boolean } | null
    canAssign: boolean
    canDelegate: boolean
    noteRequired: boolean
    personalAssignmentEnabled: boolean
    responsibility: { label: string } | null
}

export default defineEventHandler(async (event): Promise<AdminApplicationAssigneesResponse> => {
    await requireStaff(event);
    setPrivateNoStore(event);

    const id = getRouterParam(event, 'id');
    if (!id) {
        throw createSafeError({
            statusCode: 400,
            message: 'errors.applications.idMissing',
            data: { code: 'errors.applications.idMissing' }
        });
    }
    validateUuid(id, 'applicationId');

    const workspace = await resolveRequiredAdminWorkspace(event);

    try {
        const { data } = await drupalSessionFetch<{ data: StaffAssignees }>(
            event,
            `/api/v1/staff/applications/${id}/assignees?${staffWorkspaceParams(workspace)}`,
            { json: true }
        );
        return {
            candidates: data.assignees.map(({ id, name }) => ({ type: 'user', id, label: name })),
            teams: data.teams.map(({ id, label, slug, parentOrgId }) => ({
                type: 'team', id, label, slug, parent_org_uuid: parentOrgId
            })),
            delegation_targets: data.delegationTargets.map(({ id, label, slug, parentOrgId }) => ({
                uuid: id, label, slug, parent_org_uuid: parentOrgId
            })),
            // Keep the picker's placeholder for an assignment masked by Drupal.
            current: data.current && {
                type: data.current.type,
                id: data.current.id ?? '__out_of_scope__',
                label: data.current.label,
                ...(data.current.outOfScope && { outOfScope: true })
            },
            can_assign: data.canAssign,
            can_delegate: data.canDelegate,
            note_required: data.noteRequired,
            personal_assignment_enabled: data.personalAssignmentEnabled,
            responsibility: data.responsibility && { label: data.responsibility.label }
        };
    } catch (e: unknown) {
        const upstream = (e as { statusCode?: number })?.statusCode;
        const message = upstream === 404
            ? 'errors.applications.notFound'
            : upstream === 401 ? 'errors.auth.notAuthenticated' : 'errors.admin.assigneesLoadFailed';
        throw createSafeError({
            statusCode: upstream === 401 || upstream === 403 || upstream === 404 ? upstream : 500,
            message,
            data: { code: message }
        });
    }
});
