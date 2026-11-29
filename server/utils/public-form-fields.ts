import { isRecord, stringValue } from './public-schema-values';

/** Field types the public form projection exposes (Drupal PublicFieldContract::FIELD_TYPES). */
export const PUBLIC_FIELD_TYPES = new Set(['text', 'textarea', 'email', 'tel', 'number', 'date', 'select', 'radio', 'checkbox', 'address', 'file']);

/** Whether a stored field is part of the public projection (Drupal PublicFieldContract::isPublicField). */
export function isPublicFormField(value: unknown): boolean {
    if (!isRecord(value)) return false;
    const type = stringValue(value.type);
    return Boolean(stringValue(value.id) && stringValue(value.label) && type && PUBLIC_FIELD_TYPES.has(type));
}

/**
 * The ids of all fields the public projection exposes, over every section of the form
 * (Drupal PublicFieldContract::publicFieldIds): a field counts when it is public and sits in a
 * section with an id, a title and a fields list. A condition may depend on any of these fields;
 * a condition on any other field is neither published nor applied on submit, so the field stays
 * visible.
 */
export function publicFormFieldIds(sections: unknown): Set<string> {
    const ids = new Set<string>();
    if (!Array.isArray(sections)) return ids;
    for (const section of sections) {
        if (!isRecord(section) || !stringValue(section.id) || !stringValue(section.title) || !Array.isArray(section.fields)) continue;
        for (const field of section.fields) {
            if (isPublicFormField(field)) ids.add(String((field as Record<string, unknown>).id));
        }
    }
    return ids;
}
