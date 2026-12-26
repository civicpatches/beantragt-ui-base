import type { FormField, FormFieldFormat, FormFieldType, FormFieldValidation, FormSchema, FormSection } from '~~/app/types/form';
import type { SchemaImportNotice } from '#shared/schema-file-import';
import {
    MAX_IMPORT_FIELDS_PER_SECTION,
    MAX_IMPORT_SECTIONS,
    MAX_IMPORT_TOTAL_FIELDS,
    deriveFallbackTitle,
    inferCrmKey,
    inferPrivacySuggestion,
    normalizeWhitespace,
    sanitizeFieldRef,
    sanitizeImportedValidationPattern,
    toMachineId,
    truncateText
} from '../builder';
import type { ParsedXmlDocument, SchemaImportAdapter, SchemaImportAdapterResult, XmlNode } from '../types';
import { findChildren } from '../xml-admission';

export const MAX_XSD_TYPE_DEPTH = 12;
export const MAX_XSD_EXPANSION_STEPS = 5_000;

const XSD_NAMESPACE_URI = 'http://www.w3.org/2001/XMLSchema';
const XSD_ROOT_TAG_PATTERN = /^(?:xs|xsd):schema$/iu;
const MAX_XSD_IDENTIFIER_INPUT_CHARS = 512;
const MAX_XSD_LABEL_CHARS = 240;
const MAX_XSD_DESCRIPTION_CHARS = 2000;
const MAX_XSD_SOURCE_PATH_CHARS = 1000;
const MAX_XSD_OPTIONS = 100;
const TIME_PATTERN = '^([01]\\d|2[0-3]):[0-5]\\d$';

const UNSUPPORTED_TOP_LEVEL_CONSTRUCTS = new Set([
    'import',
    'include',
    'redefine',
    'override',
    'attributegroup',
    'notation'
]);

const UNSUPPORTED_INNER_CONSTRUCTS = new Set([
    'any',
    'anyattribute',
    'attributegroup',
    'key',
    'keyref',
    'unique'
]);

const XSD_INTEGER_TYPES = new Set([
    'integer',
    'int',
    'long',
    'short',
    'byte',
    'positiveinteger',
    'nonnegativeinteger',
    'negativeinteger',
    'nonpositiveinteger',
    'unsignedint',
    'unsignedlong',
    'unsignedshort',
    'unsignedbyte'
]);

const XSD_DECIMAL_TYPES = new Set(['decimal', 'float', 'double']);

interface SimpleTypeSpec {
    baseType: string
    enumerations: string[]
    minLength?: number
    maxLength?: number
    min?: number
    max?: number
    step?: number
    pattern?: string
}

interface XsdIndex {
    complexTypes: Map<string, XmlNode>
    simpleTypes: Map<string, XmlNode>
    topElements: Map<string, XmlNode>
    topElementOrder: XmlNode[]
    groups: Map<string, XmlNode>
}

interface XsdConvertState {
    index: XsdIndex
    sections: FormSection[]
    usedSectionIds: Set<string>
    usedFieldIds: Set<string>
    totalFields: number
    expansionSteps: number
    budgetExhausted: boolean
    unsupportedCount: number
    unsupportedRefs: string[]
    recursionCount: number
    recursionRefs: string[]
    timeFieldRefs: string[]
}

interface ChildElementEntry {
    node: XmlNode
    optional: boolean
}

function stripQNamePrefix(name: string | undefined): string {
    const trimmed = (name ?? '').trim();
    const colon = trimmed.indexOf(':');
    return colon >= 0 ? trimmed.slice(colon + 1) : trimmed;
}

function hasXsdNamespace(root: XmlNode): boolean {
    for (const [key, value] of Object.entries(root.attributes)) {
        if ((key === 'xmlns' || key.startsWith('xmlns:')) && value.trim() === XSD_NAMESPACE_URI) {
            return true;
        }
    }
    return false;
}

function humanizeIdentifier(raw: string): string {
    const bounded = stripQNamePrefix(raw.slice(0, MAX_XSD_IDENTIFIER_INPUT_CHARS));
    const clean = bounded
        .replace(/([a-zäöüß0-9])([A-ZÄÖÜ])/gu, '$1 $2')
        .replace(/(?<=[A-ZÄÖÜ])(?=[A-ZÄÖÜ][a-zäöüß])/gu, ' ')
        .replace(/[_.-]+/gu, ' ');
    const normalized = normalizeWhitespace(clean);
    if (!normalized) return 'Feld';
    const titled = normalized[0]!.toUpperCase() + normalized.slice(1);
    return truncateText(titled, MAX_XSD_LABEL_CHARS);
}

function readDocumentation(node: XmlNode | undefined): string {
    if (!node) return '';
    const annotations = findChildren(node, 'annotation');
    let fallback = '';
    for (const annotation of annotations) {
        for (const docNode of findChildren(annotation, 'documentation')) {
            const text = truncateText(normalizeWhitespace(docNode.text), MAX_XSD_DESCRIPTION_CHARS);
            if (!text) continue;
            const lang = (docNode.attributes['xml:lang'] ?? docNode.attributes.lang ?? '').trim().toLowerCase();
            if (lang === 'de' || lang.startsWith('de-')) {
                return text;
            }
            if (!fallback) {
                fallback = text;
            }
        }
    }
    return fallback;
}

function parseNonNegativeInt(value: string | undefined): number | undefined {
    if (!value) return undefined;
    const trimmed = value.trim();
    if (!/^\d+$/u.test(trimmed)) return undefined;
    const parsed = Number.parseInt(trimmed, 10);
    return Number.isSafeInteger(parsed) ? parsed : undefined;
}

function parseFiniteNumber(value: string | undefined): number | undefined {
    if (!value) return undefined;
    const parsed = Number(value.trim());
    return Number.isFinite(parsed) ? parsed : undefined;
}

function parseRepeatable(node: XmlNode): { repeatable: boolean, maxInstances?: number } {
    const raw = (node.attributes.maxOccurs ?? '').trim().toLowerCase();
    if (!raw || raw === '0' || raw === '1') {
        return { repeatable: false };
    }
    if (raw === 'unbounded') {
        return { repeatable: true };
    }
    const count = parseNonNegativeInt(raw);
    if (count !== undefined && count > 1) {
        return { repeatable: true, maxInstances: Math.min(count, 1000) };
    }
    return { repeatable: false };
}

function recordUnsupported(state: XsdConvertState, construct: string): void {
    state.unsupportedCount++;
    const ref = sanitizeFieldRef(construct);
    if (ref && !state.unsupportedRefs.includes(ref)) {
        state.unsupportedRefs.push(ref);
    }
}

function recordRecursion(state: XsdConvertState, pathRef: string): void {
    state.recursionCount++;
    const ref = sanitizeFieldRef(pathRef);
    if (ref && !state.recursionRefs.includes(ref)) {
        state.recursionRefs.push(ref);
    }
}

function consumeExpansionStep(state: XsdConvertState, pathRef: string): boolean {
    if (state.budgetExhausted) return false;
    state.expansionSteps++;
    if (state.expansionSteps > MAX_XSD_EXPANSION_STEPS) {
        state.budgetExhausted = true;
        recordRecursion(state, pathRef || 'schema');
        return false;
    }
    return true;
}

function joinSourcePath(prefix: string, segment: string): string {
    const joined = prefix ? `${prefix}.${segment}` : segment;
    return truncateText(joined, MAX_XSD_SOURCE_PATH_CHARS);
}

function collectReferencedElementNames(node: XmlNode, refs: Set<string>): void {
    if (node.localName === 'element' && node.attributes.ref) {
        const refName = stripQNamePrefix(node.attributes.ref);
        if (refName) refs.add(refName);
    }
    for (const child of node.children) {
        collectReferencedElementNames(child, refs);
    }
}

function buildXsdIndex(root: XmlNode, state: XsdConvertState): XsdIndex {
    const complexTypes = new Map<string, XmlNode>();
    const simpleTypes = new Map<string, XmlNode>();
    const topElements = new Map<string, XmlNode>();
    const topElementOrder: XmlNode[] = [];
    const groups = new Map<string, XmlNode>();

    for (const child of root.children) {
        const name = stripQNamePrefix(child.attributes.name);
        if (child.localName === 'complextype' && name) {
            complexTypes.set(name, child);
        } else if (child.localName === 'simpletype' && name) {
            simpleTypes.set(name, child);
        } else if (child.localName === 'element' && name) {
            topElements.set(name, child);
            topElementOrder.push(child);
        } else if (child.localName === 'group' && name) {
            groups.set(name, child);
        } else if (UNSUPPORTED_TOP_LEVEL_CONSTRUCTS.has(child.localName)) {
            recordUnsupported(state, child.localName);
        }
    }

    return { complexTypes, simpleTypes, topElements, topElementOrder, groups };
}

function resolveSimpleTypeNode(
    node: XmlNode,
    state: XsdConvertState,
    activeSimpleTypes: Set<string>,
    depth = 0
): SimpleTypeSpec {
    if (!consumeExpansionStep(state, stripQNamePrefix(node.attributes.name) || 'simpleType')) {
        return { baseType: 'string', enumerations: [] };
    }
    if (depth >= MAX_XSD_TYPE_DEPTH) {
        recordRecursion(state, stripQNamePrefix(node.attributes.name) || 'simpleType');
        return { baseType: 'string', enumerations: [] };
    }

    const restriction = node.children.find(child => child.localName === 'restriction');
    if (!restriction) {
        const listNode = node.children.find(child => child.localName === 'list');
        const unionNode = node.children.find(child => child.localName === 'union');
        if (listNode || unionNode) {
            recordUnsupported(state, listNode ? 'list' : 'union');
        }
        return { baseType: 'string', enumerations: [] };
    }

    const baseLocal = stripQNamePrefix(restriction.attributes.base) || 'string';
    let spec: SimpleTypeSpec = { baseType: baseLocal, enumerations: [] };

    const referencedSimple = state.index.simpleTypes.get(baseLocal);
    if (referencedSimple) {
        if (activeSimpleTypes.has(baseLocal) || depth + 1 >= MAX_XSD_TYPE_DEPTH) {
            recordRecursion(state, baseLocal);
        } else {
            activeSimpleTypes.add(baseLocal);
            spec = resolveSimpleTypeNode(referencedSimple, state, activeSimpleTypes, depth + 1);
            activeSimpleTypes.delete(baseLocal);
        }
    }

    const enumerations: string[] = [];
    const baseLower = spec.baseType.toLowerCase();
    const isIntegerBase = XSD_INTEGER_TYPES.has(baseLower);

    for (const facet of restriction.children) {
        const val = facet.attributes.value;
        switch (facet.localName) {
            case 'enumeration': {
                if (enumerations.length >= MAX_XSD_OPTIONS) break;
                const option = truncateText(normalizeWhitespace(val), MAX_XSD_LABEL_CHARS);
                if (option && !enumerations.includes(option)) {
                    enumerations.push(option);
                }
                break;
            }
            case 'minlength': {
                const parsed = parseNonNegativeInt(val);
                if (parsed !== undefined) spec.minLength = parsed;
                break;
            }
            case 'maxlength': {
                const parsed = parseNonNegativeInt(val);
                if (parsed !== undefined) spec.maxLength = parsed;
                break;
            }
            case 'length': {
                const parsed = parseNonNegativeInt(val);
                if (parsed !== undefined) {
                    spec.minLength = parsed;
                    spec.maxLength = parsed;
                }
                break;
            }
            case 'mininclusive': {
                const parsed = parseFiniteNumber(val);
                if (parsed !== undefined) spec.min = parsed;
                break;
            }
            case 'maxinclusive': {
                const parsed = parseFiniteNumber(val);
                if (parsed !== undefined) spec.max = parsed;
                break;
            }
            case 'minexclusive': {
                const parsed = parseFiniteNumber(val);
                if (parsed !== undefined) spec.min = isIntegerBase ? parsed + 1 : parsed;
                break;
            }
            case 'maxexclusive': {
                const parsed = parseFiniteNumber(val);
                if (parsed !== undefined) spec.max = isIntegerBase ? parsed - 1 : parsed;
                break;
            }
            case 'fractiondigits': {
                const digits = parseNonNegativeInt(val);
                if (digits !== undefined && digits <= 6) {
                    spec.step = digits === 0 ? 1 : Number((10 ** -digits).toFixed(digits));
                }
                break;
            }
            case 'pattern': {
                const trimmed = (val ?? '').trim();
                if (trimmed) {
                    spec.pattern = trimmed;
                }
                break;
            }
        }
    }

    if (enumerations.length > 0) {
        spec.enumerations = enumerations;
    }

    return spec;
}

function resolveSimpleTypeByName(typeName: string, state: XsdConvertState): SimpleTypeSpec {
    const local = stripQNamePrefix(typeName);
    const named = state.index.simpleTypes.get(local);
    if (named) {
        const active = new Set<string>([local]);
        return resolveSimpleTypeNode(named, state, active, 0);
    }
    return { baseType: local || 'string', enumerations: [] };
}

function findComplexTypeSimpleBase(complexNode: XmlNode, state: XsdConvertState): SimpleTypeSpec | undefined {
    const simpleContent = complexNode.children.find(child => child.localName === 'simplecontent');
    if (!simpleContent) return undefined;
    const derivation = simpleContent.children.find(child => child.localName === 'extension' || child.localName === 'restriction');
    if (!derivation) return undefined;
    const baseName = stripQNamePrefix(derivation.attributes.base);
    if (derivation.localName === 'restriction') {
        return resolveSimpleTypeNode(simpleContent, state, new Set(), 0);
    }
    return resolveSimpleTypeByName(baseName || 'string', state);
}

function collectComplexChildElements(
    complexNode: XmlNode,
    state: XsdConvertState,
    activeTypes: Set<string>,
    depth: number,
    path: string
): ChildElementEntry[] {
    const entries: ChildElementEntry[] = [];
    if (!consumeExpansionStep(state, path)) return entries;

    const walkContainer = (container: XmlNode, inheritedOptional: boolean, containerDepth: number) => {
        if (!consumeExpansionStep(state, path)) return;
        const containerOptional = inheritedOptional
          || container.localName === 'choice'
          || (container.attributes.minOccurs ?? '').trim() === '0';

        for (const child of container.children) {
            if (state.budgetExhausted) return;
            if (child.localName === 'element') {
                if (!consumeExpansionStep(state, path)) return;
                entries.push({ node: child, optional: containerOptional });
            } else if (child.localName === 'sequence' || child.localName === 'all' || child.localName === 'choice') {
                walkContainer(child, containerOptional, containerDepth);
            } else if (child.localName === 'group') {
                const groupRef = stripQNamePrefix(child.attributes.ref);
                if (!groupRef) continue;
                const targetGroup = state.index.groups.get(groupRef);
                if (!targetGroup) {
                    recordUnsupported(state, `group:${groupRef}`);
                    continue;
                }
                const key = `group:${groupRef}`;
                if (activeTypes.has(key) || containerDepth >= MAX_XSD_TYPE_DEPTH) {
                    recordRecursion(state, path || groupRef);
                    continue;
                }
                activeTypes.add(key);
                walkContainer(
                    targetGroup,
                    containerOptional || (child.attributes.minOccurs ?? '').trim() === '0',
                    containerDepth + 1
                );
                activeTypes.delete(key);
            } else if (UNSUPPORTED_INNER_CONSTRUCTS.has(child.localName)) {
                recordUnsupported(state, child.localName);
            }
        }
    };

    for (const child of complexNode.children) {
        if (state.budgetExhausted) break;
        if (child.localName === 'sequence' || child.localName === 'all' || child.localName === 'choice') {
            walkContainer(child, false, depth);
        } else if (child.localName === 'complexcontent') {
            const derivation = child.children.find(node => node.localName === 'extension' || node.localName === 'restriction');
            if (!derivation) continue;
            const baseName = stripQNamePrefix(derivation.attributes.base);
            if (baseName && derivation.localName === 'extension') {
                const baseType = state.index.complexTypes.get(baseName);
                if (baseType) {
                    const key = `type:${baseName}`;
                    if (activeTypes.has(key) || depth >= MAX_XSD_TYPE_DEPTH) {
                        recordRecursion(state, path || baseName);
                    } else {
                        activeTypes.add(key);
                        entries.push(...collectComplexChildElements(baseType, state, activeTypes, depth + 1, path));
                        activeTypes.delete(key);
                    }
                }
            }
            walkContainer(derivation, false, depth);
        } else if (child.localName === 'group') {
            const groupRef = stripQNamePrefix(child.attributes.ref);
            const targetGroup = groupRef ? state.index.groups.get(groupRef) : undefined;
            if (targetGroup) {
                const key = `group:${groupRef}`;
                if (activeTypes.has(key) || depth >= MAX_XSD_TYPE_DEPTH) {
                    recordRecursion(state, path || groupRef);
                } else {
                    activeTypes.add(key);
                    walkContainer(targetGroup, (child.attributes.minOccurs ?? '').trim() === '0', depth + 1);
                    activeTypes.delete(key);
                }
            } else if (groupRef) {
                recordUnsupported(state, `group:${groupRef}`);
            }
        } else if (UNSUPPORTED_INNER_CONSTRUCTS.has(child.localName)) {
            recordUnsupported(state, child.localName);
        }
    }

    return entries;
}

function resolveElementComplexTarget(
    elemNode: XmlNode,
    state: XsdConvertState
): { complexNode?: XmlNode, typeKey?: string, simpleSpec?: SimpleTypeSpec } {
    const inlineComplex = elemNode.children.find(child => child.localName === 'complextype');
    if (inlineComplex) {
        const simpleFromComplex = findComplexTypeSimpleBase(inlineComplex, state);
        if (simpleFromComplex) {
            return { simpleSpec: simpleFromComplex };
        }
        return { complexNode: inlineComplex };
    }

    const inlineSimple = elemNode.children.find(child => child.localName === 'simpletype');
    if (inlineSimple) {
        return { simpleSpec: resolveSimpleTypeNode(inlineSimple, state, new Set(), 0) };
    }

    const rawType = elemNode.attributes.type;
    if (rawType) {
        const typeLocal = stripQNamePrefix(rawType);
        const namedComplex = state.index.complexTypes.get(typeLocal);
        if (namedComplex) {
            const simpleFromComplex = findComplexTypeSimpleBase(namedComplex, state);
            if (simpleFromComplex) {
                return { simpleSpec: simpleFromComplex };
            }
            return { complexNode: namedComplex, typeKey: `type:${typeLocal}` };
        }
        return { simpleSpec: resolveSimpleTypeByName(typeLocal, state) };
    }

    return { simpleSpec: { baseType: 'string', enumerations: [] } };
}

function buildFieldFromSimpleSpec(
    elementName: string,
    sourcePath: string,
    docText: string,
    required: boolean,
    spec: SimpleTypeSpec,
    sectionTitle: string,
    state: XsdConvertState
): FormField {
    const baseLower = spec.baseType.toLowerCase();
    const boundedSourcePath = truncateText(sourcePath || elementName, MAX_XSD_SOURCE_PATH_CHARS) || 'feld';
    const label = truncateText(
        docText && docText.length <= 160 ? docText : humanizeIdentifier(elementName),
        MAX_XSD_LABEL_CHARS
    ) || 'Feld';
    const lowName = elementName.toLowerCase();
    const lowLabel = label.toLowerCase();

    let fieldType: FormFieldType = 'text';
    let format: FormFieldFormat | undefined;
    let placeholder: string | undefined;
    let options: string[] | undefined;
    const validation: FormFieldValidation = {};

    if (spec.enumerations.length > 0) {
        fieldType = 'select';
        options = spec.enumerations.slice(0, MAX_XSD_OPTIONS);
    } else if (baseLower === 'date' || baseLower === 'datetime') {
        fieldType = 'date';
    } else if (baseLower === 'time') {
        fieldType = 'text';
        placeholder = 'HH:MM';
        validation.pattern = TIME_PATTERN;
        const ref = sanitizeFieldRef(boundedSourcePath);
        if (ref) state.timeFieldRefs.push(ref);
    } else if (baseLower === 'boolean') {
        fieldType = 'checkbox';
    } else if (XSD_INTEGER_TYPES.has(baseLower)) {
        fieldType = 'number';
        validation.step = 1;
        if (baseLower === 'positiveinteger') validation.min = 1;
        else if (baseLower === 'nonnegativeinteger' || baseLower.startsWith('unsigned')) validation.min = 0;
        else if (baseLower === 'nonpositiveinteger') validation.max = 0;
        else if (baseLower === 'negativeinteger') validation.max = -1;
    } else if (XSD_DECIMAL_TYPES.has(baseLower)) {
        fieldType = 'number';
        if (spec.step !== undefined) validation.step = spec.step;
    } else if (baseLower === 'anyuri') {
        fieldType = 'text';
        format = 'url';
    } else if (baseLower === 'base64binary' || baseLower === 'hexbinary') {
        fieldType = 'file';
    } else if (spec.maxLength !== undefined && spec.maxLength >= 500) {
        fieldType = 'textarea';
    } else if (/(?:e[-_]?mail)/iu.test(lowName) || /\be-?mail\b/iu.test(lowLabel)) {
        fieldType = 'email';
    } else if (/(?:telefon|phone|mobilnummer|handy)/iu.test(lowName) || /\b(?:telefon|phone|handy|mobil)\b/iu.test(lowLabel)) {
        fieldType = 'tel';
    } else {
        fieldType = 'text';
    }

    if (fieldType === 'text' && !format && (/(?:postleitzahl|(?:^|[._-])plz$)/iu.test(lowName) || /\b(?:plz|postleitzahl)\b/iu.test(lowLabel))) {
        format = 'postal_code';
    }

    if (fieldType === 'text' || fieldType === 'textarea' || fieldType === 'email' || fieldType === 'tel' || fieldType === 'date') {
        if (spec.minLength !== undefined) validation.minLength = spec.minLength;
        if (spec.maxLength !== undefined) validation.maxLength = spec.maxLength;
        if (validation.minLength !== undefined && validation.maxLength !== undefined && validation.minLength > validation.maxLength) {
            delete validation.minLength;
        }
        if (spec.pattern && !validation.pattern) {
            const safePattern = sanitizeImportedValidationPattern(spec.pattern, fieldType);
            if (safePattern) {
                validation.pattern = safePattern;
            }
        }
    }

    if (fieldType === 'number') {
        if (spec.min !== undefined) validation.min = spec.min;
        if (spec.max !== undefined) validation.max = spec.max;
        if (spec.step !== undefined) validation.step = spec.step;
        if (validation.min !== undefined && validation.max !== undefined && validation.min > validation.max) {
            delete validation.max;
        }
    }

    const fieldId = toMachineId(elementName, 'feld', state.usedFieldIds);
    const crmKey = inferCrmKey(boundedSourcePath, label, sectionTitle);
    const privacySuggestion = inferPrivacySuggestion(boundedSourcePath, label, fieldType, options);

    const field: FormField = {
        id: fieldId,
        type: fieldType,
        label,
        required,
        semantics: { sourcePath: boundedSourcePath }
    };

    if (placeholder) field.placeholder = placeholder;
    if (options) field.options = options;
    if (format) field.format = format;
    if (Object.keys(validation).length > 0) field.validation = validation;
    if (crmKey) field.crm_key = crmKey;
    if (privacySuggestion.privacy) field.privacy = privacySuggestion.privacy;
    if (privacySuggestion.sensitive) field.sensitive = true;

    return field;
}

function expandComplexIntoSections(
    complexNode: XmlNode,
    sectionTitle: string,
    sectionSeed: string,
    sectionDescription: string,
    repeatableInfo: { repeatable: boolean, maxInstances?: number },
    pathPrefix: string,
    state: XsdConvertState,
    activeTypes: Set<string>,
    depth: number
): void {
    if (state.totalFields >= MAX_IMPORT_TOTAL_FIELDS || state.budgetExhausted) return;
    if (!consumeExpansionStep(state, pathPrefix || sectionSeed)) return;

    const childEntries = collectComplexChildElements(complexNode, state, activeTypes, depth, pathPrefix);
    const ownFields: FormField[] = [];
    const deferredComplex: Array<{
        complexNode: XmlNode
        typeKey?: string
        elemRefKey?: string
        title: string
        seed: string
        description: string
        repeatableInfo: { repeatable: boolean, maxInstances?: number }
        path: string
    }> = [];

    for (const entry of childEntries) {
        if (state.totalFields >= MAX_IMPORT_TOTAL_FIELDS || state.budgetExhausted) break;
        if (!consumeExpansionStep(state, pathPrefix || sectionSeed)) break;

        let effectiveNode = entry.node;
        let elemRefKey: string | undefined;
        let elemName = stripQNamePrefix(entry.node.attributes.name);
        const refAttr = entry.node.attributes.ref;
        const entryRepeatable = parseRepeatable(entry.node);
        const minOccurs = entry.node.attributes.minOccurs;
        const required = !entry.optional && (minOccurs === undefined || minOccurs.trim() !== '0');

        if (!elemName && refAttr) {
            const refLocal = stripQNamePrefix(refAttr);
            const targetElement = state.index.topElements.get(refLocal);
            if (!targetElement) {
                recordUnsupported(state, `ref:${refLocal}`);
                continue;
            }
            elemRefKey = `elem:${refLocal}`;
            if (activeTypes.has(elemRefKey) || depth >= MAX_XSD_TYPE_DEPTH) {
                recordRecursion(state, joinSourcePath(pathPrefix, refLocal));
                continue;
            }
            effectiveNode = targetElement;
            elemName = refLocal;
        }

        if (!elemName) continue;

        const fieldPath = joinSourcePath(pathPrefix, elemName);
        const elemDoc = readDocumentation(entry.node) || readDocumentation(effectiveNode);
        const resolved = resolveElementComplexTarget(effectiveNode, state);

        if (resolved.complexNode) {
            const cycleKey = resolved.typeKey ?? elemRefKey;
            if ((cycleKey && activeTypes.has(cycleKey)) || depth >= MAX_XSD_TYPE_DEPTH) {
                recordRecursion(state, fieldPath);
                continue;
            }
            const typeDoc = readDocumentation(resolved.complexNode);
            const combinedDesc = truncateText(
                [elemDoc, typeDoc]
                    .filter((text, idx, arr) => Boolean(text) && arr.indexOf(text) === idx)
                    .join(' '),
                MAX_XSD_DESCRIPTION_CHARS
            );
            deferredComplex.push({
                complexNode: resolved.complexNode,
                typeKey: resolved.typeKey,
                elemRefKey,
                title: humanizeIdentifier(elemName),
                seed: elemName,
                description: combinedDesc,
                repeatableInfo: entryRepeatable,
                path: fieldPath
            });
            continue;
        }

        if (ownFields.length >= MAX_IMPORT_FIELDS_PER_SECTION) continue;
        const simpleSpec = resolved.simpleSpec ?? { baseType: 'string', enumerations: [] };
        ownFields.push(buildFieldFromSimpleSpec(elemName, fieldPath, elemDoc, required, simpleSpec, sectionTitle, state));
        state.totalFields++;
    }

    if (ownFields.length > 0 && state.sections.length < MAX_IMPORT_SECTIONS) {
        const boundedTitle = truncateText(sectionTitle, MAX_XSD_LABEL_CHARS) || 'Abschnitt';
        const boundedDesc = truncateText(sectionDescription, MAX_XSD_DESCRIPTION_CHARS);
        const section: FormSection = {
            id: toMachineId(sectionSeed, `abschnitt_${state.sections.length + 1}`, state.usedSectionIds),
            title: boundedTitle,
            fields: ownFields
        };
        if (boundedDesc) {
            section.description = boundedDesc;
        }
        if (repeatableInfo.repeatable) {
            section.repeatable = true;
            if (repeatableInfo.maxInstances !== undefined) {
                section.maxInstances = repeatableInfo.maxInstances;
            }
        }
        state.sections.push(section);
    }

    if (ownFields.length === 0 && deferredComplex.length === 1 && repeatableInfo.repeatable) {
        const onlyChild = deferredComplex[0]!;
        if (!onlyChild.repeatableInfo.repeatable) {
            onlyChild.repeatableInfo = repeatableInfo;
        }
    }

    for (const sub of deferredComplex) {
        if (state.totalFields >= MAX_IMPORT_TOTAL_FIELDS || state.sections.length >= MAX_IMPORT_SECTIONS || state.budgetExhausted) break;
        const addedKeys: string[] = [];
        if (sub.typeKey) {
            if (activeTypes.has(sub.typeKey)) {
                recordRecursion(state, sub.path);
                continue;
            }
            activeTypes.add(sub.typeKey);
            addedKeys.push(sub.typeKey);
        }
        if (sub.elemRefKey) {
            if (activeTypes.has(sub.elemRefKey)) {
                recordRecursion(state, sub.path);
                for (const key of addedKeys) activeTypes.delete(key);
                continue;
            }
            activeTypes.add(sub.elemRefKey);
            addedKeys.push(sub.elemRefKey);
        }

        expandComplexIntoSections(
            sub.complexNode,
            sub.title,
            sub.seed,
            sub.description,
            sub.repeatableInfo,
            sub.path,
            state,
            activeTypes,
            depth + 1
        );

        for (const key of addedKeys) {
            activeTypes.delete(key);
        }
    }
}

export const xsdSchemaImportAdapter: SchemaImportAdapter = {
    format: 'xsd',

    matches(doc: ParsedXmlDocument): boolean {
        return doc.root.localName === 'schema'
          && (XSD_ROOT_TAG_PATTERN.test(doc.root.tag) || hasXsdNamespace(doc.root));
    },

    convert(doc: ParsedXmlDocument, options: { fileName?: string }): SchemaImportAdapterResult {
        const state: XsdConvertState = {
            index: {
                complexTypes: new Map(),
                simpleTypes: new Map(),
                topElements: new Map(),
                topElementOrder: [],
                groups: new Map()
            },
            sections: [],
            usedSectionIds: new Set(),
            usedFieldIds: new Set(),
            totalFields: 0,
            expansionSteps: 0,
            budgetExhausted: false,
            unsupportedCount: 0,
            unsupportedRefs: [],
            recursionCount: 0,
            recursionRefs: [],
            timeFieldRefs: []
        };

        state.index = buildXsdIndex(doc.root, state);

        const referencedElements = new Set<string>();
        collectReferencedElementNames(doc.root, referencedElements);

        const rootElements = state.index.topElementOrder.filter((el) => {
            const name = stripQNamePrefix(el.attributes.name);
            return Boolean(name) && !referencedElements.has(name);
        });
        const entryElements = rootElements.length > 0
            ? rootElements
            : state.index.topElementOrder.slice(0, 1);

        const schemaDoc = readDocumentation(doc.root);
        const primaryElem = entryElements.length === 1 ? entryElements[0] : undefined;
        const primaryElemName = primaryElem ? stripQNamePrefix(primaryElem.attributes.name) : '';
        const primaryElemDoc = readDocumentation(primaryElem);

        let title = '';
        let description = '';
        if (schemaDoc && schemaDoc.length <= 120) {
            title = schemaDoc;
        } else if (schemaDoc) {
            description = schemaDoc;
        }
        if (!title && primaryElemDoc && primaryElemDoc.length <= 120) {
            title = primaryElemDoc;
        } else if (!description && primaryElemDoc) {
            description = primaryElemDoc;
        }
        if (!title) {
            title = options.fileName
                ? deriveFallbackTitle(options.fileName, 'Importiertes XML-Schema')
                : (primaryElemName ? humanizeIdentifier(primaryElemName) : 'Importiertes XML-Schema');
        }
        description = truncateText(description, MAX_XSD_DESCRIPTION_CHARS);

        if (entryElements.length > 0) {
            const topScalars: FormField[] = [];
            for (const elem of entryElements) {
                if (state.totalFields >= MAX_IMPORT_TOTAL_FIELDS || state.budgetExhausted) break;
                const elemName = stripQNamePrefix(elem.attributes.name);
                if (!elemName) continue;
                const resolved = resolveElementComplexTarget(elem, state);
                const elemDoc = readDocumentation(elem);

                if (resolved.complexNode) {
                    const active = new Set<string>([`elem:${elemName}`]);
                    if (resolved.typeKey) active.add(resolved.typeKey);
                    const sectionTitle = entryElements.length === 1 ? 'Allgemeine Angaben' : humanizeIdentifier(elemName);
                    const sectionDesc = entryElements.length === 1 ? '' : elemDoc;
                    expandComplexIntoSections(
                        resolved.complexNode,
                        sectionTitle,
                        elemName,
                        sectionDesc,
                        parseRepeatable(elem),
                        truncateText(elemName, MAX_XSD_SOURCE_PATH_CHARS),
                        state,
                        active,
                        0
                    );
                } else if (topScalars.length < MAX_IMPORT_FIELDS_PER_SECTION) {
                    const minOccurs = elem.attributes.minOccurs;
                    const required = minOccurs === undefined || minOccurs.trim() !== '0';
                    const simpleSpec = resolved.simpleSpec ?? { baseType: 'string', enumerations: [] };
                    topScalars.push(buildFieldFromSimpleSpec(elemName, elemName, elemDoc, required, simpleSpec, 'Allgemeine Angaben', state));
                    state.totalFields++;
                }
            }

            if (topScalars.length > 0 && state.sections.length < MAX_IMPORT_SECTIONS) {
                state.sections.unshift({
                    id: toMachineId('allgemeine_angaben', 'abschnitt_1', state.usedSectionIds),
                    title: 'Allgemeine Angaben',
                    fields: topScalars
                });
            }
        } else {
            for (const [typeName, complexNode] of state.index.complexTypes) {
                if (state.totalFields >= MAX_IMPORT_TOTAL_FIELDS || state.sections.length >= MAX_IMPORT_SECTIONS || state.budgetExhausted) break;
                const active = new Set<string>([`type:${typeName}`]);
                expandComplexIntoSections(
                    complexNode,
                    humanizeIdentifier(typeName),
                    typeName,
                    readDocumentation(complexNode),
                    { repeatable: false },
                    truncateText(typeName, MAX_XSD_SOURCE_PATH_CHARS),
                    state,
                    active,
                    0
                );
            }
        }

        const notices: SchemaImportNotice[] = [];
        if (state.timeFieldRefs.length > 0) {
            notices.push({
                code: 'time_mapped_to_text',
                count: state.timeFieldRefs.length,
                fields: state.timeFieldRefs
            });
        }
        if (state.unsupportedCount > 0) {
            notices.push({
                code: 'xsd_unsupported_construct_skipped',
                count: state.unsupportedCount,
                fields: state.unsupportedRefs
            });
        }
        if (state.recursionCount > 0) {
            notices.push({
                code: 'xsd_recursion_truncated',
                count: state.recursionCount,
                fields: state.recursionRefs
            });
        }

        const schema: FormSchema = {
            title: truncateText(title, MAX_XSD_LABEL_CHARS) || 'Importiertes XML-Schema',
            ...(description ? { description } : {}),
            version: 1,
            sections: state.sections
        };

        return {
            schema,
            conditionalFields: 0,
            notices
        };
    }
};
