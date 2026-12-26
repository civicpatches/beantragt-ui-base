import { Parser } from 'htmlparser2';
import type { FormField, FormFieldFormat, FormFieldType, FormSchema, FormSection } from '~~/app/types/form';
import type { SchemaImportNotice } from '#shared/schema-file-import';
import {
    MAX_IMPORT_FIELDS_PER_SECTION,
    MAX_IMPORT_SECTIONS,
    MAX_IMPORT_TOTAL_FIELDS,
    deriveFallbackTitle,
    inferCrmKey,
    inferPrivacySuggestion,
    normalizeWhitespace,
    toMachineId,
    truncateText
} from '../builder';
import type { ParsedXmlDocument, SchemaImportAdapter, SchemaImportAdapterResult, XmlNode } from '../types';
import { findChild, findChildren } from '../xml-admission';

const MAX_FORMCYCLE_LABEL_LENGTH = 120;
const MAX_FORMCYCLE_LABEL_HTML_INPUT = 4096;
const MAX_FORMCYCLE_SOURCE_PATH_LENGTH = 200;
const HUNGARIAN_PREFIX_PATTERN = /^(?:tf|ta|sel|cb|rb|xi|upl)(?=[A-ZÄÖÜ_0-9])/iu;
const BLOCK_HTML_TAGS = new Set(['p', 'div', 'br', 'li', 'tr', 'td', 'th', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
const IGNORED_HTML_TAGS = new Set(['script', 'style']);

interface FormCycleFieldStub {
    name: string
    alias: string
    label: string
}

function sanitizeAttributeText(value: string | undefined, maxLength: number): string {
    return truncateText(
        normalizeWhitespace(
            // eslint-disable-next-line no-control-regex
            (value ?? '').replace(/[\x00-\x1F\x7F]+/gu, ' ')
        ),
        maxLength
    );
}

/**
 * Extracts plain text from FormCycle's structural `<label>` HTML snippet (author-defined
 * template metadata, never citizen input), decoding HTML entities safely in linear time.
 */
function extractFormCycleLabelHtml(raw: string | undefined): string {
    if (!raw) return '';
    const bounded = raw.slice(0, MAX_FORMCYCLE_LABEL_HTML_INPUT);
    const parts: string[] = [];
    let ignoredDepth = 0;

    const parser = new Parser({
        onopentag(name) {
            const lower = name.toLowerCase();
            if (IGNORED_HTML_TAGS.has(lower)) {
                ignoredDepth += 1;
            } else if (BLOCK_HTML_TAGS.has(lower)) {
                parts.push(' ');
            }
        },
        ontext(text) {
            if (ignoredDepth === 0) {
                parts.push(text);
            }
        },
        onclosetag(name) {
            const lower = name.toLowerCase();
            if (IGNORED_HTML_TAGS.has(lower)) {
                ignoredDepth = Math.max(0, ignoredDepth - 1);
            } else if (BLOCK_HTML_TAGS.has(lower)) {
                parts.push(' ');
            }
        }
    }, { decodeEntities: true });

    parser.write(bounded);
    parser.end();

    return truncateText(
        normalizeWhitespace(
            // eslint-disable-next-line no-control-regex
            parts.join('').replace(/\u00A0/gu, ' ').replace(/[\x00-\x1F\x7F]+/gu, ' ')
        ),
        MAX_FORMCYCLE_LABEL_LENGTH
    );
}

function humanizeFormCycleName(name: string): string {
    const withoutPrefix = name.replace(HUNGARIAN_PREFIX_PATTERN, '');
    const spaced = withoutPrefix
        .replace(/([a-zäöüß0-9])([A-ZÄÖÜ])/gu, '$1 $2')
        .replace(/[_.-]+/gu, ' ');
    const normalized = normalizeWhitespace(spaced);
    if (!normalized) return 'Feld';
    return normalized[0]!.toUpperCase() + normalized.slice(1);
}

function inferFormCycleFieldShape(name: string, label: string, hasExplicitLabel: boolean): { type: FormFieldType, format?: FormFieldFormat } {
    // Explicit widget type prefixes from FormCycle take precedence over generic text heuristics.
    if (/^upl(?=[A-ZÄÖÜ_0-9])/iu.test(name)) {
        return { type: 'file' };
    }
    if (/^cb(?=[A-ZÄÖÜ_0-9])/iu.test(name)) {
        return { type: 'checkbox' };
    }
    if (/^ta(?=[A-ZÄÖÜ_0-9])/iu.test(name)) {
        return { type: 'textarea' };
    }

    const lowLabel = label.toLowerCase();
    // When an author-defined <label> is present, ignore copy-pasted internal widget names
    // (e.g. tf_postleitzahl1 labeled "Gemarkung") so stale names never poison the field type.
    const lowName = hasExplicitLabel ? '' : name.toLowerCase();

    if (/\b(?:hochladen|upload|dateianhang)\b/iu.test(lowLabel)) {
        return { type: 'file' };
    }
    if (/\b(?:einwilligung|zustimmung|bestaetigung|bestätigung|checkbox)\b/iu.test(lowLabel)) {
        return { type: 'checkbox' };
    }
    if ((lowName && /(?:bemerkung|kommentar|beschreibung|begruendung|begründung|anmerkung|nachricht)/iu.test(lowName))
      || /\b(?:bemerkung|kommentar|beschreibung|begründung|begruendung|anmerkung|nachricht)\b/iu.test(lowLabel)) {
        return { type: 'textarea' };
    }
    if ((lowName && /(?:e[-_]?mail)/iu.test(lowName)) || /\be-?mail\b/iu.test(lowLabel)) {
        return { type: 'email' };
    }
    if ((lowName && /(?:telefon|telefax|phone|mobilnummer|handy)/iu.test(lowName))
      || /\b(?:telefon|telefonnummer|telefax|fax|phone|mobil|handy)\b/iu.test(lowLabel)) {
        return { type: 'tel' };
    }
    if ((lowName && /(?:datum|geburtsdatum|(?:^|[._-])date$)/iu.test(lowName))
      || /\b(?:datum|geburtsdatum|date)\b/iu.test(lowLabel)) {
        return { type: 'date' };
    }
    if ((lowName && /(?:anzahl|betrag|summe|menge|gesamttage)/iu.test(lowName))
      || /\b(?:anzahl|betrag|summe|menge)\b/iu.test(lowLabel)) {
        return { type: 'number' };
    }
    if ((lowName && /(?:postleitzahl|(?:^|[._-])plz$)/iu.test(lowName))
      || /\b(?:plz|postleitzahl)\b/iu.test(lowLabel)) {
        return { type: 'text', format: 'postal_code' };
    }
    return { type: 'text' };
}

function collectFieldsInsideForm(node: XmlNode, seen: Map<string, FormCycleFieldStub>): void {
    for (const child of node.children) {
        if (child.localName === 'field') {
            // CRITICAL PII RULE: inspect ONLY structural metadata (name/alias attributes and
            // author-defined <label>), NEVER <plainValue>, <values>, <value>, or direct field text!
            const rawName = sanitizeAttributeText(child.attributes.name, MAX_FORMCYCLE_SOURCE_PATH_LENGTH);
            const rawAlias = sanitizeAttributeText(child.attributes.alias, MAX_FORMCYCLE_LABEL_LENGTH);
            const labelNode = findChild(child, 'label');
            const rawLabel = extractFormCycleLabelHtml(labelNode?.text);
            const key = rawName || rawAlias;
            if (!key) continue;

            const existing = seen.get(key);
            if (!existing) {
                if (seen.size >= MAX_IMPORT_TOTAL_FIELDS) return;
                seen.set(key, { name: rawName || rawAlias, alias: rawAlias, label: rawLabel });
            } else {
                if (!existing.alias && rawAlias) existing.alias = rawAlias;
                if (!existing.label && rawLabel) existing.label = rawLabel;
            }
            continue;
        }
        collectFieldsInsideForm(child, seen);
    }
}

export const formcycleSchemaImportAdapter: SchemaImportAdapter = {
    format: 'formcycle',

    matches(doc: ParsedXmlDocument): boolean {
        return doc.root.localName === 'xfc-data';
    },

    convert(doc: ParsedXmlDocument, options: { fileName?: string }): SchemaImportAdapterResult {
        let projectName = '';
        const fieldStubs = new Map<string, FormCycleFieldStub>();

        // Real FormCycle exports wrap <process> in <processes>; also accept direct <process> children.
        const processes: XmlNode[] = [...findChildren(doc.root, 'process')];
        for (const processesWrapper of findChildren(doc.root, 'processes')) {
            processes.push(...findChildren(processesWrapper, 'process'));
        }

        for (const processNode of processes) {
            if (!projectName) {
                projectName = sanitizeAttributeText(processNode.attributes['project-name'], MAX_FORMCYCLE_LABEL_LENGTH);
            }
            for (const formNode of findChildren(processNode, 'form')) {
                collectFieldsInsideForm(formNode, fieldStubs);
            }
        }

        // Also support flat <xfc-data><form><field .../></form></xfc-data> exports without <process>.
        for (const formNode of findChildren(doc.root, 'form')) {
            collectFieldsInsideForm(formNode, fieldStubs);
        }

        const title = projectName || deriveFallbackTitle(options.fileName, 'FormCycle-Entwurf');
        const usedSectionIds = new Set<string>();
        const usedFieldIds = new Set<string>();
        const fields: FormField[] = [];

        for (const stub of fieldStubs.values()) {
            const hasExplicitLabel = stub.label.length > 0;
            const aliasLabel = stub.alias && stub.alias !== stub.name ? stub.alias : '';
            const label = stub.label || aliasLabel || humanizeFormCycleName(stub.name);
            const { type, format } = inferFormCycleFieldShape(stub.name, label, hasExplicitLabel);
            const fieldId = toMachineId(stub.name, 'feld', usedFieldIds);
            const semanticName = hasExplicitLabel ? '' : stub.name;
            const crmKey = inferCrmKey(semanticName, label);
            const privacySuggestion = inferPrivacySuggestion(semanticName, label, type);

            const field: FormField = {
                id: fieldId,
                type,
                label,
                required: false,
                semantics: { sourcePath: stub.name }
            };

            if (format) field.format = format;
            if (crmKey) field.crm_key = crmKey;
            if (privacySuggestion.privacy) field.privacy = privacySuggestion.privacy;
            if (privacySuggestion.sensitive) field.sensitive = true;

            fields.push(field);
        }

        const sections: FormSection[] = [];
        for (let offset = 0; offset < fields.length && sections.length < MAX_IMPORT_SECTIONS; offset += MAX_IMPORT_FIELDS_PER_SECTION) {
            const slice = fields.slice(offset, offset + MAX_IMPORT_FIELDS_PER_SECTION);
            const partIndex = sections.length + 1;
            sections.push({
                id: toMachineId(partIndex === 1 ? 'formularfelder' : `formularfelder_${partIndex}`, `abschnitt_${partIndex}`, usedSectionIds),
                title: partIndex === 1 ? 'Formularfelder' : `Formularfelder (${partIndex})`,
                fields: slice
            });
        }

        const notices: SchemaImportNotice[] = [
            {
                code: 'formcycle_data_skeleton_only',
                count: fields.length
            }
        ];

        const schema: FormSchema = {
            title,
            version: 1,
            sections
        };

        return {
            schema,
            conditionalFields: 0,
            notices
        };
    }
};
