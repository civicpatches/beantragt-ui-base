import type { FormSchema } from '~/types/form';
import { copyFormValueOrigins, registerFormDefault } from '~/utils/form-value-origin';

export function initializeFormData(schema: FormSchema, current: Record<string, unknown> = {}): Record<string, unknown> {
    const data = copyFormValueOrigins(current, { ...current });
    for (const section of schema.sections) {
        for (const field of section.fields) {
            if (Object.prototype.hasOwnProperty.call(data, field.id)) {
                continue;
            } else if (field.defaultValue !== undefined) {
                data[field.id] = field.defaultValue;
                registerFormDefault(data, field.id, field.defaultValue);
            } else if (field.type === 'file') {
                data[field.id] = [];
            } else if (field.type === 'address') {
                data[field.id] = null;
            } else if (field.type === 'checkbox' && field.options?.length) {
                data[field.id] = [];
            } else if (field.type === 'checkbox') {
                data[field.id] = false;
            } else {
                data[field.id] = '';
            }
        }
    }
    return data;
}
