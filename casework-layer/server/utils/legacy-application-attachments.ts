import type { H3Event } from 'h3';
import type { AdminApplicationProof, AdminApplicationProofCompleteness } from '~~/app/types/admin';
import { caseAttachmentResponseExtras } from './case-response-extensions';
import { toPublicDrupalUrl } from './public-drupal-url';

/** The fields of an attachment row the route passes on itself; every other key comes from a registered extension. */
const PLAIN_ATTACHMENT_FIELDS: ReadonlySet<string> = new Set([
    'id', 'type', 'fieldId', 'fileId', 'comment', 'filename', 'url', 'mimeType', 'size', 'scanStatus', 'scanMessage', 'canResolveQuarantine', 'createdAt'
]);

interface AdminAttachmentRow {
    id?: string
    type?: 'application_attachment'
    fieldId?: string
    filename?: string
    url?: string
    mimeType?: string
    size?: number
    scanStatus?: string
    scanMessage?: string
    canResolveQuarantine?: boolean
    createdAt?: string
    /** Keys only an extension passes on (analysis, guard, pre-check). */
    [key: string]: unknown
}

interface AdminAttachmentResponse {
    data?: AdminAttachmentRow[]
    meta?: { proofCompleteness?: AdminApplicationProofCompleteness }
}

function attachmentProofCompleteness(
    projection: AdminApplicationProofCompleteness | undefined,
    visibleIds: ReadonlySet<unknown>
): AdminApplicationProofCompleteness | undefined {
    if (projection === undefined) return undefined;
    const isCount = (value: number) => Number.isSafeInteger(value) && value >= 0;
    const statuses: AdminApplicationProof['status'][] = ['present', 'missing', 'illegible', 'needs_review'];
    if (projection?.available !== true || !isCount(projection.required) || !isCount(projection.present)
      || !isCount(projection.missing) || projection.present + projection.missing > projection.required
      || !Array.isArray(projection.proofs) || !Array.isArray(projection.unassignedAttachmentIds)
      || projection.proofs.some(proof => !proof || typeof proof.fieldId !== 'string' || typeof proof.label !== 'string'
        || typeof proof.required !== 'boolean' || (proof.personIndex !== null && !isCount(proof.personIndex))
        || !statuses.includes(proof.status) || !Array.isArray(proof.attachmentIds))) {
        return { available: false };
    }
    return {
        available: true,
        required: projection.required,
        present: projection.present,
        missing: projection.missing,
        proofs: projection.proofs.map(({ fieldId, label, required, personIndex, status, attachmentIds }) => ({
            fieldId, label, required, personIndex, status,
            attachmentIds: attachmentIds.filter(id => visibleIds.has(id))
        })),
        unassignedAttachmentIds: projection.unassignedAttachmentIds.filter(id => visibleIds.has(id))
    };
}

/**
 * One row of `meta.attachments`. Keys keep Drupal's order: a plain field or an extension key stands where Drupal sent
 * it; extension keys Drupal did not send follow the last plain field (before the pre-check block Drupal appends last),
 * which is where the route put them before the seam. An extension cannot replace a plain field.
 */
function attachmentResponseRow(raw: AdminAttachmentRow & { fieldId: string, url: string }): Record<string, unknown> {
    const extras = caseAttachmentResponseExtras(raw, { fieldId: raw.fieldId });
    const entries: Array<[string, unknown]> = [];
    let afterLastPlain = 0;
    for (const key of Object.keys(raw)) {
        if (PLAIN_ATTACHMENT_FIELDS.has(key)) {
            entries.push([key, key === 'url' ? toPublicDrupalUrl(raw.url) : raw[key]]);
            afterLastPlain = entries.length;
        } else if (Object.hasOwn(extras, key)) {
            entries.push([key, extras[key]]);
        }
    }
    const added = Object.entries(extras).filter(([key]) => !PLAIN_ATTACHMENT_FIELDS.has(key) && !Object.hasOwn(raw, key));
    entries.splice(afterLastPlain, 0, ...added);
    return Object.fromEntries(entries);
}

/** Phase 2 bridge. The list still needs Drupal's internal application ID. */
export async function fetchLegacyApplicationAttachments(event: H3Event, id: string) {
    try {
        const query = new URLSearchParams({
            'filter[id]': id,
            'fields[application--application]': 'drupal_internal__id',
            'page[limit]': '1'
        });
        await applyAdminJurisdictionFilter(event, query, 'field_jurisdiction', { required: true });
        const lookup = await drupalSessionFetch<{
            data?: Array<{ attributes?: { drupal_internal__id?: number | string } }>
        }>(event, `/jsonapi/application/application?${query}`);
        const internalId = Number(lookup.data?.[0]?.attributes?.drupal_internal__id);
        if (!Number.isSafeInteger(internalId) || internalId <= 0) {
            return { attachments: [], attachmentLoadFailed: true };
        }

        const response = await drupalSessionFetch<AdminAttachmentResponse>(
            event,
            `/api/admin/applications/${internalId}/attachments`
        );
        const attachments = (response.data || []).filter((attachment): attachment is AdminAttachmentRow & { fieldId: string, url: string } =>
            attachment.type === 'application_attachment'
            && typeof attachment.id === 'string'
            && typeof attachment.fieldId === 'string'
            && typeof attachment.filename === 'string'
            && typeof attachment.url === 'string'
        ).map(attachmentResponseRow);
        const proofCompleteness = attachmentProofCompleteness(response.meta?.proofCompleteness, new Set(attachments.map(row => row.id)));
        return { attachments, ...(proofCompleteness ? { proofCompleteness } : {}), attachmentLoadFailed: false };
    } catch (error: unknown) {
        const status = (error as { statusCode?: number } | null)?.statusCode;
        console.warn(`[admin] Could not load attachments for application ${id} (${status ?? 'unknown status'})`);
        return { attachments: [], attachmentLoadFailed: true };
    }
}
