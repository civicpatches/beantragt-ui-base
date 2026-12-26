import type { FormField, FormFieldFormat, FormFieldType, FormFieldValidation, FormSchema, FormSection } from '~~/app/types/form';
import type { SchemaImportNotice } from '#shared/schema-file-import';
import {
    deriveFallbackTitle,
    inferCrmKey,
    inferPrivacySuggestion,
    MAX_IMPORT_FIELDS_PER_SECTION,
    MAX_IMPORT_SECTIONS,
    MAX_IMPORT_TOTAL_FIELDS,
    normalizeImportNotices,
    normalizeWhitespace,
    sanitizeFieldRef,
    sanitizeImportedValidationPattern,
    sanitizeImportFileName,
    toMachineId,
    truncateText
} from '../builder';
import { SchemaImportError, type ParsedXmlDocument, type SchemaImportAdapter, type SchemaImportAdapterResult, type XmlNode } from '../types';
import { childText, findChild, findChildren } from '../xml-admission';

// Waimea State bitflags (>32-bit values require BigInt in JS to avoid 32-bit bitwise truncation).
// Use BigInt(...) instead of ES2020 literal syntax (0n / 0x...n) for es2019 build compatibility.
const ZERO_FLAG = BigInt(0);
const STATE_VISIBLE_MASK = BigInt('0x3');
const STATE_MULTILINE = BigInt('0x10000');
const STATE_READONLY_CALC = BigInt('0x400000');
const STATE_REQUIRED = BigInt('0x4000000');
const STATE_HIDDEN_HIGH = BigInt('0x100000000');

const CHECKBOX_FLAG_RADIO = BigInt('0x1');

const MAX_FLAG_STRING_CHARS = 32;
const MAX_JS_BLOCK_CHARS = 64 * 1024;
const MAX_JS_TOTAL_CHARS = 256 * 1024;
const MAX_LABEL_CHARS = 240;
const MAX_OPTION_CHARS = 240;
const MAX_OPTIONS_PER_FIELD = 100;
const MAX_DESCRIPTION_CHARS = 2000;
const MAX_SOURCE_PATH_CHARS = 1000;
const MAX_GROUPS_PER_PAGE = MAX_IMPORT_SECTIONS * 4;
const MAX_SPATIAL_TEXTS_PER_PAGE = 2000;
const MAX_INFO_BUTTONS_PER_PAGE = 200;
const MAX_CONTROLS_PER_PAGE = MAX_IMPORT_TOTAL_FIELDS * 4;
const MAX_PEER_BOXES_FOR_TABLE_CHECK = MAX_IMPORT_FIELDS_PER_SECTION * 2;

const TECH_NAME_PREFIXES = ['form.', 'fvl-', 'abdiepost', 'no_js_error'] as const;
const IGNORE_TEXT_PATTERN = /^(?:Seite\s+\d+\s+von\s+\d+|Unterschrift\b|Buchungsvermerk\b|Kenntnisnahme\b|=$|Uhr$)/iu;
const TIME_PATTERN = '^([01]\\d|2[0-3]):[0-5]\\d$';
const DAY_COUNTER_NAME_PATTERN = /(?:gesamttage|freietage\.gesamt|(?:^|[._-])gesamt(?:_?tage)?$)/iu;
const EMAIL_JS_SIGNAL_PATTERN = /(?:indexOf\(\s{0,8}['"]@['"]\s{0,8}\)|\/[^/\n\r@]{0,200}@[^/\n\r@]{0,200}\/)/u;

// Bounded, linear-time static JS inspection regexes (never execute embedded JS).
const JS_CHECKBOX_IF_PATTERN = /(?<![!\w])if\s{0,16}\(\s{0,16}document\.getElementById\(\s{0,16}(['"])([^'"\n\r]{1,120})\1\s{0,16}\)\.checked\s{0,16}===?\s{0,16}true\s{0,16}\)\s{0,16}\{([^{}]{0,4096})\}/gu;
const JS_ACTIVATE_FIELD_PATTERN = /\bactivateField\(\s{0,16}(?:(?:getField|document\.getElementById)\(\s{0,16}(['"])([^'"\n\r]{1,120})\1\s{0,16}\)|(['"])([^'"\n\r]{1,120})\3)\s{0,16}\)/gu;
const JS_CALC_PATTERN = /\bcalc(?:Euro)?\(\s{0,16}(['"])([^'"\n\r]{1,120})\1\s{0,16},\s{0,16}(['"])([+\-*/])\3\s{0,16},([^()]{1,500})\)/gu;
const JS_QUOTED_ARG_PATTERN = /(['"])([^'"\n\r]{1,120})\1/gu;
const JS_MAX_LETTERS_PATTERN = /\bmaxLetters\s{0,16}=\s{0,16}(\d{1,6})\b/u;
const JS_SWITCH_CASE_PATTERN = /\bcase\s{0,16}(['"])([^'"\n\r]{1,80})\1\s{0,16}:/gu;
const JS_GLOBAL_SWITCH_SI_PATTERN = /\bswitch\s{0,16}\(\s{0,16}si\s{0,16}\)/u;
const JS_CONFIRM_CALL_PATTERN = /\bconfirm\s{0,16}\(/u;
const JS_FIELD_REF_PATTERN = /\b(?:document\.getElementById|getField|deactivateField)\(\s{0,16}(['"])([^'"\n\r]{1,120})\1\s{0,16}\)/gu;
const JS_GET_ELEMENT_BY_ID_PATTERN = /\bgetElementById\(\s{0,16}(['"])([^'"\n\r]{1,120})\1\s{0,16}\)/gu;

const lowerAttrCache = new WeakMap<XmlNode, Map<string, string>>();

interface Box {
    x1: number
    y1: number
    x2: number
    y2: number
    cx: number
    cy: number
    width: number
    height: number
    hasGeometry: boolean
}

interface SpatialText {
    index: number
    box: Box
    content: string
    labelOf: string
}

interface InputGroupBucket {
    box: Box
    title: string
    controls: XmlNode[]
    subtitleNotes: string[]
    infoNotes: string[]
}

interface ClaimedTextRecord {
    x1: number
    reusableAsColumnHeader: boolean
}

interface RadioMemberBinding {
    fieldId: string
    optionLabel: string
}

interface RadioGroupItem {
    kind: 'radio'
    rowBucket: number
    x1: number
    radioGroupName: string
    elements: XmlNode[]
}

interface ControlItem {
    kind: 'control'
    rowBucket: number
    x1: number
    element: XmlNode
}

type SectionItem = RadioGroupItem | ControlItem;

interface JsAnalysisResult {
    conditionalMap: Map<string, { fieldId: string, value: string | boolean }>
    maxLengthMap: Map<string, number>
    notices: SchemaImportNotice[]
}

function getLowerAttrMap(node: XmlNode): Map<string, string> {
    let cached = lowerAttrCache.get(node);
    if (!cached) {
        cached = new Map<string, string>();
        for (const [key, value] of Object.entries(node.attributes)) {
            const lower = key.toLowerCase();
            if (!cached.has(lower)) {
                cached.set(lower, value);
            }
        }
        lowerAttrCache.set(node, cached);
    }
    return cached;
}

function getAttr(node: XmlNode, name: string): string {
    if (Object.prototype.hasOwnProperty.call(node.attributes, name)) {
        return node.attributes[name] ?? '';
    }
    return getLowerAttrMap(node).get(name.toLowerCase()) ?? '';
}

function hasAttr(node: XmlNode, name: string): boolean {
    return getAttr(node, name).trim().length > 0;
}

function parseBigIntFlag(value: string | undefined): bigint {
    const trimmed = (value ?? '').trim();
    if (!trimmed || trimmed.length > MAX_FLAG_STRING_CHARS) return ZERO_FLAG;
    if (!/^(?:0[xX][0-9a-fA-F]+|\d+)$/u.test(trimmed)) return ZERO_FLAG;
    try {
        return BigInt(trimmed);
    } catch {
        return ZERO_FLAG;
    }
}

function parseBox(outline: string | undefined): Box {
    if (!outline) {
        return { x1: 0, y1: 0, x2: 0, y2: 0, cx: 0, cy: 0, width: 0, height: 0, hasGeometry: false };
    }
    const parts = outline.split(',').map(part => part.trim()).filter(Boolean);
    if (parts.length !== 4) {
        return { x1: 0, y1: 0, x2: 0, y2: 0, cx: 0, cy: 0, width: 0, height: 0, hasGeometry: false };
    }
    const nums = parts.map(part => Number.parseInt(part, 10));
    if (nums.some(num => !Number.isFinite(num))) {
        return { x1: 0, y1: 0, x2: 0, y2: 0, cx: 0, cy: 0, width: 0, height: 0, hasGeometry: false };
    }
    const [x1, y1, x2, y2] = nums as [number, number, number, number];
    const width = Math.max(0, x2 - x1);
    const height = Math.max(0, y2 - y1);
    return {
        x1,
        y1,
        x2,
        y2,
        cx: (x1 + x2) / 2,
        cy: (y1 + y2) / 2,
        width,
        height,
        hasGeometry: width > 0 || height > 0 || x1 !== 0 || y1 !== 0
    };
}

function boxContainsPoint(box: Box, x: number, y: number, margin = 1000): boolean {
    if (!box.hasGeometry) return false;
    return x >= box.x1 - margin && x <= box.x2 + margin && y >= box.y1 - margin && y <= box.y2 + margin;
}

function isTechnicalName(name: string): boolean {
    const lower = name.toLowerCase();
    return TECH_NAME_PREFIXES.some(prefix => lower.startsWith(prefix));
}

function parseSemanticTag(rawSemantic: string): Record<string, string> {
    if (!rawSemantic) return {};
    const result: Record<string, string> = {};
    for (const part of rawSemantic.split(/[\t\r\n]+/u)) {
        const eq = part.indexOf('=');
        if (eq <= 0) continue;
        const key = part.slice(0, eq).trim().toUpperCase();
        const value = part.slice(eq + 1).trim();
        if (key && value) {
            result[key] = value;
        }
    }
    return result;
}

function extractFieldJavaScript(elem: XmlNode, remainingBudget: number): string {
    if (remainingBudget <= 0) return '';
    // Support both v7 <HTML-JAVASCRIPTS> and v6 <JAVASCRIPT-HTML> (xml-049.pdf sec. 5.6/5.9/5.10).
    const containers = [
        ...findChildren(elem, 'html-javascripts'),
        ...findChildren(elem, 'javascript-html')
    ];
    if (containers.length === 0) return '';

    const cap = Math.min(MAX_JS_BLOCK_CHARS, remainingBudget);
    const chunks: string[] = [];
    let used = 0;

    const appendChunk = (raw: string) => {
        if (!raw) return;
        const space = cap - used;
        if (space <= 0) return;
        const slice = raw.slice(0, space);
        chunks.push(slice);
        used += slice.length;
    };

    for (const container of containers) {
        if (used >= cap) break;
        if (container.text.trim()) {
            appendChunk(container.text);
        }
        for (const child of container.children) {
            if (used >= cap) break;
            if (child.localName !== 'item' && !child.localName.startsWith('onhtml')) continue;
            appendChunk(child.text);
        }
    }
    return chunks.join('\n');
}

function createsConditionalCycle(
    conditionalMap: Map<string, { fieldId: string, value: string | boolean }>,
    targetId: string,
    triggerId: string
): boolean {
    if (targetId === triggerId) return true;
    const visited = new Set<string>([targetId]);
    let current: string | undefined = triggerId;
    while (current) {
        if (visited.has(current)) return true;
        visited.add(current);
        current = conditionalMap.get(current)?.fieldId;
    }
    return false;
}

function analyzeJavaScript(
    globalJs: string,
    fieldJsMap: Map<string, string>,
    knownNames: ReadonlySet<string>,
    nameToId: ReadonlyMap<string, string>,
    allFieldsById: ReadonlyMap<string, FormField>,
    radioMemberMap: ReadonlyMap<string, RadioMemberBinding>
): JsAnalysisResult {
    const conditionalMap = new Map<string, { fieldId: string, value: string | boolean }>();
    const maxLengthMap = new Map<string, number>();
    const notices: SchemaImportNotice[] = [];

    const mappedTargetsByTrigger = new Map<string, Set<string>>();

    const resolveTriggerCondition = (triggerName: string): { fieldId: string, value: string | boolean } | null => {
        // Individual radio <CHECKBOX Name="..."> maps to { fieldId, value: optionLabel } (never boolean true).
        const radioMember = radioMemberMap.get(triggerName);
        if (radioMember) {
            const triggerField = allFieldsById.get(radioMember.fieldId);
            if (
                triggerField?.type === 'radio'
                && radioMember.optionLabel.length > 0
                && triggerField.options?.includes(radioMember.optionLabel)
            ) {
                return { fieldId: radioMember.fieldId, value: radioMember.optionLabel };
            }
            return null;
        }

        // Boolean { fieldId, value: true } is strictly restricted to standalone checkbox triggers.
        const triggerId = nameToId.get(triggerName);
        if (!triggerId) return null;
        const triggerField = allFieldsById.get(triggerId);
        if (triggerField?.type !== 'checkbox') return null;
        return { fieldId: triggerId, value: true };
    };

    const extractCheckboxConditions = (code: string) => {
        JS_CHECKBOX_IF_PATTERN.lastIndex = 0;
        let match: RegExpExecArray | null;
        while ((match = JS_CHECKBOX_IF_PATTERN.exec(code)) !== null) {
            const triggerName = match[2] ?? '';
            const body = match[3] ?? '';
            const condition = resolveTriggerCondition(triggerName);
            if (!condition) continue;

            JS_ACTIVATE_FIELD_PATTERN.lastIndex = 0;
            let targetMatch: RegExpExecArray | null;
            while ((targetMatch = JS_ACTIVATE_FIELD_PATTERN.exec(body)) !== null) {
                const targetName = targetMatch[2] ?? targetMatch[4] ?? '';
                const targetId = nameToId.get(targetName);
                if (!targetId || !allFieldsById.has(targetId)) continue;
                if (createsConditionalCycle(conditionalMap, targetId, condition.fieldId)) continue;
                conditionalMap.set(targetId, condition);
                const targets = mappedTargetsByTrigger.get(triggerName) ?? new Set<string>();
                targets.add(targetName);
                mappedTargetsByTrigger.set(triggerName, targets);
            }
        }
    };

    // 1. Static checkbox/radio-member -> activateField conditions from GlobalJavaRoutines.
    extractCheckboxConditions(globalJs);

    // 2. Computations (calc / calcEuro) across GlobalJavaRoutines + field JS.
    const seenCalcs = new Set<string>();
    const calcFields: string[] = [];
    let calcCount = 0;
    const scanCalcs = (code: string) => {
        JS_CALC_PATTERN.lastIndex = 0;
        let match: RegExpExecArray | null;
        while ((match = JS_CALC_PATTERN.exec(code)) !== null) {
            const target = match[2] ?? '';
            const op = match[4] ?? '';
            const rawArgs = match[5] ?? '';
            if (!knownNames.has(target)) continue;

            const args: string[] = [];
            JS_QUOTED_ARG_PATTERN.lastIndex = 0;
            let argMatch: RegExpExecArray | null;
            while ((argMatch = JS_QUOTED_ARG_PATTERN.exec(rawArgs)) !== null) {
                if (argMatch[2]) args.push(argMatch[2]);
            }
            if (!args.some(arg => knownNames.has(arg))) continue;

            const sig = `${target}|${op}|${args.join(',')}`;
            if (seenCalcs.has(sig)) continue;
            seenCalcs.add(sig);
            calcCount++;
            const ref = sanitizeFieldRef(target);
            if (ref) calcFields.push(ref);
        }
    };
    scanCalcs(globalJs);

    // 3. Field-level JS inspection (maxLetters, switch, confirm, XOR deactivateField, calc).
    const switchFields: string[] = [];
    let switchCount = 0;
    const confirmFields: string[] = [];
    let confirmCount = 0;
    const xorFields: string[] = [];
    let xorCount = 0;

    for (const [sourceName, code] of fieldJsMap) {
        scanCalcs(code);

        const fieldId = nameToId.get(sourceName);
        const maxLettersMatch = JS_MAX_LETTERS_PATTERN.exec(code);
        if (maxLettersMatch?.[1] && fieldId && allFieldsById.has(fieldId)) {
            const parsedMax = Number.parseInt(maxLettersMatch[1], 10);
            if (Number.isSafeInteger(parsedMax) && parsedMax > 0) {
                maxLengthMap.set(fieldId, parsedMax);
            }
        }

        JS_SWITCH_CASE_PATTERN.lastIndex = 0;
        let caseCount = 0;
        while (JS_SWITCH_CASE_PATTERN.exec(code) !== null) {
            caseCount++;
        }

        if (caseCount >= 2) {
            switchCount++;
            const ref = sanitizeFieldRef(sourceName);
            if (ref) switchFields.push(ref);
        } else {
            // Also extract simple checkbox/radio-member -> activateField rules placed in field OnHtmlChange.
            extractCheckboxConditions(code);
        }

        if (JS_CONFIRM_CALL_PATTERN.test(code)) {
            confirmCount++;
            const ref = sanitizeFieldRef(sourceName);
            if (ref) confirmFields.push(ref);
        }

        if (caseCount === 0 && code.includes('deactivateField(')) {
            const mappedTargets = mappedTargetsByTrigger.get(sourceName);
            const referenced = new Set<string>();
            JS_FIELD_REF_PATTERN.lastIndex = 0;
            let refMatch: RegExpExecArray | null;
            while ((refMatch = JS_FIELD_REF_PATTERN.exec(code)) !== null) {
                const target = refMatch[2] ?? '';
                if (!knownNames.has(target)) continue;
                if (mappedTargets && (target === sourceName || mappedTargets.has(target))) continue;
                referenced.add(target);
            }
            if (referenced.size > 0) {
                xorCount++;
                const ref = sanitizeFieldRef(sourceName);
                if (ref) xorFields.push(ref);
            }
        }
    }

    // 4. Global switch fallback if no field-level switch was already reported.
    if (switchCount === 0) {
        let globalCaseCount = 0;
        JS_SWITCH_CASE_PATTERN.lastIndex = 0;
        while (JS_SWITCH_CASE_PATTERN.exec(globalJs) !== null) {
            globalCaseCount++;
            if (globalCaseCount >= 2) break;
        }
        if (globalCaseCount >= 2 || JS_GLOBAL_SWITCH_SI_PATTERN.test(globalJs)) {
            switchCount++;
        }
    }

    // 5. Dead template boilerplate references in GlobalJavaRoutines.
    const missingGlobalIds = new Set<string>();
    JS_GET_ELEMENT_BY_ID_PATTERN.lastIndex = 0;
    let idMatch: RegExpExecArray | null;
    while ((idMatch = JS_GET_ELEMENT_BY_ID_PATTERN.exec(globalJs)) !== null) {
        const refId = idMatch[2] ?? '';
        if (!refId || knownNames.has(refId) || refId.includes('${')) continue;
        const cleanRef = sanitizeFieldRef(refId);
        if (cleanRef) missingGlobalIds.add(cleanRef);
    }

    if (calcCount > 0) {
        notices.push({ code: 'js_computation_unmapped', count: calcCount, fields: calcFields });
    }
    if (switchCount > 0) {
        notices.push({
            code: 'js_multi_value_switch_unmapped',
            count: switchCount,
            ...(switchFields.length > 0 ? { fields: switchFields } : {})
        });
    }
    if (confirmCount > 0) {
        notices.push({ code: 'js_confirm_dialog_unmapped', count: confirmCount, fields: confirmFields });
    }
    if (xorCount > 0) {
        notices.push({ code: 'js_mutual_exclusion_unmapped', count: xorCount, fields: xorFields });
    }
    if (missingGlobalIds.size > 0) {
        notices.push({
            code: 'js_dead_boilerplate_ignored',
            count: missingGlobalIds.size,
            fields: [...missingGlobalIds].sort()
        });
    }

    return { conditionalMap, maxLengthMap, notices };
}

function buildPageGroups(page: XmlNode, pageNum: number): {
    groups: InputGroupBucket[]
    labelByTarget: Map<string, string>
    spatialTexts: SpatialText[]
    subtitleTextIndices: Set<number>
    infoButtons: Array<{ box: Box, text: string }>
} {
    const objects = findChild(page, 'objects');
    if (!objects) {
        return {
            groups: [],
            labelByTarget: new Map(),
            spatialTexts: [],
            subtitleTextIndices: new Set(),
            infoButtons: []
        };
    }

    const groups: InputGroupBucket[] = [];
    const labelByTarget = new Map<string, string>();
    const spatialTexts: SpatialText[] = [];
    const infoButtons: Array<{ box: Box, text: string }> = [];

    for (const child of objects.children) {
        if (child.localName === 'inputgroup') {
            if (groups.length >= MAX_GROUPS_PER_PAGE) continue;
            const title = truncateText(normalizeWhitespace(childText(child, 'text')), MAX_LABEL_CHARS)
              || `Abschnitt Seite ${pageNum}`;
            groups.push({
                box: parseBox(getAttr(child, 'Outline')),
                title,
                controls: [],
                subtitleNotes: [],
                infoNotes: []
            });
            continue;
        }

        if (child.localName === 'text') {
            const textName = getAttr(child, 'Name').trim();
            if (textName && isTechnicalName(textName)) continue;
            const state = parseBigIntFlag(getAttr(child, 'State'));
            if ((state & STATE_HIDDEN_HIGH) !== ZERO_FLAG) continue;

            const content = normalizeWhitespace(childText(child, 'text'));
            if (!content || IGNORE_TEXT_PATTERN.test(content)) continue;

            const labelOf = getAttr(child, 'LabelOf').trim();
            if (labelOf) {
                labelByTarget.set(labelOf, content);
            }
            if (spatialTexts.length < MAX_SPATIAL_TEXTS_PER_PAGE) {
                spatialTexts.push({
                    index: spatialTexts.length,
                    box: parseBox(getAttr(child, 'Outline')),
                    content,
                    labelOf
                });
            }
            continue;
        }

        if (child.localName === 'button') {
            // Capture Action="5" info buttons as section descriptions; ignore submit/reset buttons (Action="3", "4", etc.).
            if (infoButtons.length >= MAX_INFO_BUTTONS_PER_PAGE) continue;
            if (getAttr(child, 'Action').trim() !== '5') continue;
            const helpText = normalizeWhitespace(childText(child, 'helptext')) || normalizeWhitespace(childText(child, 'hint'));
            if (!helpText) continue;
            infoButtons.push({
                box: parseBox(getAttr(child, 'Outline')),
                text: helpText
            });
        }
    }

    groups.sort((a, b) => (a.box.y1 - b.box.y1) || (a.box.x1 - b.box.x1));

    for (const infoBtn of infoButtons) {
        let placed = false;
        for (const group of groups) {
            if (group.box.hasGeometry && infoBtn.box.hasGeometry
              && infoBtn.box.cy >= group.box.y1 - 2000 && infoBtn.box.cy <= group.box.y2 + 2000) {
                group.infoNotes.push(infoBtn.text);
                placed = true;
                break;
            }
        }
        if (!placed && groups[0]) {
            groups[0].infoNotes.push(infoBtn.text);
        }
    }

    // Track wide section-subtitle texts under INPUTGROUP top border so they become section.description and never field labels.
    const subtitleTextIndices = new Set<number>();
    for (const textItem of spatialTexts) {
        if (textItem.labelOf || !textItem.box.hasGeometry) continue;
        for (const group of groups) {
            if (!boxContainsPoint(group.box, textItem.box.cx, textItem.box.cy, 500)) continue;
            if (
                (textItem.box.y1 - group.box.y1) <= 14000
                && textItem.box.width >= 100000
                && textItem.content !== group.title
                && !/\bvorhanden\b/iu.test(textItem.content)
            ) {
                group.subtitleNotes.push(textItem.content);
                subtitleTextIndices.add(textItem.index);
            }
            break;
        }
    }

    return { groups, labelByTarget, spatialTexts, subtitleTextIndices, infoButtons };
}

function isControlHidden(elem: XmlNode): boolean {
    if (!hasAttr(elem, 'State')) return false;
    const state = parseBigIntFlag(getAttr(elem, 'State'));
    return (state & STATE_VISIBLE_MASK) === ZERO_FLAG || (state & STATE_HIDDEN_HIGH) !== ZERO_FLAG;
}

function isAlignedTableRowControl(cbox: Box, peerBoxes: readonly Box[]): boolean {
    if (!cbox.hasGeometry) return false;
    for (const other of peerBoxes) {
        if (other === cbox || !other.hasGeometry) continue;
        const verticalGap = cbox.y1 - other.y2;
        if (
            Math.abs(other.x1 - cbox.x1) <= 4000
            && Math.abs(other.width - cbox.width) <= 6000
            && cbox.y1 > other.y1
            && verticalGap >= -500
            && verticalGap <= 4000
        ) {
            return true;
        }
    }
    return false;
}

function findInlineLeftLabel(
    cbox: Box,
    name: string,
    spatialTexts: readonly SpatialText[],
    subtitleTextIndices: ReadonlySet<number>,
    claimedTexts: ReadonlyMap<number, ClaimedTextRecord>
): SpatialText | null {
    let best: { score: number, item: SpatialText } | null = null;
    for (const item of spatialTexts) {
        if (!item.box.hasGeometry) continue;
        if (item.labelOf && item.labelOf !== name) continue;
        if (subtitleTextIndices.has(item.index)) continue;
        if (claimedTexts.has(item.index)) continue;
        // Skip pure punctuation/operator symbols (e.g. "=" in multi-row calculation tables).
        if (!/[\p{L}\p{N}]/u.test(item.content)) continue;
        if (item.box.width >= 90000) continue;

        const verticalDelta = Math.abs(item.box.cy - cbox.cy);
        if (verticalDelta > 3000) continue;

        const dx = cbox.x1 - item.box.x2;
        if (dx < -1000 || dx > 12000) continue;

        const score = Math.abs(dx) + verticalDelta * 0.5;
        if (!best || score < best.score) {
            best = { score, item };
        }
    }
    return best?.item ?? null;
}

function resolveControlLabel(
    elem: XmlNode,
    name: string,
    cbox: Box,
    allowColumnHeader: boolean,
    labelByTarget: ReadonlyMap<string, string>,
    spatialTexts: readonly SpatialText[],
    subtitleTextIndices: ReadonlySet<number>,
    claimedTexts: Map<number, ClaimedTextRecord>
): string {
    // 1. Explicit <TEXT LabelOf="<Name>"> always wins (beats stale copy-paste <Hint>).
    const explicitLabel = labelByTarget.get(name);
    if (explicitLabel) {
        return truncateText(explicitLabel, MAX_LABEL_CHARS) || truncateText(name, MAX_LABEL_CHARS) || 'Feld';
    }

    // 2. Spatial matching: nearest unclaimed <TEXT> directly above, inline left-adjacent row
    // label (e.g. "Gesamt" next to a total box), or reused column header from rows above.
    if (cbox.hasGeometry) {
        const maxDy = allowColumnHeader ? 24000 : 10000;
        let bestAbove: { score: number, dy: number, alreadyClaimed: boolean, item: SpatialText } | null = null;
        for (const item of spatialTexts) {
            if (!item.box.hasGeometry) continue;
            if (item.labelOf && item.labelOf !== name) continue;
            if (subtitleTextIndices.has(item.index)) continue;

            const claimed = claimedTexts.get(item.index);
            if (claimed) {
                if (!allowColumnHeader || !claimed.reusableAsColumnHeader || Math.abs(claimed.x1 - cbox.x1) > 4000) {
                    continue;
                }
            }

            // Skip wide full-section descriptive texts when matching narrow controls.
            if (item.box.width > Math.max(cbox.width * 2.5, 90000) && cbox.width < 80000) {
                continue;
            }

            const dy = cbox.y1 - item.box.y2;
            if (dy < -2000 || dy > maxDy) continue;

            const overlap = Math.min(cbox.x2, item.box.x2) - Math.max(cbox.x1, item.box.x1);
            const minWidth = Math.min(cbox.width, item.box.width);
            if (overlap >= minWidth * 0.35 || Math.abs(item.box.x1 - cbox.x1) <= 4000) {
                const score = Math.abs(dy) + Math.abs(item.box.x1 - cbox.x1) * 0.2;
                if (!bestAbove || score < bestAbove.score) {
                    bestAbove = { score, dy, alreadyClaimed: Boolean(claimed), item };
                }
            }
        }

        // Direct unclaimed label immediately above wins; otherwise prefer an immediate inline
        // left-adjacent row label (like "Gesamt") over a distant reused column header ("Tage").
        if (bestAbove && !bestAbove.alreadyClaimed && bestAbove.dy <= 10000) {
            claimedTexts.set(bestAbove.item.index, { x1: cbox.x1, reusableAsColumnHeader: true });
            return truncateText(bestAbove.item.content, MAX_LABEL_CHARS) || truncateText(name, MAX_LABEL_CHARS) || 'Feld';
        }

        const inlineLeft = findInlineLeftLabel(cbox, name, spatialTexts, subtitleTextIndices, claimedTexts);
        if (inlineLeft) {
            claimedTexts.set(inlineLeft.index, { x1: cbox.x1, reusableAsColumnHeader: false });
            return truncateText(inlineLeft.content, MAX_LABEL_CHARS) || truncateText(name, MAX_LABEL_CHARS) || 'Feld';
        }

        if (bestAbove) {
            if (!claimedTexts.has(bestAbove.item.index)) {
                claimedTexts.set(bestAbove.item.index, { x1: cbox.x1, reusableAsColumnHeader: true });
            }
            return truncateText(bestAbove.item.content, MAX_LABEL_CHARS) || truncateText(name, MAX_LABEL_CHARS) || 'Feld';
        }
    }

    // 3. Fallback to <Hint>, then Name (NEVER <Text>!).
    const hint = normalizeWhitespace(childText(elem, 'hint'));
    if (hint) {
        return truncateText(hint, MAX_LABEL_CHARS) || truncateText(name, MAX_LABEL_CHARS) || 'Feld';
    }
    return truncateText(name, MAX_LABEL_CHARS) || 'Feld';
}

function resolveRadioQuestion(
    radioGroupName: string,
    elements: readonly XmlNode[],
    boxes: readonly Box[],
    labelByTarget: ReadonlyMap<string, string>,
    spatialTexts: readonly SpatialText[],
    subtitleTextIndices: ReadonlySet<number>,
    claimedTexts: Map<number, ClaimedTextRecord>
): string {
    const directLabel = labelByTarget.get(radioGroupName);
    if (directLabel) return truncateText(directLabel, MAX_LABEL_CHARS) || truncateText(radioGroupName, MAX_LABEL_CHARS) || 'Auswahl';

    for (const elem of elements) {
        const ename = getAttr(elem, 'Name').trim();
        const elemLabel = ename ? labelByTarget.get(ename) : undefined;
        if (elemLabel) return truncateText(elemLabel, MAX_LABEL_CHARS) || truncateText(radioGroupName, MAX_LABEL_CHARS) || 'Auswahl';
    }

    const validBoxes = boxes.filter(box => box.hasGeometry);
    if (validBoxes.length > 0) {
        const minX = Math.min(...validBoxes.map(box => box.x1));
        const minY = Math.min(...validBoxes.map(box => box.y1));
        const maxY = Math.max(...validBoxes.map(box => box.y2));
        const midY = (minY + maxY) / 2;

        let best: { score: number, item: SpatialText } | null = null;
        for (const item of spatialTexts) {
            if (!item.box.hasGeometry || item.labelOf) continue;
            if (subtitleTextIndices.has(item.index) || claimedTexts.has(item.index)) continue;

            const sameRow = Math.abs(item.box.cy - midY) <= 8000 && item.box.x2 <= minX + 4000;
            const dyAbove = minY - item.box.y2;
            const directlyAbove = dyAbove >= -1000 && dyAbove <= 10000 && Math.abs(item.box.x1 - minX) <= 12000;

            if (sameRow) {
                const score = Math.abs(item.box.cy - midY) + Math.max(0, minX - item.box.x2) * 0.1;
                if (!best || score < best.score) {
                    best = { score, item };
                }
            } else if (directlyAbove) {
                const score = 5000 + Math.abs(dyAbove) + Math.abs(item.box.x1 - minX) * 0.2;
                if (!best || score < best.score) {
                    best = { score, item };
                }
            }
        }
        if (best) {
            claimedTexts.set(best.item.index, { x1: minX, reusableAsColumnHeader: false });
            return truncateText(best.item.content, MAX_LABEL_CHARS) || truncateText(radioGroupName, MAX_LABEL_CHARS) || 'Auswahl';
        }
    }

    return truncateText(radioGroupName, MAX_LABEL_CHARS) || 'Auswahl';
}

function buildSectionDescription(subtitleNotes: readonly string[], infoNotes: readonly string[]): string | undefined {
    const combined: string[] = [];
    const seen = new Set<string>();
    for (const note of [...subtitleNotes, ...infoNotes]) {
        if (!note || seen.has(note)) continue;
        seen.add(note);
        combined.push(note);
    }
    if (combined.length === 0) return undefined;
    return truncateText(combined.join(' '), MAX_DESCRIPTION_CHARS) || undefined;
}

function assertNotEncrypted(root: XmlNode): void {
    // Fail-closed across all <PROPERTIES> and <Crypt> nodes.
    for (const properties of findChildren(root, 'properties')) {
        for (const cryptNode of findChildren(properties, 'crypt')) {
            const cryptValue = cryptNode.text.trim();
            if (cryptValue !== '' && cryptValue !== '0') {
                throw new SchemaImportError(422, 'errors.schema.importEncrypted');
            }
        }
    }
}

function convertWaimeaDocument(doc: ParsedXmlDocument, options: { fileName?: string }): SchemaImportAdapterResult {
    assertNotEncrypted(doc.root);

    const htmlExport = findChild(doc.root, 'html-export');
    const pdfExport = findChild(doc.root, 'pdf-export');
    const cleanFileName = sanitizeImportFileName(options.fileName);
    const title = normalizeWhitespace(childText(htmlExport, 'title'))
      || normalizeWhitespace(childText(pdfExport, 'title'))
      || deriveFallbackTitle(cleanFileName, 'Importiertes Formular');

    const globalJs = childText(htmlExport, 'globaljavaroutines').slice(0, MAX_JS_BLOCK_CHARS);
    let remainingFieldJsBudget = MAX_JS_TOTAL_CHARS - globalJs.length;

    const pagesNode = findChild(doc.root, 'pages');
    const pages = findChildren(pagesNode, 'page')
        .map((page, index) => {
            const parsedNumber = Number.parseInt(getAttr(page, 'Number'), 10);
            return {
                page,
                index,
                pageNum: Number.isFinite(parsedNumber) ? parsedNumber : index + 1
            };
        })
        .sort((a, b) => (a.pageNum - b.pageNum) || (a.index - b.index));

    const usedSectionIds = new Set<string>();
    const usedFieldIds = new Set<string>();
    const nameToId = new Map<string, string>();
    const radioMemberMap = new Map<string, RadioMemberBinding>();
    const knownNames = new Set<string>();
    const fieldJsMap = new Map<string, string>();
    const allFieldsById = new Map<string, FormField>();

    const discardedPrefilledTextFields: string[] = [];
    let discardedCheckboxTextCount = 0;
    const timeMappedFields: string[] = [];
    const editableComboFields: string[] = [];
    const readonlyCalcFields: string[] = [];

    const sectionsOut: FormSection[] = [];
    let totalFieldCount = 0;

    for (const { page, pageNum } of pages) {
        if (sectionsOut.length >= MAX_IMPORT_SECTIONS || totalFieldCount >= MAX_IMPORT_TOTAL_FIELDS) {
            break;
        }
        const objects = findChild(page, 'objects');
        if (!objects) continue;

        const { groups, labelByTarget, spatialTexts, subtitleTextIndices, infoButtons } = buildPageGroups(page, pageNum);
        const claimedTexts = new Map<number, ClaimedTextRecord>();
        const ungroupedControls: XmlNode[] = [];
        let pageControlCount = 0;

        for (const elem of objects.children) {
            if (elem.localName !== 'edit' && elem.localName !== 'combo' && elem.localName !== 'checkbox') {
                continue;
            }
            const name = getAttr(elem, 'Name').trim();
            if (!name || isTechnicalName(name) || isControlHidden(elem)) {
                continue;
            }
            if (pageControlCount >= MAX_CONTROLS_PER_PAGE) {
                break;
            }
            pageControlCount++;

            knownNames.add(name);
            const fieldJs = extractFieldJavaScript(elem, remainingFieldJsBudget);
            if (fieldJs) {
                remainingFieldJsBudget -= fieldJs.length;
                fieldJsMap.set(name, fieldJs);
            }

            const cbox = parseBox(getAttr(elem, 'Outline'));
            let placed = false;
            if (cbox.hasGeometry) {
                for (const group of groups) {
                    if (boxContainsPoint(group.box, cbox.cx, cbox.cy, 0)) {
                        group.controls.push(elem);
                        placed = true;
                        break;
                    }
                }
                if (!placed) {
                    for (const group of groups) {
                        if (boxContainsPoint(group.box, cbox.cx, cbox.cy, 2000)) {
                            group.controls.push(elem);
                            placed = true;
                            break;
                        }
                    }
                }
            }
            if (!placed) {
                ungroupedControls.push(elem);
            }
        }

        if (ungroupedControls.length > 0) {
            groups.push({
                box: parseBox('0,0,210000,297000'),
                title: `Weitere Angaben (Seite ${pageNum})`,
                controls: ungroupedControls,
                subtitleNotes: [],
                infoNotes: groups.length === 0 ? infoButtons.map(btn => btn.text) : []
            });
        }

        for (const group of groups) {
            if (sectionsOut.length >= MAX_IMPORT_SECTIONS || totalFieldCount >= MAX_IMPORT_TOTAL_FIELDS) {
                break;
            }
            if (group.controls.length === 0) continue;

            // Group radio checkboxes by RadioGroupName or CheckBoxFlags / CheckboxFlags bit 0x1.
            const radioBuckets = new Map<string, XmlNode[]>();
            const standaloneControls: XmlNode[] = [];

            for (const elem of group.controls) {
                if (elem.localName === 'checkbox') {
                    const cbFlags = parseBigIntFlag(getAttr(elem, 'CheckBoxFlags'));
                    const radioGroupName = normalizeWhitespace(childText(elem, 'radiogroupname'));
                    if ((cbFlags & CHECKBOX_FLAG_RADIO) !== ZERO_FLAG || radioGroupName.length > 0) {
                        const bucketKey = radioGroupName || getAttr(elem, 'Name').trim() || 'radio';
                        const bucket = radioBuckets.get(bucketKey) ?? [];
                        bucket.push(elem);
                        radioBuckets.set(bucketKey, bucket);
                        continue;
                    }
                }
                standaloneControls.push(elem);
            }

            const standaloneBoxes = new Map<XmlNode, Box>();
            const peerBoxes: Box[] = [];
            for (const elem of standaloneControls) {
                const box = parseBox(getAttr(elem, 'Outline'));
                standaloneBoxes.set(elem, box);
                if (peerBoxes.length < MAX_PEER_BOXES_FOR_TABLE_CHECK) {
                    peerBoxes.push(box);
                }
            }

            const items: SectionItem[] = [];
            for (const elem of standaloneControls) {
                const box = standaloneBoxes.get(elem)!;
                items.push({
                    kind: 'control',
                    rowBucket: Math.floor(box.y1 / 4000),
                    x1: box.x1,
                    element: elem
                });
            }

            for (const [radioGroupName, elements] of radioBuckets) {
                const sortedElements = [...elements].sort((a, b) => {
                    const ba = parseBox(getAttr(a, 'Outline'));
                    const bb = parseBox(getAttr(b, 'Outline'));
                    return (ba.y1 - bb.y1) || (ba.x1 - bb.x1);
                });
                const firstBox = parseBox(getAttr(sortedElements[0]!, 'Outline'));
                items.push({
                    kind: 'radio',
                    rowBucket: Math.floor(firstBox.y1 / 4000),
                    x1: firstBox.x1,
                    radioGroupName,
                    elements: sortedElements
                });
            }

            items.sort((a, b) => (a.rowBucket - b.rowBucket) || (a.x1 - b.x1));

            const sectionFields: FormField[] = [];
            for (const item of items) {
                if (sectionFields.length >= MAX_IMPORT_FIELDS_PER_SECTION || totalFieldCount >= MAX_IMPORT_TOTAL_FIELDS) {
                    break;
                }

                if (item.kind === 'radio') {
                    const boxes = item.elements.map(elem => parseBox(getAttr(elem, 'Outline')));
                    const question = resolveRadioQuestion(
                        item.radioGroupName,
                        item.elements,
                        boxes,
                        labelByTarget,
                        spatialTexts,
                        subtitleTextIndices,
                        claimedTexts
                    );

                    const options: string[] = [];
                    const optionByElement = new Map<XmlNode, string>();
                    let required = false;
                    for (const elem of item.elements) {
                        // CRITICAL: never use <CHECKBOX><Text>; count & discard template junk.
                        if (normalizeWhitespace(childText(elem, 'text'))) {
                            discardedCheckboxTextCount++;
                        }
                        const state = parseBigIntFlag(getAttr(elem, 'State'));
                        if ((state & STATE_REQUIRED) !== ZERO_FLAG) {
                            required = true;
                        }
                        if ((state & STATE_READONLY_CALC) !== ZERO_FLAG) {
                            const ref = sanitizeFieldRef(getAttr(elem, 'Name').trim() || item.radioGroupName);
                            if (ref) readonlyCalcFields.push(ref);
                        }
                        const rawOpt = normalizeWhitespace(childText(elem, 'checktext'))
                          || normalizeWhitespace(getAttr(elem, 'Label'))
                          || normalizeWhitespace(childText(elem, 'label'))
                          || normalizeWhitespace(childText(elem, 'hint'));
                        const opt = truncateText(rawOpt, MAX_OPTION_CHARS);
                        if (opt) {
                            if (!options.includes(opt) && options.length < MAX_OPTIONS_PER_FIELD) {
                                options.push(opt);
                            }
                            if (options.includes(opt)) {
                                optionByElement.set(elem, opt);
                            }
                        }
                    }

                    const fid = toMachineId(item.radioGroupName, 'auswahl', usedFieldIds);
                    nameToId.set(item.radioGroupName, fid);
                    const resolvedOptions = options.length > 0 ? options : ['Ja', 'Nein'];
                    for (const elem of item.elements) {
                        const ename = getAttr(elem, 'Name').trim();
                        if (!ename) continue;
                        nameToId.set(ename, fid);
                        const memberOpt = optionByElement.get(elem);
                        if (memberOpt && resolvedOptions.includes(memberOpt)) {
                            radioMemberMap.set(ename, { fieldId: fid, optionLabel: memberOpt });
                        }
                    }

                    const fieldObj: FormField = {
                        id: fid,
                        type: 'radio',
                        label: question,
                        required,
                        options: resolvedOptions,
                        semantics: { sourcePath: truncateText(item.radioGroupName, MAX_SOURCE_PATH_CHARS) }
                    };

                    const privacySuggestion = inferPrivacySuggestion(item.radioGroupName, question, 'radio', resolvedOptions);
                    if (privacySuggestion.privacy) {
                        fieldObj.privacy = privacySuggestion.privacy;
                    }
                    if (privacySuggestion.sensitive) {
                        fieldObj.sensitive = true;
                    }

                    sectionFields.push(fieldObj);
                    allFieldsById.set(fid, fieldObj);
                    totalFieldCount++;
                    continue;
                }

                const elem = item.element;
                const name = getAttr(elem, 'Name').trim();
                const state = parseBigIntFlag(getAttr(elem, 'State'));
                const cbox = standaloneBoxes.get(elem) ?? parseBox(getAttr(elem, 'Outline'));
                const dataType = getAttr(elem, 'DataType').trim().toLowerCase();
                const required = (state & STATE_REQUIRED) !== ZERO_FLAG;
                const semanticMap = (elem.localName === 'edit' || elem.localName === 'combo')
                    ? parseSemanticTag(childText(elem, 'semantic'))
                    : {};
                const fieldJs = fieldJsMap.get(name) ?? '';

                // CRITICAL PII & recycled template text protection: NEVER copy <Text> from <EDIT>, <COMBO>, or <CHECKBOX>.
                if (normalizeWhitespace(childText(elem, 'text'))) {
                    if (elem.localName === 'edit' || elem.localName === 'combo') {
                        const ref = sanitizeFieldRef(name);
                        if (ref) discardedPrefilledTextFields.push(ref);
                    } else if (elem.localName === 'checkbox') {
                        discardedCheckboxTextCount++;
                    }
                }

                let label: string;
                if (elem.localName === 'checkbox') {
                    label = truncateText(
                        normalizeWhitespace(getAttr(elem, 'Label'))
                        || normalizeWhitespace(childText(elem, 'label'))
                        || normalizeWhitespace(childText(elem, 'hint'))
                        || name,
                        MAX_LABEL_CHARS
                    ) || 'Feld';
                } else {
                    const allowColumnHeader = isAlignedTableRowControl(cbox, peerBoxes);
                    label = resolveControlLabel(
                        elem,
                        name,
                        cbox,
                        allowColumnHeader,
                        labelByTarget,
                        spatialTexts,
                        subtitleTextIndices,
                        claimedTexts
                    );
                }

                let fieldType: FormFieldType = 'text';
                let optionsOut: string[] | undefined;
                let placeholder: string | undefined;
                let format: FormFieldFormat | undefined;
                const validation: FormFieldValidation = {};

                if (elem.localName === 'checkbox') {
                    fieldType = 'checkbox';
                } else if (elem.localName === 'combo') {
                    fieldType = 'select';
                    const listNode = findChild(elem, 'list');
                    const opts: string[] = [];
                    for (const optEl of findChildren(listNode, 'item')) {
                        if (opts.length >= MAX_OPTIONS_PER_FIELD) break;
                        const rawOpt = normalizeWhitespace(getAttr(optEl, 'Display'))
                          || normalizeWhitespace(getAttr(optEl, 'Value'))
                          || normalizeWhitespace(optEl.text);
                        const optValue = truncateText(rawOpt, MAX_OPTION_CHARS);
                        if (optValue && !opts.includes(optValue)) {
                            opts.push(optValue);
                        }
                    }
                    optionsOut = opts;
                    if (getAttr(elem, 'ComboType').trim() === '2') {
                        const ref = sanitizeFieldRef(name);
                        if (ref) editableComboFields.push(ref);
                    }
                } else if (elem.localName === 'edit') {
                    const isDayCounter = DAY_COUNTER_NAME_PATTERN.test(name);
                    if (dataType === 'date') {
                        fieldType = 'date';
                    } else if (dataType === 'time') {
                        fieldType = 'text';
                        placeholder = 'HH:MM';
                        validation.pattern = TIME_PATTERN;
                        const ref = sanitizeFieldRef(name);
                        if (ref) timeMappedFields.push(ref);
                    } else if ((state & STATE_MULTILINE) !== ZERO_FLAG || cbox.height >= 10000) {
                        fieldType = 'textarea';
                    } else if (
                        /e-?mail/iu.test(name)
                        || /e-?mail/iu.test(label)
                        || (semanticMap.REGEXP ?? '').includes('@')
                        || EMAIL_JS_SIGNAL_PATTERN.test(fieldJs)
                    ) {
                        fieldType = 'email';
                    } else if (
                        name.toLowerCase().includes('telefon')
                        || label.toLowerCase().includes('telefon')
                    ) {
                        fieldType = 'tel';
                    } else if (dataType === 'int' || dataType === 'float' || isDayCounter) {
                        fieldType = 'number';
                        if (isDayCounter) {
                            validation.min = 0;
                            validation.step = 0.5;
                        }
                    } else {
                        fieldType = 'text';
                    }
                }

                // Semantic tag validation rules on <EDIT> and <COMBO> (xml-049.pdf sec. 5.6/5.10).
                if (semanticMap.MINLNG && /^\d+$/u.test(semanticMap.MINLNG)) {
                    const parsed = Number.parseInt(semanticMap.MINLNG, 10);
                    if (Number.isSafeInteger(parsed) && parsed >= 0) {
                        validation.minLength = parsed;
                    }
                }
                if (semanticMap.MAXLNG && /^\d+$/u.test(semanticMap.MAXLNG)) {
                    const parsed = Number.parseInt(semanticMap.MAXLNG, 10);
                    if (Number.isSafeInteger(parsed) && parsed >= 0) {
                        validation.maxLength = parsed;
                    }
                }
                if (validation.minLength !== undefined && validation.maxLength !== undefined && validation.minLength > validation.maxLength) {
                    delete validation.minLength;
                }
                if (semanticMap.LWB) {
                    const parsed = Number(semanticMap.LWB.replace(',', '.'));
                    if (Number.isFinite(parsed)) {
                        validation.min = parsed;
                    }
                }
                if (semanticMap.UPB) {
                    const parsed = Number(semanticMap.UPB.replace(',', '.'));
                    if (Number.isFinite(parsed)) {
                        validation.max = parsed;
                    }
                }
                if (validation.min !== undefined && validation.max !== undefined && validation.min > validation.max) {
                    delete validation.min;
                }
                if (semanticMap.REGEXP && fieldType !== 'email') {
                    const rawPattern = semanticMap.REGEXP.trim();
                    const candidatePattern = (rawPattern === '\\d{5}' || rawPattern === '[0-9]{5}')
                        ? `^${rawPattern}$`
                        : rawPattern;
                    const safePattern = sanitizeImportedValidationPattern(candidatePattern, fieldType);
                    if (safePattern) {
                        validation.pattern = safePattern;
                    }
                }

                if (name.toLowerCase().includes('postleitzahl') || /^(?:postleitzahl|plz)$/iu.test(label)) {
                    format = 'postal_code';
                }

                if ((state & STATE_READONLY_CALC) !== ZERO_FLAG) {
                    const ref = sanitizeFieldRef(name);
                    if (ref) readonlyCalcFields.push(ref);
                }

                const fid = toMachineId(name.replace(/\./gu, '_'), 'feld', usedFieldIds);
                nameToId.set(name, fid);

                const fieldObj: FormField = {
                    id: fid,
                    type: fieldType,
                    label,
                    required,
                    semantics: { sourcePath: truncateText(name, MAX_SOURCE_PATH_CHARS) }
                };
                if (placeholder) {
                    fieldObj.placeholder = placeholder;
                }
                if (optionsOut !== undefined) {
                    fieldObj.options = optionsOut;
                }
                if (format) {
                    fieldObj.format = format;
                }
                if (Object.keys(validation).length > 0) {
                    fieldObj.validation = validation;
                }

                const crmKey = inferCrmKey(name, label, group.title);
                if (crmKey) {
                    fieldObj.crm_key = crmKey;
                }

                const privacySuggestion = inferPrivacySuggestion(name, label, fieldType, optionsOut);
                if (privacySuggestion.privacy) {
                    fieldObj.privacy = privacySuggestion.privacy;
                }
                if (privacySuggestion.sensitive) {
                    fieldObj.sensitive = true;
                }

                sectionFields.push(fieldObj);
                allFieldsById.set(fid, fieldObj);
                totalFieldCount++;
            }

            if (sectionFields.length > 0) {
                const sid = toMachineId(group.title, `abschnitt_${sectionsOut.length + 1}`, usedSectionIds);
                const description = buildSectionDescription(group.subtitleNotes, group.infoNotes);
                const sectionObj: FormSection = {
                    id: sid,
                    title: group.title,
                    ...(description ? { description } : {}),
                    fields: sectionFields
                };
                sectionsOut.push(sectionObj);
            }
        }
    }

    // Bounded static JS analysis pass (never executes JS).
    const jsAnalysis = analyzeJavaScript(globalJs, fieldJsMap, knownNames, nameToId, allFieldsById, radioMemberMap);
    let conditionalFields = 0;
    for (const [fid, condition] of jsAnalysis.conditionalMap) {
        const fieldObj = allFieldsById.get(fid);
        if (!fieldObj) continue;
        fieldObj.conditionalOn = condition;
        conditionalFields++;
    }
    for (const [fid, maxLen] of jsAnalysis.maxLengthMap) {
        const fieldObj = allFieldsById.get(fid);
        if (!fieldObj) continue;
        fieldObj.validation = { ...fieldObj.validation, maxLength: maxLen };
        if (fieldObj.validation.minLength !== undefined && fieldObj.validation.minLength > maxLen) {
            delete fieldObj.validation.minLength;
        }
    }

    const notices: SchemaImportNotice[] = [];
    if (discardedPrefilledTextFields.length > 0) {
        notices.push({
            code: 'prefilled_values_discarded',
            count: discardedPrefilledTextFields.length,
            fields: discardedPrefilledTextFields
        });
    }
    if (discardedCheckboxTextCount > 0) {
        notices.push({
            code: 'template_checkbox_text_discarded',
            count: discardedCheckboxTextCount
        });
    }
    if (timeMappedFields.length > 0) {
        notices.push({
            code: 'time_mapped_to_text',
            count: timeMappedFields.length,
            fields: timeMappedFields
        });
    }
    if (editableComboFields.length > 0) {
        notices.push({
            code: 'editable_combo_mapped_to_select',
            count: editableComboFields.length,
            fields: editableComboFields
        });
    }
    if (readonlyCalcFields.length > 0) {
        notices.push({
            code: 'readonly_calculated_field',
            count: readonlyCalcFields.length,
            fields: readonlyCalcFields
        });
    }
    notices.push(...jsAnalysis.notices);

    const schema: FormSchema = {
        title,
        version: 1,
        sections: sectionsOut,
        source: {
            type: 'text',
            ...(cleanFileName ? { fileName: cleanFileName } : {}),
            mediaType: 'application/xml'
        }
    };

    return {
        schema,
        conditionalFields,
        notices: normalizeImportNotices(notices)
    };
}

export const waimeaSchemaImportAdapter: SchemaImportAdapter = {
    format: 'waimea',
    matches(doc: ParsedXmlDocument): boolean {
        return doc.root.tag === 'WAIMEA-FORM' || doc.root.localName === 'waimea-form';
    },
    convert(doc: ParsedXmlDocument, options: { fileName?: string }): SchemaImportAdapterResult {
        return convertWaimeaDocument(doc, options);
    }
};
