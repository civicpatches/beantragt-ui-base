// Maximum size of an imported schema file (JSON or XML/XSD), independent of the JSON:API wrapper.
export const MAX_SCHEMA_IMPORT_BYTES = 2 * 1024 * 1024;

export const MAX_SCHEMA_IMPORT_NOTICE_FIELDS = 12;
export const MAX_SCHEMA_IMPORT_NOTICE_FIELD_LENGTH = 80;

export const SCHEMA_IMPORT_FORMATS = ['json', 'waimea', 'xsd', 'formcycle'] as const;

export type SchemaImportFormat = typeof SCHEMA_IMPORT_FORMATS[number];

export const SCHEMA_IMPORT_NOTICE_CODES = [
    'time_mapped_to_text',
    'editable_combo_mapped_to_select',
    'readonly_calculated_field',
    'js_computation_unmapped',
    'js_multi_value_switch_unmapped',
    'js_confirm_dialog_unmapped',
    'js_mutual_exclusion_unmapped',
    'js_dead_boilerplate_ignored',
    'prefilled_values_discarded',
    'template_checkbox_text_discarded',
    'encoding_loss_suspected',
    'formcycle_data_skeleton_only',
    'xsd_unsupported_construct_skipped',
    'xsd_recursion_truncated'
] as const;

export type SchemaImportNoticeCode = typeof SCHEMA_IMPORT_NOTICE_CODES[number];

/** Value-free structured notice for schema imports (machine-safe field refs only, max 12 items, max 80 chars each). */
export interface SchemaImportNotice {
    code: SchemaImportNoticeCode
    count?: number
    fields?: string[]
}

export interface SchemaImportSummary {
    format: SchemaImportFormat
    sections: number
    fields: number
    conditionalFields: number
    notices: SchemaImportNotice[]
}

export const SCHEMA_IMPORT_ACCEPT = '.json,.xml,.xsd,application/json,application/xml,text/xml';

const XML_FILE_EXTENSION_PATTERN = /\.(?:xml|xsd)$/iu;
const JSON_FILE_EXTENSION_PATTERN = /\.json$/iu;

export function resolveSchemaImportContentType(file: { name?: string, type?: string }): 'application/json' | 'application/xml' {
    const name = typeof file.name === 'string' ? file.name.trim() : '';
    if (XML_FILE_EXTENSION_PATTERN.test(name)) {
        return 'application/xml';
    }
    if (JSON_FILE_EXTENSION_PATTERN.test(name)) {
        return 'application/json';
    }

    const mediaType = typeof file.type === 'string'
        ? file.type.split(';', 1)[0]?.trim().toLowerCase() ?? ''
        : '';
    if (mediaType === 'application/xml' || mediaType === 'text/xml' || mediaType.endsWith('+xml')) {
        return 'application/xml';
    }

    return 'application/json';
}
