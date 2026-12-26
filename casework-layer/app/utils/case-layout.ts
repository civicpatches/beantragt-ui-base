export const CASE_SECTION_IDS = [
    'attachments', 'agent', 'data', 'messages', 'docgen', 'delivery', 'transfers', 'supplements', 'responses',
    'deadline', 'assignment', 'status_history', 'crm'
] as const;

export type CaseSectionId = typeof CASE_SECTION_IDS[number];
export type CaseColumn = 'left' | 'right';
export interface CaseLayout {
    version: 1
    left: CaseSectionId[]
    right: CaseSectionId[]
}

const CASE_SECTION_ID_SET = new Set<string>(CASE_SECTION_IDS);
const LEGACY_12_SECTION_COUNT = CASE_SECTION_IDS.length - 1;

export function defaultCaseLayout(): CaseLayout {
    return {
        version: 1,
        left: ['attachments', 'agent', 'data', 'messages', 'docgen', 'delivery', 'transfers', 'supplements', 'responses'],
        right: ['deadline', 'assignment', 'status_history', 'crm']
    };
}

/**
 * Stored layouts include optional layer IDs; rendering skips absent outlets.
 * Accepts both complete 13-section layouts and legacy 12-section layouts
 * saved before `agent` was introduced.
 */
export function isCaseLayout(value: unknown): value is CaseLayout {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const candidate = value as Record<string, unknown>;
    if (Object.keys(candidate).length !== 3 || candidate.version !== 1 || !Array.isArray(candidate.left) || !Array.isArray(candidate.right)) return false;
    const ids = [...candidate.left, ...candidate.right];
    const unique = new Set(ids);
    if (unique.size !== ids.length || !ids.every(id => typeof id === 'string' && CASE_SECTION_ID_SET.has(id))) {
        return false;
    }
    if (ids.length === CASE_SECTION_IDS.length) return true;
    return ids.length === LEGACY_12_SECTION_COUNT && !unique.has('agent');
}

export function normalizeCaseLayout(layout: CaseLayout): CaseLayout {
    const left = [...layout.left];
    const right = [...layout.right];
    if (!left.includes('agent') && !right.includes('agent')) {
        const leftAttachments = left.indexOf('attachments');
        if (leftAttachments >= 0) {
            left.splice(leftAttachments + 1, 0, 'agent');
        } else {
            const rightAttachments = right.indexOf('attachments');
            if (rightAttachments >= 0) {
                right.splice(rightAttachments + 1, 0, 'agent');
            } else {
                left.unshift('agent');
            }
        }
    }
    return { version: 1, left, right };
}

export function copyCaseLayout(layout: CaseLayout): CaseLayout {
    return normalizeCaseLayout(layout);
}

export function resolveCaseLayout(personal: CaseLayout | null, workspace: CaseLayout | null): CaseLayout {
    return normalizeCaseLayout(personal ?? workspace ?? defaultCaseLayout());
}

export function moveCaseSection(layout: CaseLayout, id: CaseSectionId, column: CaseColumn, index: number): CaseLayout {
    const next = copyCaseLayout(layout);
    next.left = next.left.filter(item => item !== id);
    next.right = next.right.filter(item => item !== id);
    next[column].splice(Math.max(0, Math.min(index, next[column].length)), 0, id);
    return next;
}

export const PRO_CASE_OUTLETS = {
    agent: 'case-agent', docgen: 'case-docgen', delivery: 'case-delivery', transfers: 'case-transfers', supplements: 'case-supplements'
} as const;
