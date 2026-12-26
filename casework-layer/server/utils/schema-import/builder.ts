import type { FormField, FormFieldPrivacyKind, FormSchema } from '~~/app/types/form';
import { validateImportedFormSchema } from '~~/app/utils/form-schema';
import {
    MAX_SCHEMA_IMPORT_NOTICE_FIELD_LENGTH,
    MAX_SCHEMA_IMPORT_NOTICE_FIELDS,
    type SchemaImportFormat,
    type SchemaImportNotice,
    type SchemaImportNoticeCode
} from '#shared/schema-file-import';
import { SchemaImportError, type SchemaFileImportResult, type SchemaImportAdapterResult } from './types';

export const MAX_IMPORT_SECTIONS = 30;
export const MAX_IMPORT_FIELDS_PER_SECTION = 100;
export const MAX_IMPORT_TOTAL_FIELDS = 300;
export const MAX_IMPORTED_VALIDATION_PATTERN_BYTES = 160;

const MAX_TITLE_CODE_POINTS = 255;
const MAX_FILENAME_LENGTH = 120;
const MAX_VALIDATION_PATTERN_QUANTIFIER_BOUND = 256;
const MAX_VALIDATION_PATTERN_GROUP_DEPTH = 16;
const MAX_VALIDATION_PATTERN_UNBOUNDED_QUANTIFIERS = 2;
const MAX_VALIDATION_PATTERN_VARIABLE_QUANTIFIERS = 4;
const DEFAULT_IMPORTED_TITLE = 'Importiertes Formular';

const utf8Encoder = new TextEncoder();

const PATTERN_ALLOWED_FIELD_TYPES = new Set<FormField['type']>(['text', 'textarea', 'email', 'tel']);
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_PATTERN = /[\x00-\x1F\x7F]/u;

const UNSAFE_MACHINE_IDS = new Set<string>([
    ...Object.getOwnPropertyNames(Object.prototype),
    ...Object.getOwnPropertyNames(Object.prototype).map(key => key.toLowerCase()),
    '__proto__',
    'constructor',
    'prototype',
    'tostring',
    'valueof',
    '$ref',
    '$dynamicref',
    '$recursiveref',
    '_anonymized',
    '__beantragt_encrypted',
    '__beantragt_redacted'
]);

// Transliterated ASCII exclusion tokens (inputs are transliterated before checking).
const THIRD_PARTY_OR_LOCATION_EXCLUSIONS = [
    'vertretung',
    'vertreter',
    'bevollmaechtigt',
    'dzb.',
    'dzb_',
    'altgeraet',
    'korrektur',
    'lieferanschrift',
    'lieferadresse',
    'lieferort',
    'standort',
    'vorhaben',
    'einsatzort',
    'bauort',
    'veranstaltungsort',
    'objektanschrift'
];

const CRIMINAL_OFFENSE_PATTERNS = [
    /\bstraf[a-z]*\b/u,
    /\bvorstrafe[a-z]*\b/u,
    /\b(?:fuehrungszeugnis|fuhrungszeugnis)\b/u,
    /\bpolizeilich[a-z]*\b/u
];

const SPECIAL_CATEGORY_PATTERNS = [
    /\bschwerbehin[a-z]*\b/u,
    /\bsgb[\s_-]*(?:ix|9)\b/u,
    /\bbehinderung[a-z]*\b/u,
    /\bgdb\b/u,
    /\bgrad[\s_-]*der[\s_-]*behinderung\b/u,
    /\bgesundheit[a-z]*\b/u,
    /\bkrank(?:heit|en|meldung)[a-z]*\b/u,
    /\berkrankung[a-z]*\b/u,
    /\bdiagnos(?:e|is|en|edaten)?\b/u,
    /\barzt[a-z]*\b/u,
    /\battest[a-z]*\b/u,
    /\bmedikament[a-z]*\b/u,
    /\bpflegegrad[a-z]*\b/u,
    /\bimpfung[a-z]*\b/u,
    /\binfektion[a-z]*\b/u,
    /\bhealth[a-z]*\b/u,
    /\bmedical[a-z]*\b/u,
    /\bdisability[a-z]*\b/u,
    /\breligion[a-z]*\b/u,
    /\bkonfession[a-z]*\b/u,
    /\bweltanschauung[a-z]*\b/u,
    /\bgewerkschaft[a-z]*\b/u,
    /\bethni(?:sch|c)[a-z]*\b/u,
    /\bbiometr(?:ie|isch|ic)[a-z]*\b/u,
    /\bgenet(?:ik|isch|ic)[a-z]*\b/u,
    /\bsexual[a-z]*\b/u,
    /\bsexuell[a-z]*\b/u
];

const FINANCIAL_PRIVACY_PATTERNS = [
    /\biban\b/u,
    /\bbic\b/u,
    /\bkontoinhaber[a-z]*\b/u,
    /\bbankverbindung[a-z]*\b/u,
    /\bkontonummer[a-z]*\b/u,
    /\baccount[\s_-]*holder\b/u,
    /\bbank[\s_-]*account\b/u
];

const CONTACT_PRIVACY_PATTERNS = [
    /\btelefon(?:nummer)?\b/u,
    /\bphone(?:[\s_-]*number)?\b/u,
    /\bhandy\b/u,
    /\bmobil(?:funk|telefon|nummer)?\b/u,
    /\be[\s_-]?mail(?:adresse)?\b/u,
    /\bpostleitzahl\b/u,
    /\bplz\b/u,
    /\bpostal[\s_-]*code\b/u,
    /\bstrasse\b/u,
    /\bstreet\b/u,
    /\bhausnummer\b/u,
    /\bwohnort\b/u,
    /\banschrift\b/u,
    /\badresse\b/u,
    /\baddress\b/u
];

const IDENTITY_PRIVACY_PATTERNS = [
    /\bfamilienname\b/u,
    /\bnachname\b/u,
    /\bvorname\b/u,
    /\bsurname\b/u,
    /\bforename\b/u,
    /\bfirst[\s_-]*name\b/u,
    /\blast[\s_-]*name\b/u,
    /\bfull[\s_-]*name\b/u,
    /\bgeburts(?:datum|tag|ort|name)\b/u,
    /\bbirth[\s_-]*(?:date|day|place|name)\b/u,
    /\bpersonalnummer\b/u,
    /\bsteuer[\s_-]?id\b/u,
    /\bsteueridentifikationsnummer\b/u,
    /\btax[\s_-]?id\b/u,
    /\bausweis(?:nummer)?\b/u,
    /\bpersonalausweis\b/u,
    /\bpassnummer\b/u,
    /\bsozialversicherungsnummer\b/u,
    /\bstaatsangehoerigkeit\b/u,
    /\bnationalitaet\b/u,
    /\bnationality\b/u,
    /\bfamilienstand\b/u,
    /\bgeschlecht\b/u,
    /\bgender\b/u,
    /\bvertretung[a-z]*\b/u,
    /\bvertreter[a-z]*\b/u
];

const PERSON_QUALIFIED_NAME_PATTERN = /(?:^|[._-])(?:mitarbeiter|mitarbeiterin|person|antragsteller|antragstellerin|applicant|citizen|beschaeftigter|beschaeftigte)\.(?:name|nachname|familienname|vorname)$/iu;
const PERSON_QUALIFIED_LAST_NAME_PATTERN = /(?:^|[._-])(?:mitarbeiter|mitarbeiterin|person|antragsteller|antragstellerin|applicant|citizen|beschaeftigter|beschaeftigte)\.name$/iu;
const PERSON_OR_ADDRESS_CITY_NAME_PATTERN = /(?:^|[._-])(?:mitarbeiter|mitarbeiterin|person|antragsteller|antragstellerin|applicant|citizen|beschaeftigter|beschaeftigte|anschrift|adresse|wohnadresse|wohnanschrift|meldeadresse|kontakt|address)\.(?:ort|stadt|city)$/iu;
const PERSON_OR_ADDRESS_SECTION_PATTERN = /\b(?:antragsteller|antragstellerin|person|persoenlich|mitarbeiter|mitarbeiterin|applicant|citizen|anschrift|adresse|wohnadresse|wohnanschrift|meldeadresse|kontakt|address)\b/iu;

export function normalizeWhitespace(value: string | undefined): string {
    return (value ?? '').replace(/\s+/gu, ' ').trim();
}

export function truncateText(value: string, maxLength: number): string {
    if (maxLength <= 0 || !value) return '';
    if (value.length <= maxLength) return value;
    // Slice to at most 2 * maxLength UTF-16 code units before code-point splitting
    // to avoid allocating multi-million-element arrays on large inputs while staying surrogate-safe.
    const bounded = value.slice(0, maxLength * 2);
    const chars = [...bounded];
    return chars.length <= maxLength ? bounded : chars.slice(0, maxLength).join('').trim();
}

function transliterateGerman(value: string): string {
    return value
        .replace(/ä/gu, 'ae')
        .replace(/ö/gu, 'oe')
        .replace(/ü/gu, 'ue')
        .replace(/Ä/gu, 'ae')
        .replace(/Ö/gu, 'oe')
        .replace(/Ü/gu, 'ue')
        .replace(/ß/gu, 'ss')
        .normalize('NFD')
        .replace(/[\u0300-\u036F]/gu, '');
}

function sanitizeMachineToken(value: string): string {
    let base = transliterateGerman(value)
        .toLowerCase()
        .replace(/[^a-z0-9_]+/gu, '_')
        .replace(/^_+|_+$/gu, '')
        .replace(/_+/gu, '_');
    if (base && !/^[a-z]/u.test(base)) {
        base = `f_${base}`;
    }
    return base.slice(0, 96);
}

export function toMachineId(seed: string, fallback: string, used: Set<string>): string {
    let base = sanitizeMachineToken(seed);
    if (!base) {
        base = sanitizeMachineToken(fallback) || 'feld';
    }

    let candidate = base;
    let suffix = 2;
    while (used.has(candidate) || UNSAFE_MACHINE_IDS.has(candidate)) {
        const ending = `_${suffix}`;
        candidate = `${base.slice(0, 100 - ending.length)}${ending}`;
        suffix++;
    }
    used.add(candidate);
    return candidate;
}

export function sanitizeFieldRef(name: string): string {
    return transliterateGerman(name)
        // eslint-disable-next-line no-control-regex
        .replace(/[\x00-\x1F\x7F]+/gu, '')
        .replace(/[^A-Za-z0-9._-]+/gu, '_')
        .replace(/_+/gu, '_')
        .replace(/^_+|_+$/gu, '')
        .slice(0, MAX_SCHEMA_IMPORT_NOTICE_FIELD_LENGTH);
}

export function sanitizeImportFileName(fileName: string | undefined): string | undefined {
    if (!fileName) return undefined;
    const baseName = fileName.split(/[/\\]/u).at(-1) ?? '';
    const cleaned = normalizeWhitespace(
        // eslint-disable-next-line no-control-regex
        baseName.replace(/[\x00-\x1F\x7F]+/gu, '')
    ).slice(0, MAX_FILENAME_LENGTH);
    return cleaned || undefined;
}

export function deriveFallbackTitle(fileName: string | undefined, fallback = DEFAULT_IMPORTED_TITLE): string {
    const cleanFileName = sanitizeImportFileName(fileName);
    if (cleanFileName) {
        const stem = normalizeWhitespace(
            cleanFileName.replace(/\.(?:xml|xsd|json)$/iu, '').replace(/[_-]+/gu, ' ')
        );
        if (stem) return stem;
    }
    return fallback;
}

interface ParsedQuantifier {
    endIndex: number
    min: number
    max: number
}

function readQuantifierAt(pattern: string, startIndex: number): ParsedQuantifier | null {
    const ch = pattern[startIndex];
    if (ch === '*') {
        const lazy = pattern[startIndex + 1] === '?' ? 1 : 0;
        return { endIndex: startIndex + lazy, min: 0, max: Number.POSITIVE_INFINITY };
    }
    if (ch === '+') {
        const lazy = pattern[startIndex + 1] === '?' ? 1 : 0;
        return { endIndex: startIndex + lazy, min: 1, max: Number.POSITIVE_INFINITY };
    }
    if (ch === '?') {
        const lazy = pattern[startIndex + 1] === '?' ? 1 : 0;
        return { endIndex: startIndex + lazy, min: 0, max: 1 };
    }
    if (ch === '{') {
        const close = pattern.indexOf('}', startIndex + 1);
        if (close === -1) return null;
        const body = pattern.slice(startIndex + 1, close);
        const match = /^(\d+)(?:,(\d*))?$/u.exec(body);
        if (!match) return null;
        const min = Number.parseInt(match[1]!, 10);
        const max = match[2] === undefined
            ? min
            : match[2] === ''
                ? Number.POSITIVE_INFINITY
                : Number.parseInt(match[2], 10);
        if (!Number.isSafeInteger(min) || (Number.isFinite(max) && (!Number.isSafeInteger(max) || max < min))) {
            return null;
        }
        const lazy = pattern[close + 1] === '?' ? 1 : 0;
        return { endIndex: close + lazy, min, max };
    }
    return null;
}

function hasUnsafeRegexConstruct(pattern: string): boolean {
    const groupStack: Array<{ hasVariableQuantifier: boolean, hasAlternation: boolean }> = [];
    let inCharClass = false;
    let charClassContentCount = 0;
    let charClassStartIndex = -1;
    let unboundedQuantifierCount = 0;
    let variableQuantifierCount = 0;

    const exceedsQuantifierBudget = (quantifier: ParsedQuantifier): boolean => {
        if (quantifier.min > MAX_VALIDATION_PATTERN_QUANTIFIER_BOUND
          || (Number.isFinite(quantifier.max) && quantifier.max > MAX_VALIDATION_PATTERN_QUANTIFIER_BOUND)) {
            return true;
        }
        if (!Number.isFinite(quantifier.max)) {
            unboundedQuantifierCount++;
            if (unboundedQuantifierCount > MAX_VALIDATION_PATTERN_UNBOUNDED_QUANTIFIERS) return true;
        }
        if (quantifier.min !== quantifier.max) {
            variableQuantifierCount++;
            if (variableQuantifierCount > MAX_VALIDATION_PATTERN_VARIABLE_QUANTIFIERS) return true;
        }
        return false;
    };

    for (let i = 0; i < pattern.length; i++) {
        const ch = pattern[i]!;

        if (ch === '\\') {
            const next = pattern[i + 1];
            if (next === undefined) return true;
            // Reject XSD-only character escapes (\i, \I, \c, \C) and JS-only Unicode escapes (\u...) rejected by PHP PCRE2.
            if (next === 'i' || next === 'I' || next === 'c' || next === 'C' || next === 'u') return true;
            if (inCharClass) {
                charClassContentCount++;
            } else {
                // Reject numeric and named backreferences.
                if (next >= '1' && next <= '9') return true;
                if (next === 'k' && pattern[i + 2] === '<') return true;
            }
            i++;
            continue;
        }

        if (inCharClass) {
            if (ch === '-' && pattern[i + 1] === '[') {
                // Reject XSD character-class subtraction such as [a-z-[d]].
                return true;
            }
            if (ch === ']') {
                // Reject empty character classes ([] and [^]) which are syntax errors in PHP PCRE2.
                if (charClassContentCount === 0) return true;
                inCharClass = false;
                continue;
            }
            if (ch === '^' && i === charClassStartIndex + 1) {
                continue;
            }
            charClassContentCount++;
            continue;
        }

        if (ch === '[') {
            inCharClass = true;
            charClassContentCount = 0;
            charClassStartIndex = i;
            continue;
        }

        if (ch === '(') {
            if (groupStack.length >= MAX_VALIDATION_PATTERN_GROUP_DEPTH) return true;
            if (pattern[i + 1] === '?') {
                const kind = pattern[i + 2];
                if (kind === '=' || kind === '!') return true;
                if (kind === '<') {
                    const look = pattern[i + 3];
                    if (look === '=' || look === '!') return true;
                    const closeName = pattern.indexOf('>', i + 3);
                    if (closeName === -1) return true;
                    i = closeName;
                } else if (kind === ':') {
                    i += 2;
                } else {
                    return true;
                }
            }
            groupStack.push({ hasVariableQuantifier: false, hasAlternation: false });
            continue;
        }

        if (ch === '|') {
            const top = groupStack.at(-1);
            if (top) top.hasAlternation = true;
            continue;
        }

        if (ch === ')') {
            const frame = groupStack.pop();
            if (!frame) return true;
            const quantifier = readQuantifierAt(pattern, i + 1);
            if (quantifier) {
                if (exceedsQuantifierBudget(quantifier)) return true;
                if (quantifier.max > 1 && (frame.hasVariableQuantifier || frame.hasAlternation)) {
                    return true;
                }
                i = quantifier.endIndex;
            }
            const parent = groupStack.at(-1);
            if (parent) {
                if (frame.hasVariableQuantifier || (quantifier !== null && quantifier.min !== quantifier.max)) {
                    parent.hasVariableQuantifier = true;
                }
                if (frame.hasAlternation) {
                    parent.hasAlternation = true;
                }
            }
            continue;
        }

        const quantifier = readQuantifierAt(pattern, i);
        if (quantifier) {
            if (exceedsQuantifierBudget(quantifier)) return true;
            const top = groupStack.at(-1);
            if (top && quantifier.min !== quantifier.max) {
                top.hasVariableQuantifier = true;
            }
            i = quantifier.endIndex;
        }
    }

    return inCharClass || groupStack.length !== 0;
}

export function sanitizeImportedValidationPattern(
    raw: string | undefined,
    fieldType: FormField['type']
): string | undefined {
    if (!PATTERN_ALLOWED_FIELD_TYPES.has(fieldType)) return undefined;
    const pattern = (raw ?? '').trim();
    if (!pattern) return undefined;
    if (CONTROL_CHAR_PATTERN.test(pattern)) return undefined;
    if (utf8Encoder.encode(pattern).byteLength > MAX_IMPORTED_VALIDATION_PATTERN_BYTES) return undefined;
    if (hasUnsafeRegexConstruct(pattern)) return undefined;

    try {
        // Verify valid JS Unicode regex syntax so imported patterns never break draft save or citizen checks.
        void new RegExp(pattern, 'u');
    } catch {
        return undefined;
    }

    return pattern;
}

function normalizeSearchableText(value: string): string {
    return transliterateGerman(value.replace(/([a-z0-9])([A-Z])/gu, '$1 $2'))
        .replace(/[_./-]+/gu, ' ')
        .toLowerCase();
}

export function inferCrmKey(sourceName: string, label: string, sectionTitle = ''): string | undefined {
    const lowName = transliterateGerman(sourceName).toLowerCase();
    const lowLabel = transliterateGerman(label).toLowerCase();
    const lowSection = transliterateGerman(sectionTitle).toLowerCase();

    if (THIRD_PARTY_OR_LOCATION_EXCLUSIONS.some(token =>
        lowName.includes(token) || lowLabel.includes(token) || lowSection.includes(token)
    )) {
        return undefined;
    }

    if (/(?:familienname|nachname|surname|last_?name)/iu.test(lowName)
      || PERSON_QUALIFIED_LAST_NAME_PATTERN.test(lowName.trim())
      || /\b(?:familienname|nachname|surname|last\s+name)\b/iu.test(lowLabel)) {
        return 'person.last_name';
    }
    if (/(?:vorname|forename|given_?name|first_?name)/iu.test(lowName)
      || /\b(?:vorname|forename|given\s+name|first\s+name)\b/iu.test(lowLabel)) {
        return 'person.first_name';
    }
    if (/(?:vollname|full_?name|gesamtname)/iu.test(lowName)
      || /\b(?:vollstaendiger\s+name|full\s+name)\b/iu.test(lowLabel)) {
        return 'person.full_name';
    }
    if (/(?:telefon|phone|mobilnummer|handy)/iu.test(lowName)
      || /\b(?:telefon(?:nummer)?|phone(?:\s+number)?|mobil(?:telefon|nummer)?|handy)\b/iu.test(lowLabel)) {
        return 'person.phone';
    }
    if (/(?:e[-_]?mail)/iu.test(lowName) || /\be-?mail(?:adresse)?\b/iu.test(lowLabel)) {
        return 'person.email';
    }
    if (/(?:postleitzahl|postal_?code|zip_?code|(?:^|[._-])plz$)/iu.test(lowName)
      || /\b(?:plz|postleitzahl|postal\s+code|zip\s+code)\b/iu.test(lowLabel)) {
        return 'person.postal_code';
    }

    const trimmedName = lowName.trim();
    const trimmedLabel = lowLabel.trim();
    const hasQualifiedCityName = /(?:wohnort)/iu.test(lowName)
      || PERSON_OR_ADDRESS_CITY_NAME_PATTERN.test(trimmedName)
      || (/^(?:ort|stadt|city)$/iu.test(trimmedName) && (!lowSection || PERSON_OR_ADDRESS_SECTION_PATTERN.test(lowSection)));
    const hasQualifiedCityLabel = /^wohnort$/iu.test(trimmedLabel)
      || (/^(?:ort|stadt|city)$/iu.test(trimmedLabel)
        && (PERSON_OR_ADDRESS_CITY_NAME_PATTERN.test(trimmedName)
          || (!trimmedName.includes('.') && PERSON_OR_ADDRESS_SECTION_PATTERN.test(lowSection))));
    if (hasQualifiedCityName || hasQualifiedCityLabel) {
        return 'person.city';
    }

    if (/(?:strasse|street)/iu.test(lowName)
      || /\b(?:strasse|street)\b/iu.test(lowLabel)) {
        return 'person.street';
    }

    return undefined;
}

export function inferPrivacySuggestion(
    sourceName: string,
    label: string,
    fieldType: FormField['type'],
    options?: string[]
): { privacy?: { kind: FormFieldPrivacyKind }, sensitive?: true } {
    const searchable = normalizeSearchableText([sourceName, label, ...(options ?? [])].join(' '));

    if (CRIMINAL_OFFENSE_PATTERNS.some(pattern => pattern.test(searchable))) {
        return { privacy: { kind: 'criminal_offense' }, sensitive: true };
    }
    if (SPECIAL_CATEGORY_PATTERNS.some(pattern => pattern.test(searchable))) {
        return { privacy: { kind: 'special_category' }, sensitive: true };
    }
    if (FINANCIAL_PRIVACY_PATTERNS.some(pattern => pattern.test(searchable))) {
        return { privacy: { kind: 'financial' } };
    }
    if (fieldType === 'email' || fieldType === 'tel' || fieldType === 'address'
      || CONTACT_PRIVACY_PATTERNS.some(pattern => pattern.test(searchable))) {
        return { privacy: { kind: 'contact' } };
    }
    if (IDENTITY_PRIVACY_PATTERNS.some(pattern => pattern.test(searchable))
      || PERSON_QUALIFIED_NAME_PATTERN.test(transliterateGerman(sourceName.trim()))) {
        return { privacy: { kind: 'identity' } };
    }

    return {};
}

export function normalizeImportNotices(notices: readonly SchemaImportNotice[]): SchemaImportNotice[] {
    const grouped = new Map<SchemaImportNoticeCode, {
        hasCount: boolean
        count: number
        fields: string[]
        seenFields: Set<string>
    }>();

    for (const notice of notices) {
        let entry = grouped.get(notice.code);
        if (!entry) {
            entry = { hasCount: false, count: 0, fields: [], seenFields: new Set() };
            grouped.set(notice.code, entry);
        }
        if (typeof notice.count === 'number' && Number.isFinite(notice.count) && notice.count >= 0) {
            entry.hasCount = true;
            entry.count += Math.trunc(notice.count);
        }
        if (Array.isArray(notice.fields)) {
            for (const rawField of notice.fields) {
                const clean = sanitizeFieldRef(rawField);
                if (!clean || entry.seenFields.has(clean)) continue;
                entry.seenFields.add(clean);
                if (entry.fields.length < MAX_SCHEMA_IMPORT_NOTICE_FIELDS) {
                    entry.fields.push(clean);
                }
            }
        }
    }

    const result: SchemaImportNotice[] = [];
    for (const [code, entry] of grouped) {
        const normalized: SchemaImportNotice = { code };
        if (entry.hasCount) {
            normalized.count = entry.count;
        } else if (entry.seenFields.size > MAX_SCHEMA_IMPORT_NOTICE_FIELDS) {
            normalized.count = entry.seenFields.size;
        }
        if (entry.fields.length > 0) {
            normalized.fields = entry.fields;
        }
        result.push(normalized);
    }
    return result;
}

export function finalizeImportedXmlSchema(
    result: SchemaImportAdapterResult,
    format: Exclude<SchemaImportFormat, 'json'>,
    fileName?: string
): SchemaFileImportResult {
    const cleanFileName = sanitizeImportFileName(fileName);
    const normalizedTitle = truncateText(
        normalizeWhitespace(result.schema.title) || deriveFallbackTitle(cleanFileName),
        MAX_TITLE_CODE_POINTS
    ) || DEFAULT_IMPORTED_TITLE;

    const candidate: FormSchema = {
        ...result.schema,
        title: normalizedTitle,
        version: result.schema.version ?? 1,
        source: result.schema.source ?? {
            type: 'text',
            ...(cleanFileName ? { fileName: cleanFileName } : {}),
            mediaType: 'application/xml'
        }
    };

    const plainSchema = JSON.parse(JSON.stringify(candidate)) as FormSchema;
    const validated = validateImportedFormSchema(plainSchema);
    if (!validated) {
        throw new SchemaImportError(422, 'errors.schema.importShape');
    }

    let fieldCount = 0;
    let detectedConditionals = 0;
    for (const section of plainSchema.sections) {
        fieldCount += section.fields.length;
        for (const field of section.fields) {
            if (field.conditionalOn) detectedConditionals++;
        }
    }

    const conditionalFields = Number.isFinite(result.conditionalFields) && result.conditionalFields >= 0
        ? Math.max(Math.trunc(result.conditionalFields), detectedConditionals)
        : detectedConditionals;

    return {
        title: validated.title,
        description: validated.description ?? '',
        definition: JSON.stringify(plainSchema),
        importSummary: {
            format,
            sections: plainSchema.sections.length,
            fields: fieldCount,
            conditionalFields,
            notices: normalizeImportNotices(result.notices)
        }
    };
}
