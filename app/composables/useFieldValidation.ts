import { computed, effectScope, ref, watch, type Ref } from 'vue';
import type { FormField } from '~/types/form';
import { fieldUsesDefaultFormatRule, getLocalizedFormFieldLabel, getLocalizedFormFieldPlaceholder, isFieldValueEmpty, isWholeNumberField, localizedNumberConstraint, validateFormFieldValue, type FormFieldValidationIssue } from '~/utils/form-schema';
import { isCurrencyField } from '~/utils/form-currency';
import { formatFileSize } from '~/utils/file-size';

/**
 * Formats whose error names the rule, for example "5 Ziffern". Only used
 * while the field keeps the product's own rule for that format.
 */
const FORMAT_RULE_MESSAGE_KEYS: Partial<Record<NonNullable<FormField['format']> | FormField['type'], string>> = {
    email: 'form.formatRule.email',
    tel: 'form.formatRule.tel',
    date: 'form.formatRule.date',
    postal_code: 'form.formatRule.postalCode',
    iban: 'form.formatRule.iban',
    bic: 'form.formatRule.bic',
    tax_id: 'form.formatRule.taxId'
};
/** "z. B. MS-AB 123" is a usual placeholder; only the part after it is an example. */
const EXAMPLE_PREFIX = /^(?:z\.\s?B\.|zum Beispiel|Beispiel|e\.\s?g\.|for example|example)[:,]?\s*/iu;
const FORMAT_RULE_ISSUE_CODES = new Set(['minLength', 'maxLength', 'format', 'pattern']);

export function useFieldValidation(
    formData: Ref<Record<string, unknown>>,
    fieldById: (id: string) => FormField | null,
    isFieldVisible: (id: string) => boolean,
    validateFileField: (field: FormField, value: unknown) => FormFieldValidationIssue[],
    onChange?: () => void
) {
    const { t, locale } = useI18n();
    const fieldErrors = ref<Record<string, string>>({});
    const announcement = ref('');
    // Rejected edits never reach the model or the submission summary.
    const rejected = ref<{ id: string, message: string } | null>(null);
    const visibleErrors = computed(() => rejected.value
        ? { ...fieldErrors.value, [rejected.value.id]: rejected.value.message }
        : fieldErrors.value);
    const liveMessage = computed(() => rejected.value?.message ?? announcement.value);

    function fieldIssues(field: FormField): FormFieldValidationIssue[] {
        const value = formData.value[field.id];
        return field.type === 'file'
            ? validateFileField(field, value)
            : validateFormFieldValue(field, value, { localizedCurrency: true, publishedPatterns: true });
    }

    function formatRuleMessage(field: FormField, label: string): string | null {
        const key = FORMAT_RULE_MESSAGE_KEYS[field.format ?? field.type];
        if (!key || !fieldUsesDefaultFormatRule(field)) return null;
        return t(key, { label });
    }

    /** The placeholder, if it would pass the field's own check: a real example of the wanted format. */
    function validExample(field: FormField): string | null {
        const example = getLocalizedFormFieldPlaceholder(field, locale.value)?.trim().replace(EXAMPLE_PREFIX, '') ?? '';
        return example && !validateFormFieldValue(field, example, { publishedPatterns: true }).length ? example : null;
    }

    function exampleMessage(field: FormField, label: string): string | null {
        const example = validExample(field);
        return example ? t('form.invalidFormatExampleField', { label, example }) : null;
    }

    function formatValidationError(field: FormField, issue: FormFieldValidationIssue): string {
        const label = getLocalizedFormFieldLabel(field, locale.value);
        if (issue.code === 'checksum') return t('form.formatRule.ibanCheckDigits', { label });
        if (issue.code === 'pattern' || (field.format && FORMAT_RULE_ISSUE_CODES.has(issue.code))) {
            const ruleMessage = formatRuleMessage(field, label);
            if (ruleMessage) return ruleMessage;
        }
        switch (issue.code) {
            case 'required':
                return t('form.requiredField', { label });
            case 'minLength':
                return t('form.minLengthField', { label, value: issue.value });
            case 'maxLength':
                return t('form.maxLengthField', { label, value: issue.value });
            case 'min':
                return t('form.minValueField', { label, value: localizedNumberConstraint(issue.value!, locale.value) });
            case 'max':
                return t('form.maxValueField', { label, value: localizedNumberConstraint(issue.value!, locale.value) });
            case 'step':
                if (isWholeNumberField(field) && issue.value === 1) return t('form.wholeNumberField', { label });
                return t('form.stepValueField', { label, value: localizedNumberConstraint(issue.value!, locale.value) });
            case 'number_ambiguous':
                return isCurrencyField(field) ? t('form.currencyFormatField', { label }) : t('form.numberAmbiguousField', { label });
            case 'number_format':
                return isCurrencyField(field) ? t('form.currencyFormatField', { label }) : t('form.numberFormatField', { label });
            case 'fileMaxCount':
                return t('form.fileTooManyWithLimit', { count: issue.value });
            case 'fileMaxSize':
                return t('form.fileTooLargeWithLimit', { max: formatFileSize(issue.value ?? 0, locale.value) });
            case 'option':
                return t('form.invalidOptionField', { label });
            case 'format':
                if (isCurrencyField(field)) return t('form.currencyFormatField', { label });
                if (field.type === 'number' && field.validation?.min !== undefined) {
                    const value = localizedNumberConstraint(field.validation.min, locale.value);
                    return isWholeNumberField(field) ? t('form.wholeNumberMinField', { label, value }) : t('form.minValueField', { label, value });
                }
                if (isWholeNumberField(field)) return t('form.wholeNumberField', { label });
                if (field.type === 'number') return t('form.numberFormatField', { label });
                if (field.format === 'url' && !field.publishedPattern) return t('form.formatRule.url', { label });
                return exampleMessage(field, label) ?? t('form.invalidFormatField', { label });
            case 'pattern':
                return exampleMessage(field, label) ?? t('form.invalidField', { label });
            default:
                return t('form.invalidField', { label });
        }
    }

    // Start watching just the fields the citizen has left or needs to correct.
    // The setup scope owns these watchers even when a DOM event starts them later.
    const liveValidation = effectScope();
    const trackedFields = new Map<string, () => void>();
    function resetValidation() {
        for (const stop of trackedFields.values()) stop();
        trackedFields.clear();
        fieldErrors.value = {};
        rejected.value = null;
        announcement.value = '';
    }

    function recheckField(fieldId: string): void {
        const field = fieldById(fieldId);
        const issue = field && isFieldVisible(fieldId) ? fieldIssues(field)[0] : undefined;
        const message = field && issue ? formatValidationError(field, issue) : null;
        if ((fieldErrors.value[fieldId] ?? null) === message) return;
        announcement.value = message ?? '';
        if (message) fieldErrors.value[fieldId] = message;
        else Reflect.deleteProperty(fieldErrors.value, fieldId);
        onChange?.();
    }

    function trackField(fieldId: string): void {
        if (trackedFields.has(fieldId)) return;
        liveValidation.run(() => {
            const stop = watch(
                [() => formData.value[fieldId], () => isFieldVisible(fieldId), () => locale.value],
                () => recheckField(fieldId),
                { deep: true }
            );
            trackedFields.set(fieldId, stop);
        });
    }

    // Only re-render an accepted edit after UInput has written the model.
    // Clearing an error during capture can restore the old DOM value before
    // the native input listener reads the replacement.
    function onNumberEdit(fieldId: string, blocked: boolean): void {
        const field = fieldById(fieldId);
        if (!field) return;
        if (blocked) announcement.value = '';
        rejected.value = blocked ? { id: fieldId, message: formatValidationError(field, { code: 'format' }) } : null;
        if (!blocked && !trackedFields.has(fieldId)) {
            trackField(fieldId);
            recheckField(fieldId);
        }
    }

    function checkOnLeave(fieldId: string): void {
        if (rejected.value?.id === fieldId) rejected.value = null;
        if (!fieldById(fieldId)) return;
        if (!trackedFields.has(fieldId) && !fieldErrors.value[fieldId] && isFieldValueEmpty(formData.value[fieldId])) return;
        trackField(fieldId);
        recheckField(fieldId);
    }

    function setSubmitErrors(errors: Record<string, string>): void {
        rejected.value = null;
        announcement.value = '';
        fieldErrors.value = errors;
        for (const id of Object.keys(errors)) trackField(id);
    }

    return { fieldErrors, visibleErrors, liveMessage, fieldIssues, formatValidationError, onNumberEdit, checkOnLeave, setSubmitErrors, resetValidation };
}
