import type { FormSchema } from '~/types/form';
import type { DeliveryRoute } from '~/types/delivery';
import { isDeliveryRoute } from '~/types/delivery';
import { formFieldWasEdited, isUntouchedFormDefault } from '~/utils/form-value-origin';
import type { PublicFormPathInput } from '~/utils/public-form-path';
import { safeLocalAuthReturnPath } from '~/utils/public-form-path';
import type { SubmissionIdentityData } from '~/utils/submission-identity';
import { FORM_LOGIN_DRAFT_KEY, submissionDraftStorage } from '~/utils/submission-draft-storage';

export const FORM_LOGIN_DRAFT_QUERY = 'formDraft';
const MAX_AGE = 30 * 60_000;
const MAX_DRAFT_BYTES = 256 * 1024;

interface DraftScope extends PublicFormPathInput {
    schemaId: string
}

interface DraftInputs {
    values: Record<string, unknown>
    attachmentFieldIds: string[]
    identity: SubmissionIdentityData
    deliveryRoute: DeliveryRoute | null
    /** The entries were being saved on this device; the return goes on with that. */
    savedOnDevice: boolean
}

let expiryTimer: ReturnType<typeof setTimeout> | undefined;

function isRecord(value: unknown): value is Record<string, unknown> {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}

function scopeKey(scope: DraftScope): string {
    return JSON.stringify([scope.schemaId, scope.jurisdictionSlug ?? null, scope.organisationSlug ?? null]);
}

function hasAttachment(value: unknown): boolean {
    return Array.isArray(value) ? value.some(hasAttachment) : Boolean(value);
}

// Keep raw entries (including partial amounts, checkbox arrays and hidden answers).
// File fields can also occur inside a repeated section. Keep only the field IDs
// needed to point out missing uploads, even for an attachment in an older value shape.
export function formLoginDraftFields(schema: FormSchema, values: Record<string, unknown>, restoring = false): Pick<DraftInputs, 'values' | 'attachmentFieldIds'> {
    const fileFields = new Set(schema.sections.flatMap(section => section.fields.filter(field => field.type === 'file').map(field => field.id)));
    const attachmentFieldIds = new Set<string>();

    function withoutAttachments(value: unknown, key: string): unknown {
        if (fileFields.has(key)) {
            if (hasAttachment(value)) attachmentFieldIds.add(key);
            return undefined;
        }
        if (value instanceof Blob || (isRecord(value)
          && ('attachmentId' in value || 'fileUuid' in value || ('id' in value && 'filename' in value)))) {
            return undefined;
        }
        if (Array.isArray(value)) return value.map(item => withoutAttachments(item, key)).filter(item => item !== undefined);
        if (isRecord(value)) {
            return Object.fromEntries(Object.entries(value).map(([id, entry]) => [id, withoutAttachments(entry, id)]));
        }
        return value;
    }

    const fieldIds = new Set(schema.sections.flatMap(section => [
        ...section.fields.filter(field => !field.computed).map(field => field.id),
        ...(section.repeatable ? [section.id] : [])
    ]));
    const entries = Object.entries(values).filter(([id, value]) => fieldIds.has(id) && (
        restoring || fileFields.has(id) || formFieldWasEdited(values, id)
        || (!isUntouchedFormDefault(values, id) && value !== '' && value !== null && value !== false && (!Array.isArray(value) || value.length > 0))
    ));
    const safeValues = withoutAttachments(Object.fromEntries(entries), '') as Record<string, unknown>;
    return {
        values: Object.fromEntries(Object.entries(safeValues).filter(([, value]) => value !== undefined)),
        attachmentFieldIds: [...attachmentFieldIds]
    };
}

export function clearFormLoginDraft(): boolean {
    clearTimeout(expiryTimer);
    try {
        const storage = submissionDraftStorage();
        if (!storage) return false;
        storage.removeItem(FORM_LOGIN_DRAFT_KEY);
        return true;
    } catch {
        return false;
    }
}

function readFormLoginDraft(): (Record<string, unknown> & { expiresAt: number }) | null {
    try {
        const draft: unknown = JSON.parse(submissionDraftStorage()?.getItem(FORM_LOGIN_DRAFT_KEY) ?? 'null');
        if (isRecord(draft) && typeof draft.expiresAt === 'number') {
            const remaining = draft.expiresAt - Date.now();
            if (remaining > 0 && remaining <= MAX_AGE) return { ...draft, expiresAt: draft.expiresAt };
        }
    } catch {
        // Treat unreadable storage like an expired draft.
    }
    clearFormLoginDraft();
    return null;
}

export function scheduleFormLoginDraftExpiry(): void {
    const draft = readFormLoginDraft();
    if (!draft) return;
    clearTimeout(expiryTimer);
    expiryTimer = setTimeout(clearFormLoginDraft, draft.expiresAt - Date.now());
}

export function saveFormLoginDraft(scope: DraftScope, schema: FormSchema, inputs: Omit<DraftInputs, 'attachmentFieldIds'>, returnPath?: string): string | null {
    try {
        const storage = submissionDraftStorage();
        if (!storage) return null;
        const id = window.crypto.randomUUID();
        // Persist only the entries needed for the return. Consent is given again.
        const draft = JSON.stringify({
            ...formLoginDraftFields(schema, inputs.values),
            identity: { fullName: inputs.identity.fullName, email: inputs.identity.email },
            deliveryRoute: inputs.deliveryRoute,
            savedOnDevice: inputs.savedOnDevice,
            id,
            scope: scopeKey(scope),
            returnPath,
            expiresAt: Date.now() + MAX_AGE
        });
        if (new Blob([draft]).size > MAX_DRAFT_BYTES) return null;
        storage.setItem(FORM_LOGIN_DRAFT_KEY, draft);
        scheduleFormLoginDraftExpiry();
        return id;
    } catch {
        return null;
    }
}

export function currentFormLoginDraftReturn(): string | null {
    const draft = readFormLoginDraft();
    const path = safeLocalAuthReturnPath(draft?.returnPath);
    if (path === '/' || typeof draft?.id !== 'string') return null;
    const target = new URL(path, window.location.origin);
    target.searchParams.set(FORM_LOGIN_DRAFT_QUERY, draft.id);
    return target.pathname + target.search + target.hash;
}

export function takeFormLoginDraft(id: string, scope: DraftScope, schema: FormSchema): DraftInputs | null {
    // A duplicated tab can inherit its own copy. Let it restore once too so
    // a cross-tab lock cannot discard entries during sign-in or browser Back.
    const draft = readFormLoginDraft();
    if (!draft || draft.id !== id || draft.scope !== scopeKey(scope)) return null;

    if (!clearFormLoginDraft() || !isRecord(draft.values) || !isRecord(draft.identity)) return null;
    const { values } = formLoginDraftFields(schema, draft.values, true);
    const fileIds = new Set(schema.sections.flatMap(section => section.fields.filter(field => field.type === 'file').map(field => field.id)));
    return {
        values,
        attachmentFieldIds: Array.isArray(draft.attachmentFieldIds)
            ? draft.attachmentFieldIds.filter((id): id is string => typeof id === 'string' && fileIds.has(id))
            : [],
        identity: {
            fullName: typeof draft.identity.fullName === 'string' ? draft.identity.fullName : '',
            email: typeof draft.identity.email === 'string' ? draft.identity.email : ''
        },
        deliveryRoute: isDeliveryRoute(draft.deliveryRoute) ? draft.deliveryRoute : null,
        savedOnDevice: draft.savedOnDevice === true
    };
}
