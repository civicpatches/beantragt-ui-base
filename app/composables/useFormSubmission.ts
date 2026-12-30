import { toValue, type MaybeRefOrGetter, type Ref } from 'vue';
import { readSubmissionReceipt, type SubmissionReceipt } from '#shared/submission-receipt';
import type {
    FormAddressValue,
    FormField,
    FormSchema,
    ProfileConsentOffers
} from '~/types/form';
import { duplicateCrmKeys, getLocalizedFormFieldLabel, getLocalizedFormSectionDescription } from '~/utils/form-schema';
import { withCanonicalCurrencyAmounts } from '~/utils/form-currency';
import { sectionIsShown } from '~/utils/form-section-visibility';
import { isAttachmentUpload, validateFileField, type ClaimableAttachmentUpload } from '~/utils/form-attachment-validation';
import { localeOrDefault } from '~/utils/locale-routing';
import { useFieldValidation } from '~/composables/useFieldValidation';
import type { DeliveryRoute, PublicSchemaDeliveryOffer } from '~/types/delivery';
import { deliveryOfferHasChoice, UNCONFIGURED_DELIVERY_OFFER } from '~/utils/delivery-offer';
import { formDeviceSaveKey, removeFormDeviceSave } from '~/utils/form-device-save';
import { copyFormValueOrigins, formFieldWasEdited, isUntouchedFormDefault, restoreFormFieldOrigin } from '~/utils/form-value-origin';
import { profileDateValue, profileOptionValue, profilePropertyForPrefillField, splitStreetAndHouseNumber, type ApplicantPrefillProfile } from '~/utils/profile-prefill';
import {
    hasSubmissionLogin,
    isValidSubmissionEmail,
    normalizeSubmissionEmail,
    resolveSubmissionIdentityRequirements,
    SUBMISSION_STAFF_ROLES,
    submissionConfirmationRecipient,
    submittedEmailAddress,
    supplementalApplicationData,
    supplementalIdentityData,
    type SubmissionIdentityData,
    type SubmissionIdentityRequirements
} from '~/utils/submission-identity';

interface ApplicantPrefillResponse {
    profile?: ApplicantPrefillProfile | null
}

interface AppliedFormPrefill {
    previousValue: unknown
    appliedFingerprint: string
}

interface AppliedIdentityPrefill {
    previousValue: string
    appliedValue: string
}

function nonEmptyProfileValue(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const normalized = value.trim();
    return normalized || null;
}

function isEmptyPrefillTarget(value: unknown): boolean {
    if (value === undefined || value === null) return true;
    if (typeof value === 'string') return value.trim() === '';
    if (Array.isArray(value)) return value.length === 0;
    if (typeof value === 'object') {
        const formatted = (value as { formatted?: unknown }).formatted;
        return formatted === undefined || (typeof formatted === 'string' && formatted.trim() === '');
    }
    return false;
}

function prefillValueFingerprint(value: unknown): string | null {
    try {
        return JSON.stringify(value) ?? null;
    } catch {
        return null;
    }
}

function profileAddressValue(profile: ApplicantPrefillProfile): FormAddressValue | null {
    const street = nonEmptyProfileValue(profile.street);
    const postcode = nonEmptyProfileValue(profile.postalCode);
    const city = nonEmptyProfileValue(profile.city);
    const place = [postcode, city].filter(Boolean).join(' ');
    const formatted = nonEmptyProfileValue(profile.address)
      || [street, place || null].filter(Boolean).join(', ');
    if (!formatted) return null;

    return {
        formatted,
        ...(street ? { street } : {}),
        ...(postcode ? { postcode } : {}),
        ...(city ? { city } : {})
    };
}

/**
 * Profile street and house number for the fields of one form.
 *
 * The profile keeps "Marktplatz 1" in one field. A form with its own house
 * number field (FIM forms ask for street and number apart) gets the line
 * split in two; a form without one keeps the line in its street field. A
 * line that does not end with a number stays whole, the number stays empty.
 */
function profileStreetParts(profile: ApplicantPrefillProfile, splitHouseNumber: boolean): { street: string | null, houseNumber: string | null } {
    const street = nonEmptyProfileValue(profile.street);
    if (!street || !splitHouseNumber) return { street, houseNumber: null };
    const parts = splitStreetAndHouseNumber(street);
    return parts ?? { street, houseNumber: null };
}

function profileValueForField(field: FormField, profile: ApplicantPrefillProfile, splitHouseNumber: boolean): string | FormAddressValue | null {
    const profileProperty = profilePropertyForPrefillField(field);
    if (!profileProperty) return null;
    if (profileProperty === 'address') {
        const address = profileAddressValue(profile);
        if (field.type === 'address') return address;
        return address?.formatted || null;
    }
    if (profileProperty === 'street' || profileProperty === 'houseNumber') {
        return profileStreetParts(profile, splitHouseNumber)[profileProperty];
    }
    const value = nonEmptyProfileValue(profile[profileProperty]);
    if (value === null) return null;
    // A choice prefills only with one of this form's options, a date only
    // as a valid YYYY-MM-DD; unknown values stay unset.
    if (field.type === 'select' || field.type === 'radio') return profileOptionValue(field, value);
    if (field.type === 'date') return profileDateValue(value);
    return value;
}

/**
 * Shared citizen form submission flow.
 *
 * Owns form state, conditional visibility, validation and the call to the
 * native `/api/submit` pipeline (reference number, mails, CRM, applicant
 * profile). Used by both the public form page (`/form/[id]`) and the
 * assistant's self-fill slideover so the two surfaces submit identically.
 *
 * Self-fill values go straight from the widget to `/api/submit`; they never
 * pass through the assistant's LLM context (ADR-6 §4).
 */
export interface ApplicationResult {
    referenceNumber: string
    statusToken: string
    receipt: SubmissionReceipt | null
    confirmation?: {
        required: boolean
        recipientEmail?: string
    }
}

/** One entry of the error summary: what is wrong and which element to move to. */
export interface FormValidationSummaryItem {
    key: string
    targetId: string
    message: string
}

/** Length of a form as the citizen sees it before typing. */
export interface FormLength {
    sections: number
    /** Required fields shown without any condition, including required applicant data. */
    requiredFields: number
    /** Whether answers can add further fields. */
    hasConditionalFields: boolean
}

/** Ids the error summary links to; the form page renders these targets. */
export const FORM_FIELD_ANCHOR_PREFIX = 'form-field-';
export const SUBMISSION_IDENTITY_ANCHOR_ID = 'submission-identity';
/** SubmissionIdentity gives its fields the ids `${section id}-full-name` and `${section id}-email`. */
const IDENTITY_FIELD_ANCHOR_SUFFIX: Record<string, string> = {
    fullName: 'full-name',
    email: 'email'
};
export const PRIVACY_CONSENT_ANCHOR_ID = 'form-privacy-consent';

const DEFAULT_IDENTITY_REQUIREMENTS: SubmissionIdentityRequirements = {
    show: false,
    fullName: 'none',
    email: 'none',
    authMode: 'optional',
    providers: ['passwordless'],
    hasFullNameField: false,
    hasEmailField: false
};

export interface FormSubmissionWorkspace {
    jurisdictionSlug?: string | null
    organisationSlug?: string | null
}

export function useFormSubmission(options: {
    schema: Ref<FormSchema | null>
    schemaId: Ref<string> | string
    /** Workspace of the form; its public config carries the applicant profile switch. */
    workspace?: MaybeRefOrGetter<FormSubmissionWorkspace | null | undefined>
    /** Consent offers of the form from GET /api/schema/:id. */
    consentOffers?: MaybeRefOrGetter<ProfileConsentOffers | null | undefined>
    /** Delivery offer of the form from GET /api/schema/:id. */
    deliveryOffer?: MaybeRefOrGetter<PublicSchemaDeliveryOffer | null | undefined>
    /** The caller renders the privacy error at the checkbox. */
    inlinePrivacyConsentError?: boolean
    /** Distinguish identity controls in multiple forms on the same page. */
    identityAnchorId?: string
}) {
    const { t, locale } = useI18n();
    const { resolveApiErrorMessage } = useApiErrorMessage();
    const auth = useAuth();

    const identityAnchorId = options.identityAnchorId ?? SUBMISSION_IDENTITY_ANCHOR_ID;
    const schemaIdRef = computed(() => (typeof options.schemaId === 'string' ? options.schemaId : options.schemaId.value));

    const formData = ref<Record<string, unknown>>({});
    const isSubmitting = ref(false);
    const submitError = ref<string | null>(null);
    const identityData = ref<SubmissionIdentityData>({ fullName: '', email: '' });
    const identityErrors = ref<Record<string, string>>({});
    const validationSummary = ref<FormValidationSummaryItem[]>([]);
    const privacyConsentError = ref<string | null>(null);
    const privacyConsent = ref(false);
    const applicationResult = ref<ApplicationResult | null>(null);

    const { config: publicConfig } = usePublicJurisdictionConfig(
        () => toValue(options.workspace)?.jurisdictionSlug,
        () => toValue(options.workspace)?.organisationSlug
    );
    const applicantProfileEnabled = computed(() => publicConfig.value?.applicantProfile?.enabled === true);
    const submissionLocale = computed(() => localeOrDefault(locale.value));
    const offers = computed(() => toValue(options.consentOffers)?.[submissionLocale.value]);
    const contactOffer = computed(() => offers.value?.contact ?? null);
    const bankOffer = computed(() => contactOffer.value ? offers.value?.bank ?? null : null);

    // An opt-in applies to exactly the offer that was shown.
    // Drafts and later offers never grant consent.
    const acceptedContactId = ref<string | null>(null);
    const acceptedBankId = ref<string | null>(null);
    const profileConsent = computed({
        get: () => acceptedContactId.value !== null && acceptedContactId.value === contactOffer.value?.id,
        set: (given: boolean) => {
            acceptedContactId.value = given === true ? contactOffer.value?.id ?? null : null;
            if (!acceptedContactId.value) acceptedBankId.value = null;
        }
    });
    const bankConsent = computed({
        get: () => profileConsent.value && acceptedBankId.value !== null && acceptedBankId.value === bankOffer.value?.id,
        set: (given: boolean) => {
            acceptedBankId.value = given === true && profileConsent.value ? bankOffer.value?.id ?? null : null;
        }
    });
    watch([schemaIdRef, locale, () => contactOffer.value?.id], () => {
        profileConsent.value = false;
    }, { flush: 'sync' });
    watch(() => bankOffer.value?.id, () => {
        bankConsent.value = false;
    }, { flush: 'sync' });
    watch(privacyConsent, (given) => {
        if (!given || !privacyConsentError.value) return;
        privacyConsentError.value = null;
        updateValidationSummary(validationSummary.value.filter(item => item.targetId !== PRIVACY_CONSENT_ANCHOR_ID));
    });

    // FormRenderer seeds formData defaults from the schema, so visibility just
    // needs a non-null schema shape to evaluate against.
    const visibilitySchema = computed<FormSchema>(() => options.schema.value ?? { title: '', sections: [] });
    const submissionData = computed(() => withCanonicalCurrencyAmounts(visibilitySchema.value, formData.value));
    const { isFieldVisible } = useConditionalFields(visibilitySchema, submissionData);
    const identityRequirements = computed(() => options.schema.value
        ? resolveSubmissionIdentityRequirements(options.schema.value)
        : DEFAULT_IDENTITY_REQUIREMENTS
    );
    const authRoles = computed(() => auth.user.value?.roles || []);
    const isStaffSession = computed(() => auth.authenticated.value && authRoles.value.some(role => SUBMISSION_STAFF_ROLES.has(role)));

    // Delivery route. The citizen is asked only when the form
    // offers more than one route and the session is no staff session; the
    // offer's default is preselected. A route outside the offer (a restored
    // draft of an older offer) falls back to the default. Only a route the
    // citizen could see and that is offered is sent; otherwise nothing, and
    // the backend applies the form default.
    const deliveryOffer = computed<PublicSchemaDeliveryOffer>(() => toValue(options.deliveryOffer) ?? UNCONFIGURED_DELIVERY_OFFER);
    const deliveryRoutes = computed<DeliveryRoute[]>(() => deliveryOffer.value.configured ? deliveryOffer.value.routes : []);
    const deliveryRoute = ref<DeliveryRoute | null>(null);
    const deliveryChoiceVisible = computed(() => !isStaffSession.value && deliveryOfferHasChoice(deliveryOffer.value));
    watch([deliveryRoutes, deliveryRoute], ([routes, route]) => {
        if (!routes.length) {
            if (route !== null) deliveryRoute.value = null;
            return;
        }
        if (!route || !routes.includes(route)) deliveryRoute.value = deliveryOffer.value.default ?? routes[0] ?? null;
    }, { immediate: true, flush: 'sync' });
    const loggedInForSubmission = computed(() =>
        hasSubmissionLogin(identityRequirements.value, auth.authenticated.value, auth.user.value)
    );
    const submitBlockedByAuth = computed(() => identityRequirements.value.authMode === 'required' && !loggedInForSubmission.value);
    let prefetchedProfileOwnerId: string | null = null;
    // Profiles are kept per Stelle: the prefill comes from the profile of the
    // Stelle this form belongs to, so a cached profile is valid for one form.
    let prefetchedProfileSchemaId: string | null = null;
    let prefetchedProfile: ApplicantPrefillProfile | null = null;
    let appliedPrefillOwnerId: string | null = null;
    let profileRequestId = 0;
    const appliedFormPrefills = new Map<string, AppliedFormPrefill>();
    const appliedIdentityPrefills = new Map<keyof SubmissionIdentityData, AppliedIdentityPrefill>();

    function clearApplicantProfilePrefill(force = false): void {
        profileRequestId++;
        prefetchedProfileOwnerId = null;
        prefetchedProfileSchemaId = null;
        prefetchedProfile = null;

        if (appliedFormPrefills.size > 0) {
            const nextFormData = copyFormValueOrigins(formData.value, { ...formData.value });
            let changed = false;
            for (const [fieldId, appliedPrefill] of appliedFormPrefills) {
                if (!force && prefillValueFingerprint(nextFormData[fieldId]) !== appliedPrefill.appliedFingerprint) {
                    continue;
                }
                if (appliedPrefill.previousValue === undefined) {
                    Reflect.deleteProperty(nextFormData, fieldId);
                } else {
                    nextFormData[fieldId] = appliedPrefill.previousValue;
                }
                restoreFormFieldOrigin(nextFormData, fieldId, appliedPrefill.previousValue);
                appliedFormPrefills.delete(fieldId);
                changed = true;
            }
            if (changed) formData.value = nextFormData;
        }

        if (appliedIdentityPrefills.size > 0) {
            const nextIdentity = { ...identityData.value };
            let changed = false;
            for (const [key, appliedPrefill] of appliedIdentityPrefills) {
                if (!force && nextIdentity[key] !== appliedPrefill.appliedValue) continue;
                nextIdentity[key] = appliedPrefill.previousValue;
                appliedIdentityPrefills.delete(key);
                changed = true;
            }
            if (changed) identityData.value = nextIdentity;
        }

        if (appliedFormPrefills.size === 0 && appliedIdentityPrefills.size === 0) {
            appliedPrefillOwnerId = null;
        }
    }

    function applyApplicantProfile(profile: ApplicantPrefillProfile, ownerId: string): void {
        const formSchema = options.schema.value;
        if (!formSchema) return;

        const nextFormData = copyFormValueOrigins(formData.value, { ...formData.value });
        let formDataChanged = false;
        const splitHouseNumber = formSchema.sections.some(section => section.fields.some(
            field => profilePropertyForPrefillField(field) === 'houseNumber'
        ));
        // A CRM key on several fields belongs to several persons; the own
        // profile must not land in the representative's or payee's fields.
        const sharedCrmKeys = duplicateCrmKeys(formSchema);
        for (const section of formSchema.sections) {
            for (const field of section.fields) {
                if (formFieldWasEdited(nextFormData, field.id)) continue;
                if (!isEmptyPrefillTarget(nextFormData[field.id]) && !isUntouchedFormDefault(nextFormData, field.id)) continue;
                if (typeof field.crm_key === 'string' && sharedCrmKeys.has(field.crm_key.trim())) continue;
                const profileValue = profileValueForField(field, profile, splitHouseNumber);
                if (profileValue === null) continue;
                const appliedFingerprint = prefillValueFingerprint(profileValue);
                if (appliedFingerprint === null) continue;
                appliedFormPrefills.set(field.id, {
                    previousValue: nextFormData[field.id],
                    appliedFingerprint
                });
                appliedPrefillOwnerId = ownerId;
                nextFormData[field.id] = profileValue;
                formDataChanged = true;
            }
        }
        if (formDataChanged) {
            formData.value = nextFormData;
        }

        const nextIdentity = { ...identityData.value };
        let identityChanged = false;
        if (identityRequirements.value.fullName !== 'none' && !nextIdentity.fullName.trim()) {
            const fullName = nonEmptyProfileValue(profile.fullName);
            if (fullName) {
                appliedIdentityPrefills.set('fullName', {
                    previousValue: nextIdentity.fullName,
                    appliedValue: fullName
                });
                appliedPrefillOwnerId = ownerId;
                nextIdentity.fullName = fullName;
                identityChanged = true;
            }
        }
        if (identityRequirements.value.email !== 'none' && !nextIdentity.email.trim()) {
            const email = nonEmptyProfileValue(profile.email);
            if (email) {
                appliedIdentityPrefills.set('email', {
                    previousValue: nextIdentity.email,
                    appliedValue: email
                });
                appliedPrefillOwnerId = ownerId;
                nextIdentity.email = email;
                identityChanged = true;
            }
        }
        if (identityChanged) {
            identityData.value = nextIdentity;
        }
    }

    async function loadApplicantProfile(ownerId: string): Promise<void> {
        const requestId = ++profileRequestId;
        const schemaId = schemaIdRef.value;
        prefetchedProfileOwnerId = ownerId;
        prefetchedProfileSchemaId = schemaId;
        try {
            // The form names its Stelle; Drupal answers with that Stelle's
            // profile only, never with a profile kept for another Stelle.
            const response = await $fetch<ApplicantPrefillResponse>('/api/applicant/my-data', {
                query: { form: schemaId }
            });
            if (requestId !== profileRequestId || String(auth.user.value?.uid ?? '') !== ownerId || schemaIdRef.value !== schemaId) return;
            prefetchedProfile = response.profile || null;
            if (prefetchedProfile) {
                applyApplicantProfile(prefetchedProfile, ownerId);
            }
        } catch {
            if (requestId === profileRequestId && prefetchedProfileOwnerId === ownerId) {
                prefetchedProfileOwnerId = null;
                prefetchedProfileSchemaId = null;
                prefetchedProfile = null;
            }
        }
    }

    watch(
        [() => options.schema.value, () => auth.authenticated.value, () => auth.user.value?.uid, isStaffSession, applicantProfileEnabled, schemaIdRef],
        ([formSchema, authenticated, ownerId, staffSession, profileEnabled]) => {
            if (!formSchema || !authenticated || staffSession || !profileEnabled || identityRequirements.value.authMode === 'anonymous' || !ownerId) {
                if (prefetchedProfileOwnerId !== null || appliedFormPrefills.size > 0 || appliedIdentityPrefills.size > 0) {
                    clearApplicantProfilePrefill();
                }
                return;
            }

            const normalizedOwnerId = String(ownerId);
            if (appliedPrefillOwnerId !== null && appliedPrefillOwnerId !== normalizedOwnerId) {
                clearApplicantProfilePrefill(true);
            }
            if (prefetchedProfileOwnerId !== null && prefetchedProfileOwnerId !== normalizedOwnerId) {
                clearApplicantProfilePrefill(true);
            }
            if (prefetchedProfileOwnerId !== normalizedOwnerId || prefetchedProfileSchemaId !== schemaIdRef.value) {
                void loadApplicantProfile(normalizedOwnerId);
            } else if (prefetchedProfile) {
                applyApplicantProfile(prefetchedProfile, normalizedOwnerId);
            }
        },
        { immediate: true }
    );

    function buildVisibleFormData(formSchema: FormSchema): Record<string, unknown> {
        const visibleData: Record<string, unknown> = {};
        for (const section of formSchema.sections) {
            for (const field of section.fields) {
                if (field.computed || !isFieldVisible(field.id)) continue;
                if (field.type === 'file') continue;
                visibleData[field.id] = submissionData.value[field.id];
            }
        }
        return visibleData;
    }

    function attachmentUploadsForField(fieldId: string): ClaimableAttachmentUpload[] {
        const value = formData.value[fieldId];
        return Array.isArray(value) ? value.filter(isAttachmentUpload) : [];
    }

    function collectAttachmentClaims(formSchema: FormSchema): Array<{ fieldId: string, attachmentId: string, claimToken: string }> {
        const claims: Array<{ fieldId: string, attachmentId: string, claimToken: string }> = [];
        for (const section of formSchema.sections) {
            for (const field of section.fields) {
                if (field.type !== 'file') continue;
                if (field.computed || !isFieldVisible(field.id)) continue;
                for (const attachment of attachmentUploadsForField(field.id)) {
                    claims.push({
                        fieldId: field.id,
                        attachmentId: attachment.attachmentId,
                        claimToken: attachment.claimToken
                    });
                }
            }
        }
        return claims;
    }

    function identityMessage(key: 'fullName' | 'email'): string | null {
        const requirements = identityRequirements.value;
        if (key === 'fullName') {
            return requirements.fullName === 'required' && !identityData.value.fullName.trim() ? t('form.identityFullNameRequired') : null;
        }
        const email = normalizeSubmissionEmail(identityData.value.email);
        if (requirements.email === 'required' && !email) return t('form.identityEmailRequired');
        if (email && !isValidSubmissionEmail(email)) return t('form.identityEmailInvalid');
        return null;
    }

    function validateIdentity(): string[] {
        const errors: string[] = [];
        const nextIdentityErrors: Record<string, string> = {};
        for (const key of ['fullName', 'email'] as const) {
            const message = identityMessage(key);
            if (!message) continue;
            errors.push(message);
            nextIdentityErrors[key] = message;
        }
        identityErrors.value = nextIdentityErrors;
        return errors;
    }

    function validateForm(): { messages: string[], fieldErrors: Record<string, string> } {
        if (!options.schema.value) {
            return { messages: [t('form.noSchemaLoaded')], fieldErrors: {} };
        }

        const errors: string[] = [];
        const nextFieldErrors: Record<string, string> = {};
        for (const section of options.schema.value.sections) {
            for (const field of section.fields) {
                if (field.computed || !isFieldVisible(field.id)) continue;

                for (const issue of fieldIssues(field)) {
                    const message = formatValidationError(field, issue);
                    errors.push(message);
                    nextFieldErrors[field.id] ??= message;
                }
            }
        }
        return { messages: errors, fieldErrors: nextFieldErrors };
    }

    function fieldById(fieldId: string): FormField | null {
        for (const section of options.schema.value?.sections || []) {
            const field = section.fields.find(candidate => candidate.id === fieldId);
            if (field) return field;
        }
        return null;
    }

    function apiErrorData(e: unknown): Record<string, unknown> | null {
        const envelope = (e as { data?: unknown })?.data;
        if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) return null;
        const nested = (envelope as { data?: unknown }).data;
        if (nested && typeof nested === 'object' && !Array.isArray(nested)) {
            return nested as Record<string, unknown>;
        }
        return envelope as Record<string, unknown>;
    }

    function applyServerValidationError(e: unknown): boolean {
        const data = apiErrorData(e);
        if (data?.code !== 'errors.submit.validationFailed' || typeof data.field !== 'string') {
            return false;
        }
        const field = fieldById(data.field);
        if (!field || field.computed || !isFieldVisible(field.id)) return false;

        const code = data.issue;
        const message = code === 'required' || code === 'option' || code === 'number_format' || code === 'number_ambiguous' || code === 'checksum'
            ? formatValidationError(field, { code })
            : t('form.invalidField', { label: getLocalizedFormFieldLabel(field, locale.value) });
        setSubmitErrors({ [field.id]: message });
        updateValidationSummary(buildValidationSummary());
        return true;
    }

    function buildValidationSummary(): FormValidationSummaryItem[] {
        return [
            ...Object.entries(identityErrors.value).map(([key, message]) => ({
                key: `identity:${key}`,
                targetId: IDENTITY_FIELD_ANCHOR_SUFFIX[key]
                    ? `${SUBMISSION_IDENTITY_ANCHOR_ID}-${IDENTITY_FIELD_ANCHOR_SUFFIX[key]}`
                    : SUBMISSION_IDENTITY_ANCHOR_ID,
                message
            })),
            ...Object.entries(fieldErrors.value).map(([fieldId, message]) => ({
                key: `field:${fieldId}`,
                targetId: `${FORM_FIELD_ANCHOR_PREFIX}${fieldId}`,
                message
            })),
            ...(privacyConsentError.value
                ? [{ key: 'privacyConsent', targetId: PRIVACY_CONSENT_ANCHOR_ID, message: privacyConsentError.value }]
                : [])
        ];
    }

    function updateValidationSummary(summary: FormValidationSummaryItem[]): void {
        validationSummary.value = summary;
        submitError.value = summary
            .filter(item => !options.inlinePrivacyConsentError || item.targetId !== PRIVACY_CONSENT_ANCHOR_ID)
            .map(item => item.message)
            .join(' ') || null;
    }

    function withMessage(errors: Record<string, string>, key: string, message: string | null): Record<string, string> {
        if (message) return { ...errors, [key]: message };
        const { [key]: _removed, ...rest } = errors;
        return rest;
    }

    const { fieldErrors, visibleErrors, liveMessage, fieldIssues, formatValidationError, onNumberEdit, checkOnLeave, setSubmitErrors, resetValidation }
        = useFieldValidation(formData, fieldById, isFieldVisible, validateFileField, () => {
            if (validationSummary.value.length) updateValidationSummary(buildValidationSummary());
        });
    watch(schemaIdRef, () => {
        resetValidation();
        validationSummary.value = [];
    });

    // Moving between controls of one group is not leaving the field. Identity
    // inputs keep their separate post-submit behaviour.
    function revalidateOnLeave(event: FocusEvent): void {
        const target = event.target instanceof Element ? event.target : null;
        const anchor = target?.closest<HTMLElement>(`[id^="${FORM_FIELD_ANCHOR_PREFIX}"], [id^="${identityAnchorId}-"], .form-field-wrapper[data-field-id]`);
        if (!anchor || (event.relatedTarget instanceof Node && anchor.contains(event.relatedTarget))) return;
        if (anchor.dataset.fieldId || anchor.id.startsWith(FORM_FIELD_ANCHOR_PREFIX)) {
            const fieldId = anchor.dataset.fieldId || anchor.id.slice(FORM_FIELD_ANCHOR_PREFIX.length);
            checkOnLeave(fieldId);
            return;
        }
        const key = (Object.keys(IDENTITY_FIELD_ANCHOR_SUFFIX) as ('fullName' | 'email')[])
            .find(candidate => anchor.id === `${identityAnchorId}-${IDENTITY_FIELD_ANCHOR_SUFFIX[candidate]}`);
        if (!key || !(key in identityErrors.value)) return;
        identityErrors.value = withMessage(identityErrors.value, key, identityMessage(key));
        if (validationSummary.value.length === 0) return;
        updateValidationSummary(buildValidationSummary());
    }

    async function onSubmit(): Promise<void> {
        if (!options.schema.value) return;
        if (isSubmitting.value) return;

        if (submitBlockedByAuth.value) {
            validationSummary.value = [];
            submitError.value = t('form.identityLoginRequired');
            return;
        }

        // Every check runs at once, so the citizen sees all missing entries
        // in one summary, in page order: applicant data, fields, consent.
        validateIdentity();
        const validation = validateForm();
        setSubmitErrors(validation.fieldErrors);
        privacyConsentError.value = privacyConsent.value ? null : t('form.privacyConsentRequired');
        const summary = buildValidationSummary();
        updateValidationSummary(summary);
        if (summary.length > 0) return;

        isSubmitting.value = true;

        try {
            const visibleData = {
                ...buildVisibleFormData(options.schema.value),
                ...supplementalApplicationData(identityRequirements.value, identityData.value)
            };
            const identity = supplementalIdentityData(identityRequirements.value, identityData.value);
            // Capture the local display spelling with the request, before a field can change.
            const submittedIdentityEmail = identity.email ? identityData.value.email : '';
            const attachments = collectAttachmentClaims(options.schema.value);
            const result = await $fetch('/api/submit', {
                method: 'POST',
                body: {
                    schemaId: schemaIdRef.value,
                    data: visibleData,
                    attachments,
                    identity: Object.keys(identity).length > 0 ? identity : undefined,
                    consentAccepted: privacyConsent.value,
                    ...(profileConsent.value ? { profileConsent: true, profileConsentOfferId: acceptedContactId.value } : {}),
                    ...(bankConsent.value ? { bankConsent: true, bankConsentOfferId: acceptedBankId.value } : {}),
                    ...(deliveryChoiceVisible.value && deliveryRoute.value && deliveryRoutes.value.includes(deliveryRoute.value)
                        ? { deliveryRoute: deliveryRoute.value }
                        : {}),
                    locale: submissionLocale.value
                }
            });
            const application: ApplicationResult = {
                referenceNumber: result.referenceNumber,
                statusToken: result.statusToken,
                receipt: readSubmissionReceipt(result.receipt, result.referenceNumber)
            };
            const confirmation = result.confirmation;
            if (confirmation) {
                application.confirmation = { required: confirmation.required };
                if (confirmation.required && 'recipientField' in confirmation) {
                    application.confirmation.recipientEmail = submissionConfirmationRecipient(
                        confirmation.recipientField, visibleData, submittedIdentityEmail
                    );
                }
            }
            // Whichever surface submitted: the copy on this device has done its job.
            removeFormDeviceSave(formDeviceSaveKey(schemaIdRef.value));
            applicationResult.value = application;
        } catch (e: unknown) {
            if (applyServerValidationError(e)) return;
            submitError.value = resolveApiErrorMessage(e);
        } finally {
            isSubmitting.value = false;
        }
    }

    /** Whether the field still holds what the profile filled in. */
    function isProfilePrefill(fieldId: string): boolean {
        const applied = appliedFormPrefills.get(fieldId);
        return applied !== undefined && applied.appliedFingerprint === prefillValueFingerprint(formData.value[fieldId]);
    }

    /** Whether the citizen answered the field. Defaults and values the profile filled in do not count. */
    function hasEnteredValue(field: FormField): boolean {
        const value = formData.value[field.id];
        if (isEmptyPrefillTarget(value) || value === false) return false;
        if (field.defaultValue !== undefined && prefillValueFingerprint(value) === prefillValueFingerprint(field.defaultValue)) return false;
        return !isProfilePrefill(field.id);
    }

    /**
     * Name and email address as typed, without those of the profile and
     * without the address a sign-in by email code brings along anyway.
     */
    function enteredIdentity(): SubmissionIdentityData {
        const user = auth.user.value;
        const sessionEmail = submittedWithLogin.value && user?.auth_provider === 'passwordless' ? normalizeSubmissionEmail(user.email) : '';
        const typed = (key: keyof SubmissionIdentityData): string => {
            const value = identityData.value[key];
            if (!value.trim() || appliedIdentityPrefills.get(key)?.appliedValue === value) return '';
            return key === 'email' && sessionEmail && normalizeSubmissionEmail(value) === sessionEmail ? '' : value;
        };
        return { fullName: typed('fullName'), email: typed('email') };
    }

    /**
     * Whether the citizen typed or uploaded something a page change would
     * lose; after submitting nothing is at stake.
     */
    const hasEnteredValues = computed(() => {
        if (applicationResult.value) return false;
        if (options.schema.value?.sections.some(section => section.fields.some(hasEnteredValue))) return true;
        const { fullName, email } = enteredIdentity();
        return Boolean(fullName || email);
    });

    /**
     * Mirrors the server rule (EmailConfirmationTokenService::requiresConfirmation):
     * without a sign-in every application gets a confirmation link, with one
     * only an address that is not the verified mailbox of the account.
     */
    const submittedWithLogin = computed(() => identityRequirements.value.authMode !== 'anonymous' && loggedInForSubmission.value);
    const unconfirmedAccountEmail = computed(() => {
        const user = auth.user.value;
        if (!submittedWithLogin.value || !options.schema.value) return '';
        const email = submittedEmailAddress(
            options.schema.value,
            buildVisibleFormData(options.schema.value),
            identityRequirements.value.email === 'none' ? '' : identityData.value.email,
            user
        );
        if (!isValidSubmissionEmail(email)) return '';
        const verified = user?.email_verified ? normalizeSubmissionEmail(user.email) : '';
        return normalizeSubmissionEmail(email) === verified ? '' : email;
    });
    const emailConfirmationAhead = computed(() => {
        if (!submittedWithLogin.value) return t('form.emailConfirmationAhead');
        return unconfirmedAccountEmail.value
            ? t('form.emailConfirmationAheadForAddress', { email: unconfirmedAccountEmail.value })
            : '';
    });

    const formLength = computed<FormLength>(() => {
        let sections = 0;
        let requiredFields = 0;
        let hasConditionalFields = false;
        for (const section of options.schema.value?.sections || []) {
            // The count agrees with what the page shows before any answer: a section counts
            // when it has a field without a condition or a description (an information block).
            // Sections that only conditions open are covered by "Je nach Ihren Antworten …".
            if (sectionIsShown(section, field => !field.conditionalOn, getLocalizedFormSectionDescription(section, locale.value))) sections++;
            for (const field of section.fields) {
                if (field.conditionalOn) {
                    hasConditionalFields = true;
                    continue;
                }
                if (field.required && !field.computed) requiredFields++;
            }
        }
        const requirements = identityRequirements.value;
        if (requirements.show) {
            if (requirements.fullName === 'required') requiredFields++;
            if (requirements.email === 'required') requiredFields++;
        }
        return { sections, requiredFields, hasConditionalFields };
    });

    return {
        formData,
        isSubmitting,
        submitError,
        fieldErrors: visibleErrors,
        liveMessage,
        onNumberEdit,
        validationSummary,
        privacyConsentError,
        hasEnteredValues,
        hasEnteredValue,
        isProfilePrefill,
        enteredIdentity,
        isStaffSession,
        emailConfirmationAhead,
        formLength,
        identityData,
        identityErrors,
        identityRequirements,
        submitBlockedByAuth,
        privacyConsent,
        profileConsent,
        bankConsent,
        profileConsentText: computed(() => contactOffer.value?.text ?? null),
        bankConsentText: computed(() => bankOffer.value?.text ?? null),
        deliveryRoute,
        deliveryRoutes,
        deliveryChoiceVisible,
        applicationResult,
        isFieldVisible,
        validateForm,
        validateIdentity,
        revalidateOnLeave,
        onSubmit
    };
}
