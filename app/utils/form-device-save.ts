import type { FormAddressValue, FormField, FormSchema } from '~/types/form';
import { formLoginDraftFields } from '~/utils/form-login-draft';
import { getFormFieldPrivacyKind, isHighRiskPrivacyKind, isSensitiveFlag } from '~/utils/form-schema';
import type { SubmissionIdentityData } from '~/utils/submission-identity';

/**
 * "Auf diesem Gerät speichern": entries of a public form in localStorage.
 *
 * The browser keeps them unencrypted for days, on a computer other people may
 * use. The entry therefore holds less than the form: no files, no consents, no
 * specially protected answers and nothing that would give such an answer away.
 * It is not named in the entry either that something was left out.
 */
const PREFIX = 'beantragt.formSave.';
const VERSION = 1;
export const FORM_DEVICE_SAVE_DAYS = 7;
const MAX_AGE = FORM_DEVICE_SAVE_DAYS * 24 * 60 * 60_000;
const MAX_LENGTH = 256 * 1024;

const PROTECTED_FORMATS = new Set(['iban', 'bic', 'tax_id']);
const ADDRESS_TEXT_PARTS = ['street', 'houseNumber', 'postcode', 'city', 'district', 'state', 'country', 'countryCode'] as const;

export interface FormDeviceSaveEntry {
    savedAt: number
    values: Record<string, unknown>
    identity: SubmissionIdentityData
    /** At least one stored answer no longer fits the form and was dropped. */
    formChanged: boolean
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}

function deviceStorage(): Storage | null {
    try {
        return typeof window !== 'undefined' ? window.localStorage : null;
    } catch {
        // The browser blocks storage for this site.
        return null;
    }
}

export function formDeviceSaveAvailable(): boolean {
    return deviceStorage() !== null;
}

/** One copy per form; its id is unique across all workspaces. */
export function formDeviceSaveKey(schemaId: string): string {
    return PREFIX + schemaId;
}

function isProtectedFormField(field: FormField): boolean {
    const kind = getFormFieldPrivacyKind(field);
    return isSensitiveFlag(field.sensitive)
      || isHighRiskPrivacyKind(kind)
      || kind === 'financial'
      || PROTECTED_FORMATS.has(field.format ?? '');
}

/** A single box that has to be ticked is a consent or a declaration; it is given anew every time. */
export function isFormDeclaration(field: FormField): boolean {
    return field.type === 'checkbox' && !field.options?.length && field.required === true;
}

/** Fields whose answer may stay on the device. */
export function deviceSaveableFields(schema: FormSchema): Map<string, FormField> {
    const fields = new Map(schema.sections.flatMap(section => section.fields.map(field => [field.id, field] as const)));

    // An answer to a question that only appears after a protected answer tells that answer.
    function revealsProtected(field: FormField, seen: Set<string>): boolean {
        if (seen.has(field.id)) return false;
        seen.add(field.id);
        if (isProtectedFormField(field)) return true;
        const source = field.conditionalOn && fields.get(field.conditionalOn.fieldId);
        return source !== undefined && revealsProtected(source, seen);
    }

    return new Map([...fields].filter(([, field]) =>
        field.type !== 'file' && !isFormDeclaration(field) && !revealsProtected(field, new Set())
    ));
}

function addressValue(value: unknown): FormAddressValue | undefined {
    if (!isRecord(value) || typeof value.formatted !== 'string') return undefined;
    const address: FormAddressValue = { formatted: value.formatted };
    for (const part of ADDRESS_TEXT_PARTS) {
        const text = value[part];
        if (typeof text === 'string') address[part] = text;
    }
    const { lat, lng } = value;
    if (typeof lat === 'number' && typeof lng === 'number' && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) {
        address.lat = lat;
        address.lng = lng;
    }
    return address;
}

/** The value in the shape this field produces, or undefined when it does not fit. */
function fieldValue(field: FormField, value: unknown): unknown {
    if (field.type === 'checkbox' && field.options?.length) {
        if (!Array.isArray(value)) return undefined;
        return field.options.filter(option => value.includes(option));
    }
    if (field.type === 'checkbox') return typeof value === 'boolean' ? value : undefined;
    if (field.type === 'address') return value === null ? null : addressValue(value);
    if (field.type === 'number' && typeof value === 'number') return Number.isFinite(value) ? value : undefined;
    if (typeof value !== 'string') return undefined;
    if (field.type === 'select' || field.type === 'radio') return value === '' || field.options?.includes(value) ? value : undefined;
    return value;
}

/**
 * Writes the entry; returns the time of saving, or null when the browser refused.
 *
 * `isKept` leaves out what the citizen did not enter or does not see now.
 */
export function writeFormDeviceSave(key: string, schema: FormSchema, inputs: {
    values: Record<string, unknown>
    identity: SubmissionIdentityData
    isKept: (fieldId: string) => boolean
}): number | null {
    const entered = formLoginDraftFields(schema, inputs.values).values;
    const values: Record<string, unknown> = {};
    for (const [id, field] of deviceSaveableFields(schema)) {
        if (!Object.hasOwn(entered, id) || !inputs.isKept(id)) continue;
        const value = fieldValue(field, entered[id]);
        if (value !== undefined) values[id] = value;
    }
    const savedAt = Date.now();
    const entry = JSON.stringify({ version: VERSION, savedAt, values, identity: inputs.identity });
    if (entry.length > MAX_LENGTH) return null;
    try {
        const storage = deviceStorage();
        if (!storage) return null;
        storage.setItem(key, entry);
        return savedAt;
    } catch {
        return null;
    }
}

/** The stored entry while it is readable and not older than the promised days. */
function currentEntry(raw: string | null): Record<string, unknown> & { savedAt: number } | null {
    if (!raw || raw.length > MAX_LENGTH) return null;
    try {
        const entry: unknown = JSON.parse(raw);
        if (!isRecord(entry) || entry.version !== VERSION || typeof entry.savedAt !== 'number') return null;
        const age = Date.now() - entry.savedAt;
        return age >= 0 && age < MAX_AGE ? { ...entry, savedAt: entry.savedAt } : null;
    } catch {
        return null;
    }
}

export function hasFormDeviceSave(key: string): boolean {
    try {
        return currentEntry(deviceStorage()?.getItem(key) ?? null) !== null;
    } catch {
        return false;
    }
}

/** Cleared fields are stored too, so that a default does not come back; on their own they are nothing to offer. */
function isAnswer(value: unknown): boolean {
    return Array.isArray(value) ? value.length > 0 : Boolean(value) || value === 0;
}

/** Stored content is input: every value has to fit its field of the current form. */
export function readFormDeviceSave(key: string, schema: FormSchema): FormDeviceSaveEntry | null {
    let entry: ReturnType<typeof currentEntry> = null;
    try {
        entry = currentEntry(deviceStorage()?.getItem(key) ?? null);
    } catch {
        return null;
    }
    if (!entry) {
        removeFormDeviceSave(key);
        return null;
    }
    const stored = isRecord(entry.values) ? entry.values : {};
    const storedIdentity = isRecord(entry.identity) ? entry.identity : {};
    const fields = deviceSaveableFields(schema);
    const values: Record<string, unknown> = {};
    let formChanged = false;
    for (const [id, value] of Object.entries(stored)) {
        const field = fields.get(id);
        const fitting = field ? fieldValue(field, value) : undefined;
        if (field && fitting !== undefined) values[field.id] = fitting;
        if (fitting === undefined || (Array.isArray(value) && Array.isArray(fitting) && fitting.length < value.length)) formChanged = true;
    }
    const identity = {
        fullName: typeof storedIdentity.fullName === 'string' ? storedIdentity.fullName : '',
        email: typeof storedIdentity.email === 'string' ? storedIdentity.email : ''
    };
    if (!Object.values(values).some(isAnswer) && !identity.fullName && !identity.email) return null;
    return { savedAt: entry.savedAt, values, identity, formChanged };
}

export function removeFormDeviceSave(key: string): void {
    try {
        deviceStorage()?.removeItem(key);
    } catch {
        // Blocked storage holds nothing.
    }
}

function removeWhere(remove: (raw: string | null) => boolean): void {
    try {
        const storage = deviceStorage();
        if (!storage) return;
        const keys = Array.from({ length: storage.length }, (_, index) => storage.key(index))
            .filter((key): key is string => key?.startsWith(PREFIX) === true);
        for (const key of keys) if (remove(storage.getItem(key))) storage.removeItem(key);
    } catch {
        // Blocked storage holds nothing.
    }
}

/** After sign-out and after "Alle meine Daten löschen": the entries of every form. */
export function removeAllFormDeviceSaves(): void {
    removeWhere(() => true);
}

/** localStorage has no expiry of its own, so every start of the app clears what is too old. */
export function removeExpiredFormDeviceSaves(): void {
    removeWhere(raw => currentEntry(raw) === null);
}
