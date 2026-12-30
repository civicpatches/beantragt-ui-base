<script setup lang="ts">
import { useSingleJurisdiction } from '~/composables/useSingleJurisdiction';
import { PUBLIC_CONTENT_RETRY_STATUS_CODES } from '~/utils/public-content-fetch';
import PendingSubmissionNotice from '~/components/citizen/PendingSubmissionNotice.vue';
import CitizenPage from '~/components/citizen/Page.vue';
import SubmissionReceipt from '~/components/citizen/SubmissionReceipt.vue';
import type { FormField, FormSchema, PublicAttachmentAnalysisDisclosure, ProfileConsentOffers } from '~/types/form';
import PublicContentPlacement from '~/components/content/PublicContentPlacement.vue';
import SubmissionLogin from '~/components/submission/Login.vue';
import FormDisclosure from '~/components/submission/FormDisclosure.vue';
import DeviceSave from '~/components/submission/DeviceSave.vue';
import DeviceSaveReturn from '~/components/submission/DeviceSaveReturn.vue';
import ProfileConsent from '../../../forms/ProfileConsent.vue';
import DeliveryRouteChoice from '~/components/DeliveryRouteChoice.vue';
import {
    publicFormPath,
    publicFormStatusPath,
    publicHomePath,
    publicLoginPath,
    publicWorkspaceFromRoute
} from '~/utils/public-form-path';
import {
    FORM_FIELD_ANCHOR_PREFIX,
    PRIVACY_CONSENT_ANCHOR_ID,
    SUBMISSION_IDENTITY_ANCHOR_ID
} from '~/composables/useFormSubmission';
import FormErrorSummary from '~/components/form/ErrorSummary.vue';
import { useFormDeviceSave } from '~/composables/useFormDeviceSave';
import { useLeaveConfirmation } from '~/composables/useLeaveConfirmation';
import { deviceSaveableFields, FORM_DEVICE_SAVE_DAYS, isFormDeclaration } from '~/utils/form-device-save';
import { focusFormTarget } from '~/utils/form-focus';
import {
    getLocalizedFormFieldLabel,
    getLocalizedFormFieldLabelLang,
    getLocalizedFormSchemaDescription,
    getLocalizedFormSchemaDescriptionLang,
    getLocalizedFormSchemaTitle,
    getLocalizedFormSchemaTitleLang,
    parseStoredFormSchema
} from '~/utils/form-schema';
import { localizedPrivacyPath } from '~/utils/locale-routing';
import { publicSchemaDeliveryOffer } from '~/utils/delivery-offer';
import { copyFormValueOrigins, formFieldWasEdited, markFormFieldEdited } from '~/utils/form-value-origin';
import {
    clearFormLoginDraft,
    FORM_LOGIN_DRAFT_QUERY,
    formLoginDraftFields,
    saveFormLoginDraft,
    scheduleFormLoginDraftExpiry,
    takeFormLoginDraft
} from '~/utils/form-login-draft';

definePageMeta({
    layout: false
});

interface PublicDocumentItem {
    id: string
    attributes: {
        title: string
        langcode?: string
        description?: {
            processed?: string
        }
        file?: {
            filename?: string
            mimeType?: string
            size?: number
            url?: string
        }
    }
}

interface PublicContentSectionItem {
    id: string
    attributes: {
        title: string
        langcode?: string
        body?: {
            processed?: string
        }
        placement?: string
    }
}

interface PublicDocumentResponse {
    data?: PublicDocumentItem[]
}

interface PublicContentSectionResponse {
    data?: PublicContentSectionItem[]
}

type PublicContentPlacement = 'form_intro' | 'form_downloads' | 'form_sidebar' | 'submission_success';
type PublicSectionPlacement = Exclude<PublicContentPlacement, 'form_downloads'>;

const { t, locale } = useI18n();
const route = useRoute();
const singleJurisdiction = useSingleJurisdiction();
const router = useRouter();
const schemaId = route.params.id as string;
const routePublicWorkspace = computed(() => publicWorkspaceFromRoute(route, singleJurisdiction));
const attachmentUploadActive = ref(false);
const publicSections = ref<Record<PublicContentPlacement, PublicContentSectionItem[]>>(emptyContentMap<PublicContentSectionItem>());
const publicDocuments = ref<Record<PublicContentPlacement, PublicDocumentItem[]>>(emptyContentMap<PublicDocumentItem>());
const publicContentLoading = ref(false);
/** Placements whose notes or leaflets call failed; each call stands on its own. */
const failedSections = ref(new Set<PublicContentPlacement>());
const failedDocuments = ref(new Set<PublicContentPlacement>());
let publicContentRequestId = 0;

const routeJurisdictionSlug = routePublicWorkspace.value.jurisdictionSlug ?? undefined;
const routeOrganisationSlug = routePublicWorkspace.value.organisationSlug ?? undefined;
const schemaQuery = computed(() => {
    const query: Record<string, string> = {};
    if (routeJurisdictionSlug) query.jurisdiction = routeJurisdictionSlug;
    if (routeOrganisationSlug) query.organisation = routeOrganisationSlug;
    return query;
});

// Embed mode detection and theme handling
const { isEmbed, applyTheme, cleanupTheme } = useEmbed();

onMounted(() => {
    applyTheme();
});

onBeforeUnmount(() => {
    cleanupTheme();
});

// Load schema via server proxy (avoids CORS)
const { data: rawResponse, status, error: fetchError, refresh: refreshSchema } = await useFetch<{
    data: {
        id: string
        attributes: {
            label: string
            field_description?: { value: string } | string
            field_schema: { value: string } | string
            field_workflow_status?: string
            field_jurisdiction_slug?: string | null
            field_organisation_slug?: string | null
            field_public_path?: string
            /** Where each upload field's file goes for the pre-check, by field id. */
            field_attachment_analysis_disclosures?: Record<string, PublicAttachmentAnalysisDisclosure>
            /** Delivery offer; read through publicSchemaDeliveryOffer(). */
            deliveryOffer?: unknown
            profileConsentOffers?: ProfileConsentOffers | null
        }
    }
}>(`/api/schema/${schemaId}`, {
    key: `form-schema-${schemaId}-${routeJurisdictionSlug || 'global'}-${routeOrganisationSlug || 'none'}`,
    query: schemaQuery
});

/**
 * Why the form is not shown, when it is not "not found": the UI's own request limit (429) or another failure. Only a
 * 404 (or an answer without a schema) says the form does not exist; the other two offer "Erneut versuchen".
 */
const schemaFailure = computed<'rateLimited' | 'failed' | null>(() => {
    if (!fetchError.value || fetchError.value.statusCode === 404) return null;
    return fetchError.value.statusCode === 429 ? 'rateLimited' : 'failed';
});

const schemaPublicPath = computed(() => {
    const attrs = rawResponse.value?.data.attributes;
    if (!attrs) return '';
    return publicFormPath({
        singleJurisdiction,
        path: attrs.field_public_path,
        id: schemaId,
        jurisdictionSlug: attrs.field_jurisdiction_slug,
        organisationSlug: attrs.field_organisation_slug
    });
});

const formWorkspace = computed(() => {
    const attrs = rawResponse.value?.data.attributes;
    return {
        singleJurisdiction,
        jurisdictionSlug: attrs?.field_jurisdiction_slug || routePublicWorkspace.value.jurisdictionSlug,
        organisationSlug: attrs?.field_organisation_slug || routePublicWorkspace.value.organisationSlug
    };
});
const consentOffers = computed(() => rawResponse.value?.data.attributes.profileConsentOffers ?? null);
const deliveryOffer = computed(() => publicSchemaDeliveryOffer(rawResponse.value?.data.attributes));
const attachmentAnalysisDisclosures = computed<Record<string, PublicAttachmentAnalysisDisclosure>>(() =>
    rawResponse.value?.data.attributes.field_attachment_analysis_disclosures ?? {}
);
const homePath = computed(() => publicHomePath(formWorkspace.value));
const privacyPath = computed(() => localizedPrivacyPath(locale.value, formWorkspace.value));

const schema = computed<FormSchema | null>(() => {
    if (!rawResponse.value?.data) return null;

    const attrs = rawResponse.value.data.attributes;
    try {
        const fieldValue = typeof attrs.field_schema === 'string'
            ? attrs.field_schema
            : attrs.field_schema?.value;

        if (!fieldValue) return null;

        // keepPublishedPatterns: the page checks a custom pattern of the projection like Drupal.
        return parseStoredFormSchema(fieldValue, rawResponse.value.data.id, { requireCurrencyMetadata: true, keepPublishedPatterns: true });
    } catch (e) {
        console.error('[form] Failed to parse schema:', e);
        return null;
    }
});

const localizedSchemaTitle = computed(() => schema.value
    ? getLocalizedFormSchemaTitle(schema.value, locale.value)
    : t('common.forms')
);
const localizedSchemaTitleLang = computed(() => schema.value
    ? getLocalizedFormSchemaTitleLang(schema.value, locale.value)
    : undefined
);
const localizedSchemaDescription = computed(() => schema.value
    ? getLocalizedFormSchemaDescription(schema.value, locale.value)
    : undefined
);
const localizedSchemaDescriptionLang = computed(() => schema.value
    ? getLocalizedFormSchemaDescriptionLang(schema.value, locale.value)
    : undefined
);

const publicSectionPlacements: PublicSectionPlacement[] = ['form_intro', 'form_sidebar', 'submission_success'];
const publicDocumentPlacements: PublicContentPlacement[] = ['form_intro', 'form_downloads', 'form_sidebar', 'submission_success'];

function emptyContentMap<T>(): Record<PublicContentPlacement, T[]> {
    return {
        form_intro: [],
        form_downloads: [],
        form_sidebar: [],
        submission_success: []
    };
}

function publicContentQuery(placement: PublicContentPlacement) {
    const workspace = formWorkspace.value;
    return {
        lang: locale.value,
        form: schemaId,
        placement,
        ...(workspace.organisationSlug ? { organisation: workspace.organisationSlug } : {})
    };
}

async function fetchPublicSections(placement: PublicSectionPlacement): Promise<PublicContentSectionItem[]> {
    const workspace = formWorkspace.value;
    const response = await $fetch<PublicContentSectionResponse>(
        `/api/jurisdictions/${workspace.jurisdictionSlug}/sections`,
        { query: publicContentQuery(placement), retryStatusCodes: PUBLIC_CONTENT_RETRY_STATUS_CODES }
    );
    return response.data || [];
}

async function fetchPublicDocuments(placement: PublicContentPlacement): Promise<PublicDocumentItem[]> {
    const workspace = formWorkspace.value;
    const response = await $fetch<PublicDocumentResponse>(
        `/api/jurisdictions/${workspace.jurisdictionSlug}/documents`,
        { query: publicContentQuery(placement), retryStatusCodes: PUBLIC_CONTENT_RETRY_STATUS_CODES }
    );
    return (response.data || []).filter(item => Boolean(item.attributes.file?.url));
}

async function loadPublicContent() {
    const workspace = formWorkspace.value;
    const requestId = ++publicContentRequestId;
    publicSections.value = emptyContentMap();
    publicDocuments.value = emptyContentMap();
    failedSections.value = new Set();
    failedDocuments.value = new Set();
    if (!workspace.jurisdictionSlug || !schema.value) {
        publicContentLoading.value = false;
        return;
    }

    publicContentLoading.value = true;
    // Each call settles on its own: what loaded is shown, a refused call empties only its own place.
    const [sectionResults, documentResults] = await Promise.all([
        Promise.allSettled(publicSectionPlacements.map(fetchPublicSections)),
        Promise.allSettled(publicDocumentPlacements.map(fetchPublicDocuments))
    ]);
    if (requestId !== publicContentRequestId) return;
    const sections = emptyContentMap<PublicContentSectionItem>();
    const documents = emptyContentMap<PublicDocumentItem>();
    const sectionsFailed = new Set<PublicContentPlacement>();
    const documentsFailed = new Set<PublicContentPlacement>();
    sectionResults.forEach((result, index) => {
        const placement = publicSectionPlacements[index]!;
        if (result.status === 'fulfilled') sections[placement] = result.value;
        else sectionsFailed.add(placement);
    });
    documentResults.forEach((result, index) => {
        const placement = publicDocumentPlacements[index]!;
        if (result.status === 'fulfilled') documents[placement] = result.value;
        else documentsFailed.add(placement);
    });
    publicSections.value = sections;
    publicDocuments.value = documents;
    failedSections.value = sectionsFailed;
    failedDocuments.value = documentsFailed;
    publicContentLoading.value = false;
}

watch([schema, formWorkspace, locale], loadPublicContent, { immediate: true });

const introSections = computed(() => publicSections.value.form_intro);
const sidebarSections = computed(() => publicSections.value.form_sidebar);
const sidebarDocuments = computed(() => [...new Map([
    ...publicDocuments.value.form_intro,
    ...publicDocuments.value.form_downloads,
    ...publicDocuments.value.form_sidebar
].map(document => [document.id, document])).values()]);
const successSections = computed(() => publicSections.value.submission_success);
// A box says "konnte nicht geladen werden" only when every call that fills it failed.
const introContentError = computed(() => failedSections.value.has('form_intro'));
const sidebarSectionError = computed(() => !introContentError.value && failedSections.value.has('form_sidebar'));
const sidebarDocumentsError = computed(() => !introContentError.value && !sidebarSectionError.value
  && (['form_intro', 'form_downloads', 'form_sidebar'] as const).every(placement => failedDocuments.value.has(placement)));
const successContentError = computed(() => failedSections.value.has('submission_success') && failedDocuments.value.has('submission_success'));
const successDocuments = computed(() => publicDocuments.value.submission_success);
const staffSessionActive = ref(false);

// Form state, validation and native submit live in the shared composable so
// the self-fill slideover submits through the exact same pipeline.
const {
    formData,
    isSubmitting,
    submitError,
    fieldErrors,
    liveMessage,
    onNumberEdit,
    identityData,
    identityErrors,
    identityRequirements,
    submitBlockedByAuth,
    privacyConsent,
    profileConsent,
    bankConsent,
    profileConsentText,
    bankConsentText,
    deliveryRoute,
    deliveryRoutes,
    deliveryChoiceVisible,
    applicationResult,
    validationSummary,
    privacyConsentError,
    hasEnteredValues,
    hasEnteredValue,
    isProfilePrefill,
    enteredIdentity,
    isStaffSession,
    isFieldVisible,
    emailConfirmationAhead,
    formLength,
    revalidateOnLeave,
    onSubmit
} = useFormSubmission({ schema, schemaId, workspace: formWorkspace, consentOffers, deliveryOffer });

// Error summary: names every missing entry, links to it and takes the
// focus after a failed submit, so the citizen starts where they can act.
const errorSummaryRef = ref<InstanceType<typeof FormErrorSummary> | null>(null);
async function submitForm(): Promise<void> {
    await onSubmit();
    if (validationSummary.value.length === 0) return;
    await nextTick();
    errorSummaryRef.value?.focus();
}

// Length of the form before typing, counted from the schema.
const formLengthText = computed(() => {
    const length = formLength.value;
    if (length.sections === 0) return '';
    const summary = t('form.length.summary', {
        sections: t('form.length.sections', { count: length.sections }, length.sections),
        requiredFields: t(
            length.hasConditionalFields ? 'form.length.requiredFieldsAtLeast' : 'form.length.requiredFields',
            { count: length.requiredFields },
            length.requiredFields
        )
    });
    return length.hasConditionalFields ? `${summary} ${t('form.length.conditional')}` : summary;
});

// "Auf diesem Gerät speichern": only on the citizen's own page and only after a press of the button.
const deviceSave = useFormDeviceSave({
    schema,
    schemaId,
    formData,
    identityData,
    enabled: () => !isEmbed.value && !isStaffSession.value && !applicationResult.value,
    isKept: fieldId => isFieldVisible(fieldId) && !isProfilePrefill(fieldId),
    enteredIdentity
});
const { enabled: deviceSaveEnabled, active: deviceSaveActive, failed: deviceSaveFailed, found: deviceSaveFound, savedUntil: deviceSavedUntil } = deviceSave;
const schemaFields = computed(() => schema.value?.sections.flatMap(section => section.fields) ?? []);
const formHasFiles = computed(() => schemaFields.value.some(field => field.type === 'file'));
const saveableFields = computed(() => schema.value ? deviceSaveableFields(schema.value) : new Map<string, FormField>());
/** Fields the citizen sees now whose answers never stay on the device. The form asks for a declaration anyway. */
const omittedFields = computed(() => schemaFields.value.filter(field =>
    !isFormDeclaration(field) && !saveableFields.value.has(field.id) && isFieldVisible(field.id)
));
/** Whether a copy on this device would hold any of what the citizen entered. */
const hasSaveableEntries = computed(() => {
    const { fullName, email } = enteredIdentity();
    return Boolean(fullName || email) || [...saveableFields.value.values()].some(field => isFieldVisible(field.id) && hasEnteredValue(field));
});
/** Whether leaving the page loses something, also with a copy on this device. */
const losesEntries = computed(() => deviceSaveActive.value && !deviceSaveFailed.value
    ? !applicationResult.value && omittedFields.value.some(hasEnteredValue)
    : hasEnteredValues.value
);

// Confirm what the citizen would lose when leaving or signing in.
type LeaveKind = 'attachments' | 'login' | 'leave' | 'leaveSave' | 'leavePartly' | 'logout' | 'logoutSaved';
const leaveDialogOpen = ref(false);
const leaveDialogKind = ref<LeaveKind>('leave');
let resolveLeave: ((leave: boolean) => void) | null = null;

/** What the citizen has entered and a copy on this device leaves out. */
const leaveOmittedFields = computed(() => leaveDialogKind.value === 'leaveSave' || leaveDialogKind.value === 'leavePartly'
    ? omittedFields.value.filter(hasEnteredValue)
    : []
);

function askToLeave(kind: LeaveKind): Promise<boolean> {
    resolveLeave?.(false);
    leaveDialogKind.value = kind;
    leaveSaveFailed.value = false;
    leaveDialogOpen.value = true;
    return new Promise((resolve) => {
        resolveLeave = resolve;
    });
}

function answerLeave(leave: boolean): void {
    const resolve = resolveLeave;
    resolveLeave = null;
    leaveDialogOpen.value = false;
    resolve?.(leave);
}

watch(leaveDialogOpen, (open) => {
    if (!open && resolveLeave) answerLeave(false);
});

/** "Speichern und verlassen": the page is left only once the browser has kept the entries. */
const leaveSaveFailed = ref(false);
async function saveAndLeave(): Promise<void> {
    leaveSaveFailed.value = false;
    await nextTick();
    if (deviceSave.start()) answerLeave(true);
    else leaveSaveFailed.value = true;
}

const restoredAttachmentFields = ref<string[]>([]);
// Keys and fields instead of texts, so the notice follows a change of language.
const restoredMessages = ref<string[]>([]);
const restoredStatus = ref<HTMLElement | null>(null);
const loginDraftError = ref('');
const loginDraftAlert = ref<HTMLElement | null>(null);
const draftScope = computed(() => ({ schemaId, ...formWorkspace.value }));
const loginPath = computed(() => publicLoginPath(formWorkspace.value));
const preparedReturn = ref<string | null>(null);
let preparingLogin = false;

async function prepareLoginReturn(): Promise<string | null> {
    const formSchema = schema.value;
    if (!formSchema || preparingLogin || isSubmitting.value) return null;
    if (attachmentUploadActive.value) {
        await showLoginDraftError('form.fileUploadInProgress');
        return null;
    }

    preparingLogin = true;
    loginDraftError.value = '';
    try {
        // What the profile filled in belongs to the current session; the next one brings its own.
        const entered = copyFormValueOrigins(formData.value, Object.fromEntries(
            Object.entries(formData.value).filter(([fieldId]) => !isProfilePrefill(fieldId))
        ));
        const fields = formLoginDraftFields(formSchema, entered);
        const hasAttachments = fields.attachmentFieldIds.length > 0;
        if (hasAttachments && !(await askToLeave('attachments'))) return null;

        const { [FORM_LOGIN_DRAFT_QUERY]: _draft, sso_error: _ssoError, ...query } = route.query;
        const path = schemaPublicPath.value || route.path;
        const target = { path, query, hash: route.hash };
        const { fullName, email } = identityData.value;
        if (hasAttachments || Object.keys(fields.values).length > 0 || fullName || email || deviceSaveActive.value) {
            const id = saveFormLoginDraft(draftScope.value, formSchema, {
                values: entered,
                identity: enteredIdentity(),
                deliveryRoute: deliveryRoute.value,
                savedOnDevice: deviceSaveActive.value
            }, router.resolve(target).fullPath);
            if (!id) {
                if (!(await askToLeave('login'))) return null;
                clearFormLoginDraft();
            } else {
                // Also use the return address for the browser's Back action during sign-in.
                target.query = { ...query, [FORM_LOGIN_DRAFT_QUERY]: id };
                const failure = await router.replace({ query: target.query, hash: route.hash });
                if (failure) {
                    clearFormLoginDraft();
                    return null;
                }
            }
        }
        preparedReturn.value = router.resolve(target).fullPath;
        return preparedReturn.value;
    } finally {
        preparingLogin = false;
    }
}

async function showRestored(...messages: string[]): Promise<void> {
    restoredMessages.value = messages;
    await nextTick();
    restoredStatus.value?.focus();
}

function restoreEntries(entered: Record<string, unknown>, identity: { fullName: string, email: string }): void {
    const values = copyFormValueOrigins(formData.value, { ...formData.value, ...entered });
    for (const fieldId of Object.keys(entered)) markFormFieldEdited(values, fieldId);
    formData.value = values;
    identityData.value = identity;
    privacyConsent.value = false;
    profileConsent.value = false;
}

/** Fields to look at again after "Weitermachen"; from the form, so the saved copy need not tell what was answered. */
const reenterFields = ref<FormField[]>([]);

async function resumeDeviceSave(): Promise<void> {
    const entry = deviceSave.resume();
    if (!entry) return;
    // What the citizen has typed on this visit is newer.
    restoreEntries(
        Object.fromEntries(Object.entries(entry.values).filter(([id]) => !formFieldWasEdited(formData.value, id))),
        {
            fullName: enteredIdentity().fullName || entry.identity.fullName || identityData.value.fullName,
            email: enteredIdentity().email || entry.identity.email || identityData.value.email
        }
    );
    reenterFields.value = omittedFields.value.filter(field => !hasEnteredValue(field));
    await showRestored('form.deviceSave.restored', ...(entry.formChanged ? ['form.deviceSave.formChanged'] : []));
}

function startDeviceSave(): void {
    restoredMessages.value = [];
    deviceSave.start();
}

/** The notices of the return speak of saved entries, so they end with them. */
function removeDeviceSave(): void {
    deviceSave.remove();
    restoredMessages.value = [];
    reenterFields.value = [];
}

async function discardDeviceSave(): Promise<void> {
    removeDeviceSave();
    await showRestored('form.deviceSave.discarded');
}

async function showLoginDraftError(key: string): Promise<void> {
    loginDraftError.value = t(key);
    await nextTick();
    loginDraftAlert.value?.focus();
}

async function startEmailLogin(): Promise<void> {
    const redirect = await prepareLoginReturn();
    if (redirect) await navigateTo({ path: loginPath.value, query: { redirect } });
}

const loginCard = ref<InstanceType<typeof SubmissionLogin> | null>(null);

function requestLogin(): void {
    void loginCard.value?.openAndFocus();
}

const pageMounted = ref(false);
onMounted(() => {
    scheduleFormLoginDraftExpiry();
    pageMounted.value = true;
});
let handledReturn = false;
watch([pageMounted, schema], async ([mounted, formSchema]) => {
    if (!mounted || !formSchema || handledReturn) return;
    handledReturn = true;
    const { [FORM_LOGIN_DRAFT_QUERY]: id, ...query } = route.query;
    const canonicalPath = schemaPublicPath.value;
    if (canonicalPath && canonicalPath !== route.path) {
        await navigateTo({ path: canonicalPath, query: route.query, hash: route.hash }, { replace: true });
        return;
    }
    const draft = typeof id === 'string' ? takeFormLoginDraft(id, draftScope.value, formSchema) : null;
    if (draft) {
        restoreEntries(draft.values, {
            fullName: draft.identity.fullName || identityData.value.fullName,
            email: draft.identity.email || identityData.value.email
        });
        if (draft.deliveryRoute) deliveryRoute.value = draft.deliveryRoute;
        restoredAttachmentFields.value = draft.attachmentFieldIds;
        if (Object.keys(draft.values).length > 0 || draft.identity.fullName || draft.identity.email) {
            await showRestored('form.loginDraft.restored');
        }
    }
    deviceSave.look(draft?.savedOnDevice);
    if (id !== undefined) {
        // The identity component has already picked up the one-time SSO error.
        delete query.sso_error;
        await navigateTo({ path: route.path, query, hash: route.hash }, { replace: true });
    }
}, { flush: 'post' });

// "Abmelden" and the demo persona switch in the header ask here before the
// session ends; the navigation that follows a yes passes the guard.
const leaveConfirmation = useLeaveConfirmation();
leaveConfirmation.register(() => {
    deviceSave.recheck();
    // Signing out removes the copy on this device as well.
    if (deviceSaveEnabled.value && (deviceSaveActive.value || deviceSaveFound.value)) return askToLeave('logoutSaved');
    return hasEnteredValues.value ? askToLeave('logout') : true;
});

onBeforeRouteLeave((to) => {
    deviceSave.flush();
    if (!losesEntries.value || leaveConfirmation.alreadyConfirmed()) return true;
    if (preparedReturn.value && to.path === loginPath.value && to.query?.redirect === preparedReturn.value) return true;
    if (deviceSaveActive.value && !deviceSaveFailed.value) return askToLeave('leavePartly');
    return askToLeave(deviceSave.canStart.value && hasSaveableEntries.value ? 'leaveSave' : 'leave');
});

// Reloading or closing the tab loses the entries too; only the browser can ask then.
// A prepared sign-in has saved them already.
useUnsavedChangesGuard(computed(() => losesEntries.value && !preparedReturn.value), { routes: false });
watch([formData, identityData], () => {
    preparedReturn.value = null;
}, { deep: true });

// Status tracking URL for the confirmation page
const statusUrl = computed(() => {
    if (!applicationResult.value) return '';
    return publicFormStatusPath({
        id: schemaId,
        path: schemaPublicPath.value,
        statusToken: applicationResult.value.statusToken
    });
});
const emailConfirmationRequired = computed(() => applicationResult.value?.confirmation?.required === true);
const successHeading = ref<HTMLHeadingElement | null>(null);

// Keep the existing acknowledgement for backends that predate the saved receipt.
const submittedAt = ref<Date | null>(null);
watch(applicationResult, (result) => {
    if (result) {
        clearFormLoginDraft();
        deviceSave.recheck();
    }
    submittedAt.value = result && !result.receipt ? new Date() : null;
});
watch(successHeading, heading => heading?.focus(), { flush: 'post' });
const submittedAtText = computed(() => submittedAt.value
    ? new Intl.DateTimeFormat(locale.value, { dateStyle: 'long', timeStyle: 'short' }).format(submittedAt.value)
    : ''
);

const referenceCopied = ref(false);
const copyFeedback = ref('');
let copyFeedbackTimer: ReturnType<typeof setTimeout> | null = null;

async function copyReference(): Promise<void> {
    const reference = applicationResult.value?.referenceNumber;
    if (!reference) return;
    try {
        await navigator.clipboard.writeText(reference);
        referenceCopied.value = true;
        copyFeedback.value = t('form.referenceCopied');
    } catch {
        referenceCopied.value = false;
        copyFeedback.value = t('form.referenceCopyFailed');
    }
    if (copyFeedbackTimer) clearTimeout(copyFeedbackTimer);
    copyFeedbackTimer = setTimeout(() => {
        referenceCopied.value = false;
    }, 3000);
}

function printLegacyReceipt(): void {
    window.print();
}

onBeforeUnmount(() => {
    if (copyFeedbackTimer) clearTimeout(copyFeedbackTimer);
});

// Page title
useHead({
    title: localizedSchemaTitle
});
</script>

<template>
  <CitizenPage
    :container="false"
    :back-to="false"
    :embed="isEmbed"
    :start-form-login="schema && !applicationResult ? startEmailLogin : undefined"
    main-id="public-form-main"
    :main-label="localizedSchemaTitle"
    :busy="status === 'pending'"
    :class="{
      'pb-12': !isEmbed,
      'embed-mode': isEmbed,
    }"
  >
    <!-- The embed mode hides the shared header and footer to fit the host page. -->
    <div class="public-form-main">
      <!-- Loading skeleton -->
      <div
        v-if="status === 'pending'"
        class="max-w-3xl mx-auto p-8"
      >
        <USkeleton class="h-8 w-2/3 mb-4" />
        <USkeleton class="h-4 w-full mb-8" />
        <div
          v-for="i in 3"
          :key="i"
          class="mb-8"
        >
          <USkeleton class="h-6 w-1/3 mb-4" />
          <div class="space-y-4">
            <USkeleton
              v-for="j in 3"
              :key="j"
              class="h-10 w-full"
            />
          </div>
        </div>
      </div>

      <!-- Error: too many requests or another failure; the person can try again -->
      <div
        v-else-if="schemaFailure"
        class="max-w-lg mx-auto p-8 mt-12 text-center"
        data-testid="form-load-failure"
      >
        <UIcon
          :name="schemaFailure === 'rateLimited' ? 'i-lucide-clock' : 'i-lucide-cloud-off'"
          class="text-5xl mb-4 block mx-auto text-(--ui-text-muted)"
        />
        <h1 class="text-xl font-semibold mb-2">
          {{ t(schemaFailure === 'rateLimited' ? 'form.schemaRateLimited' : 'form.schemaLoadFailed') }}
        </h1>
        <p class="text-(--ui-text-muted) mb-6">
          {{ t(schemaFailure === 'rateLimited' ? 'form.schemaRateLimitedDescription' : 'form.schemaLoadFailedDescription') }}
        </p>
        <UButton
          variant="soft"
          icon="i-lucide-refresh-cw"
          @click="refreshSchema()"
        >
          {{ t('common.retry') }}
        </UButton>
      </div>

      <!-- Error: schema not found -->
      <div
        v-else-if="fetchError || !schema"
        class="max-w-lg mx-auto p-8 mt-12 text-center"
      >
        <UIcon
          name="i-lucide-file-x"
          class="text-5xl mb-4 block mx-auto text-(--ui-text-muted)"
        />
        <h1 class="text-xl font-semibold mb-2">
          {{ t('form.formNotFound') }}
        </h1>
        <p class="text-(--ui-text-muted) mb-6">
          {{ t('form.formNotFoundDescription') }}
        </p>
        <UButton
          v-if="!isEmbed"
          :to="homePath"
          variant="soft"
          icon="i-lucide-arrow-left"
        >
          {{ t('common.backToHome') }}
        </UButton>
      </div>

      <!-- Application confirmation -->
      <div
        v-else-if="applicationResult"
        class="max-w-lg mx-auto px-4 py-2 sm:px-8 print:max-w-none print:p-0"
      >
        <UCard>
          <div class="text-center">
            <PendingSubmissionNotice
              v-if="emailConfirmationRequired"
              heading="h1"
              :reference-number="applicationResult.referenceNumber"
              :recipient-email="applicationResult.confirmation?.recipientEmail"
              class="mb-2"
            />
            <div
              role="status"
              aria-live="polite"
              aria-atomic="true"
            >
              <template v-if="!emailConfirmationRequired">
                <div class="w-16 h-16 mx-auto mb-4 rounded-full bg-(--ui-color-primary-50) dark:bg-(--ui-color-primary-950) flex items-center justify-center print:hidden">
                  <UIcon
                    name="i-lucide-check-circle"
                    class="text-3xl text-(--ui-primary)"
                  />
                </div>

                <h1
                  ref="successHeading"
                  tabindex="-1"
                  class="-ms-2.5 mb-2 border-s-2 border-transparent ps-2 text-xl font-semibold outline-none focus-visible:border-primary"
                >
                  {{ t('form.successTitle') }}
                </h1>

                <p class="text-(--ui-text-muted) mb-6 [overflow-wrap:anywhere]">
                  {{ t('form.successDescription') }}
                </p>
              </template>

              <div
                v-if="!applicationResult.receipt"
                class="bg-(--ui-bg-elevated) rounded-lg p-4 mb-3"
              >
                <p class="text-sm text-default mb-1">
                  {{ t('form.referenceNumber') }}
                </p>
                <p class="text-2xl font-bold font-mono tracking-normal sm:tracking-wide break-words [overflow-wrap:anywhere]">
                  {{ applicationResult.referenceNumber }}
                </p>
              </div>
            </div>

            <SubmissionReceipt
              v-if="applicationResult.receipt"
              :receipt="applicationResult.receipt"
              :pending="emailConfirmationRequired"
              class="mb-4"
            />
            <dl
              v-else
              class="mb-4 space-y-1 text-sm text-(--ui-text-muted)"
              data-testid="submission-receipt"
            >
              <div>
                <dt class="inline">
                  {{ t('form.receipt.form') }}:
                </dt>
                <dd
                  class="inline text-(--ui-text) [overflow-wrap:anywhere]"
                  :lang="localizedSchemaTitleLang"
                >
                  {{ localizedSchemaTitle }}
                </dd>
              </div>
              <div v-if="submittedAtText">
                <dt class="inline">
                  {{ t(emailConfirmationRequired ? 'form.receipt.savedAt' : 'form.receipt.submittedAt') }}:
                </dt>
                <dd class="inline text-(--ui-text)">
                  {{ submittedAtText }}
                </dd>
              </div>
            </dl>

            <div class="mb-6 flex flex-wrap justify-center gap-2 print:hidden">
              <UButton
                color="neutral"
                variant="outline"
                :icon="referenceCopied ? 'i-lucide-check' : 'i-lucide-copy'"
                data-testid="copy-reference"
                @click="copyReference"
              >
                {{ t('form.copyReference') }}
              </UButton>
              <UButton
                v-if="!emailConfirmationRequired && !applicationResult.receipt"
                color="neutral"
                variant="outline"
                icon="i-lucide-printer"
                data-testid="print-receipt"
                @click="printLegacyReceipt"
              >
                {{ t('form.printReceipt') }}
              </UButton>
            </div>
            <p
              class="-mt-4 mb-6 min-h-5 text-sm text-(--ui-text-muted) print:hidden"
              aria-live="polite"
              data-testid="copy-reference-feedback"
            >
              {{ copyFeedback }}
            </p>

            <!-- Status tracking link -->
            <div
              v-if="!emailConfirmationRequired"
              class="mb-6 print:hidden"
            >
              <UButton
                :to="statusUrl"
                variant="soft"
                icon="i-lucide-external-link"
                class="text-default"
              >
                {{ t('form.trackStatus') }}
              </UButton>
              <p class="text-xs text-(--ui-text-muted) mt-1">
                {{ t('form.trackStatusHint') }}
              </p>
            </div>

            <p
              v-if="!applicationResult.receipt"
              class="text-sm text-(--ui-text-muted)"
            >
              {{ t(emailConfirmationRequired ? 'form.emailConfirmationReferenceHint' : 'form.noteReferenceNumber') }}
            </p>

            <PublicContentPlacement
              v-if="!emailConfirmationRequired"
              class="mt-6 text-left"
              :title="t('form.publicSuccessContentTitle')"
              :description="t('form.publicSuccessContentDescription')"
              icon="i-lucide-clipboard-check"
              :sections="successSections"
              :documents="successDocuments"
              :loading="publicContentLoading"
              :error="successContentError"
            />

            <!-- Back to home (not in embed mode) -->
            <UButton
              v-if="!isEmbed"
              :to="homePath"
              color="neutral"
              variant="soft"
              icon="i-lucide-arrow-left"
              class="mt-6 print:hidden"
            >
              {{ t('common.backToHome') }}
            </UButton>
          </div>
        </UCard>
      </div>

      <!-- Form -->
      <div v-else>
        <header class="mx-auto max-w-6xl px-4 pt-8 sm:px-6 lg:px-8">
          <h1
            class="text-3xl font-semibold tracking-tight text-(--ui-text-highlighted)"
            :lang="localizedSchemaTitleLang"
          >
            {{ localizedSchemaTitle }}
          </h1>
        </header>

        <div
          v-if="staffSessionActive"
          class="mx-auto max-w-6xl px-4 pt-6 sm:px-6 lg:px-8"
        >
          <UAlert
            color="info"
            icon="i-lucide-info"
            :title="t('form.identityStaffSession')"
            class="w-full"
          />
        </div>

        <div
          class="mx-auto grid w-full max-w-6xl grid-cols-1 items-start gap-6 px-4 sm:px-6 lg:grid-cols-[minmax(0,1fr)_20rem]"
          @focusout="revalidateOnLeave"
        >
          <aside
            role="region"
            tabindex="0"
            :aria-label="t('form.sidebar.region')"
            class="min-w-0 space-y-3 pb-3 lg:sticky lg:col-start-2 lg:row-start-1 lg:overflow-y-auto lg:pt-1 lg:pr-1"
            :class="isEmbed ? 'lg:top-0 lg:max-h-dvh' : 'lg:top-(--ui-header-height) lg:max-h-[calc(100dvh-var(--ui-header-height))]'"
          >
            <SubmissionLogin
              v-if="identityRequirements.authMode !== 'anonymous'"
              ref="loginCard"
              :requirements="identityRequirements"
              :workspace="formWorkspace"
              :prepare-login-return="prepareLoginReturn"
              hide-staff-notice
              sidebar
              @staff-session-change="staffSessionActive = $event"
            />

            <DeviceSave
              v-if="deviceSaveEnabled && !deviceSaveFound"
              :active="deviceSaveActive"
              :failed="deviceSaveFailed"
              :saved-until="deviceSavedUntil"
              :omits-files="formHasFiles"
              :omitted-fields="omittedFields.filter(field => field.type !== 'file')"
              @start="startDeviceSave"
              @remove="removeDeviceSave"
            />

            <FormDisclosure :label="t('form.publicSidebarDisclosureLabel')">
              <div class="min-w-0 space-y-4 border-t border-default pt-4 text-sm break-words text-muted">
                <section
                  v-if="localizedSchemaDescription"
                  class="space-y-1"
                >
                  <h2 class="font-semibold text-highlighted">
                    {{ t('form.sidebar.description') }}
                  </h2>
                  <p
                    class="leading-relaxed"
                    :lang="localizedSchemaDescriptionLang"
                  >
                    {{ localizedSchemaDescription }}
                  </p>
                </section>
                <section
                  v-if="formLengthText"
                  class="space-y-1"
                >
                  <h2 class="font-semibold text-highlighted">
                    {{ t('form.sidebar.length') }}
                  </h2>
                  <p data-testid="form-length">
                    {{ formLengthText }}
                  </p>
                </section>
                <PublicContentPlacement
                  :title="t('form.publicIntroContentTitle')"
                  :description="t('form.publicIntroContentDescription')"
                  :sections="introSections"
                  :loading="publicContentLoading"
                  :error="introContentError"
                  plain
                />
                <PublicContentPlacement
                  :title="t('form.publicSidebarContentTitle')"
                  :sections="sidebarSections"
                  :error="sidebarSectionError"
                  plain
                />
                <PublicContentPlacement
                  :title="t('form.sidebar.documents')"
                  :documents="sidebarDocuments"
                  :error="sidebarDocumentsError"
                  plain
                />
              </div>
            </FormDisclosure>
          </aside>

          <FormRenderer
            v-model="formData"
            class="min-w-0 lg:col-start-1 lg:row-start-1"
            :schema="schema"
            :schema-id="schemaId"
            :field-errors="fieldErrors"
            :live-message="liveMessage"
            :file-uploads-enabled="!submitBlockedByAuth"
            :request-file-upload-login="requestLogin"
            :login-draft-attachment-fields="restoredAttachmentFields"
            :jurisdiction-slug="formWorkspace.jurisdictionSlug"
            :attachment-analysis-disclosures="attachmentAnalysisDisclosures"
            :native-validation="false"
            localized-currency-input
            :field-anchor-prefix="FORM_FIELD_ANCHOR_PREFIX"
            hide-submit
            hide-title
            full-width
            flat-sections
            show-required-legend
            @number-edit="onNumberEdit"
            @attachment-upload-active="attachmentUploadActive = $event"
            @submit="submitForm"
          >
            <template #before-fields>
              <div
                ref="restoredStatus"
                role="status"
                :tabindex="restoredMessages.length ? -1 : undefined"
                :class="restoredMessages.length ? 'mb-6 rounded-md border border-default bg-elevated p-3 text-sm text-default' : 'sr-only'"
              >
                {{ restoredMessages.map(message => t(message)).join(' ') }}
              </div>
              <div
                v-if="reenterFields.length"
                class="mb-6 text-sm"
                data-testid="device-save-reenter"
              >
                <p>{{ t('form.deviceSave.reenter') }}</p>
                <ul class="mt-2 list-disc space-y-1 ps-5">
                  <li
                    v-for="field in reenterFields"
                    :key="field.id"
                  >
                    <ULink
                      :to="`#${FORM_FIELD_ANCHOR_PREFIX}${field.id}`"
                      :lang="getLocalizedFormFieldLabelLang(field, locale)"
                      class="text-default underline underline-offset-2"
                      @click.prevent="focusFormTarget(FORM_FIELD_ANCHOR_PREFIX + field.id)"
                    >
                      {{ getLocalizedFormFieldLabel(field, locale) }}
                    </ULink>
                  </li>
                </ul>
              </div>
              <DeviceSaveReturn
                v-if="deviceSaveEnabled && deviceSaveFound"
                :saved-at="deviceSaveFound.savedAt"
                class="mb-6"
                @resume="resumeDeviceSave"
                @discard="discardDeviceSave"
              />
              <div
                v-if="loginDraftError"
                ref="loginDraftAlert"
                tabindex="-1"
                class="mb-6"
              >
                <UAlert
                  role="alert"
                  color="error"
                  :title="loginDraftError"
                />
              </div>
              <SubmissionIdentity
                v-if="identityRequirements.show"
                :id="SUBMISSION_IDENTITY_ANCHOR_ID"
                v-model:identity="identityData"
                :requirements="identityRequirements"
                :errors="identityErrors"
                fields-only
                class="mb-6"
              />
            </template>

            <template #actions>
              <div class="mt-8 border-t border-(--ui-border) pt-6">
                <FormErrorSummary
                  v-if="validationSummary.length"
                  ref="errorSummaryRef"
                  :items="validationSummary"
                />

                <!-- Other submit errors -->
                <UAlert
                  v-else-if="submitError"
                  role="alert"
                  color="error"
                  icon="i-lucide-circle-x"
                  :title="submitError"
                  :close="true"
                  class="mb-4"
                  @update:open="submitError = null"
                />

                <div
                  v-if="submitBlockedByAuth"
                  class="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <UAlert
                    role="status"
                    color="warning"
                    icon="i-lucide-triangle-alert"
                    :title="t('form.identityLoginRequired')"
                    class="min-w-0 flex-1"
                  />
                  <UButton
                    v-if="identityRequirements.show"
                    type="button"
                    color="neutral"
                    variant="soft"
                    icon="i-lucide-shield-check"
                    @click="requestLogin"
                  >
                    {{ t('form.identityGoToLogin') }}
                  </UButton>
                </div>

                <!-- Required acknowledgement of the privacy notice -->
                <UFormField
                  :id="PRIVACY_CONSENT_ANCHOR_ID"
                  :error="privacyConsentError ?? undefined"
                  class="mb-5"
                >
                  <UCheckbox
                    v-model="privacyConsent"
                    name="privacyConsent"
                    required
                  >
                    <template #label>
                      <span class="text-sm text-(--ui-text-muted) leading-relaxed">
                        {{ t('form.privacyConsent') }}
                        <NuxtLink
                          :to="privacyPath"
                          target="_blank"
                          class="text-default underline hover:text-highlighted"
                          @click.stop
                        >{{ t('form.privacyPolicy') }}</NuxtLink>{{ t('form.privacyConsentSuffix') }}
                      </span>
                    </template>
                  </UCheckbox>
                </UFormField>

                <ProfileConsent
                  v-model:consent="profileConsent"
                  v-model:bank-consent="bankConsent"
                  :contact-text="profileConsentText"
                  :bank-text="bankConsentText"
                  :workspace="formWorkspace"
                  class="mb-5"
                />

                <DeliveryRouteChoice
                  v-model:route="deliveryRoute"
                  :routes="deliveryRoutes"
                  :visible="deliveryChoiceVisible"
                  :disabled="isSubmitting"
                  class="mb-5"
                />

                <p
                  v-if="emailConfirmationAhead && !submitBlockedByAuth"
                  id="email-confirmation-ahead"
                  class="mb-3 text-sm text-(--ui-text-muted) [overflow-wrap:anywhere]"
                  data-testid="email-confirmation-ahead"
                >
                  {{ emailConfirmationAhead }}
                </p>

                <UButton
                  type="submit"
                  size="lg"
                  icon="i-lucide-send"
                  :loading="isSubmitting"
                  :disabled="isSubmitting || submitBlockedByAuth || attachmentUploadActive"
                  :aria-describedby="emailConfirmationAhead && !submitBlockedByAuth ? 'email-confirmation-ahead' : undefined"
                >
                  {{ isSubmitting ? t('form.submitting') : t('form.submitApplication') }}
                </UButton>
              </div>
            </template>
          </FormRenderer>
        </div>
      </div>
    </div>

    <UModal
      v-model:open="leaveDialogOpen"
      :title="t(`form.leaveDialog.${leaveDialogKind}Title`)"
      :description="t(`form.leaveDialog.${leaveDialogKind}Description`, { days: FORM_DEVICE_SAVE_DAYS })"
      :ui="{ content: 'sm:max-w-xl', header: 'items-start', wrapper: 'min-w-0 flex-1', close: 'static shrink-0', footer: 'flex-col items-stretch *:justify-center sm:flex-row sm:flex-wrap sm:items-center sm:justify-end' }"
    >
      <template
        v-if="leaveSaveFailed || leaveOmittedFields.length"
        #body
      >
        <div class="space-y-3 text-sm">
          <UAlert
            v-if="leaveSaveFailed"
            role="alert"
            color="error"
            :title="t('form.deviceSave.failed')"
          />
          <template v-if="leaveOmittedFields.length">
            <p v-if="leaveDialogKind === 'leaveSave'">
              {{ t('form.leaveDialog.leavePartlyDescription') }}
            </p>
            <ul
              class="list-disc space-y-1 ps-5"
              data-testid="leave-dialog-omitted"
            >
              <li
                v-for="field in leaveOmittedFields"
                :key="field.id"
                :lang="getLocalizedFormFieldLabelLang(field, locale)"
              >
                {{ getLocalizedFormFieldLabel(field, locale) }}
              </li>
            </ul>
          </template>
        </div>
      </template>
      <template #footer>
        <UButton
          color="neutral"
          variant="ghost"
          data-testid="leave-dialog-stay"
          @click="answerLeave(false)"
        >
          {{ t('form.leaveDialog.stay') }}
        </UButton>
        <UButton
          :color="leaveDialogKind === 'leaveSave' ? 'neutral' : 'primary'"
          :variant="leaveDialogKind === 'leaveSave' ? 'outline' : 'solid'"
          data-testid="leave-dialog-leave"
          @click="answerLeave(true)"
        >
          {{ t(`form.leaveDialog.${leaveDialogKind}`) }}
        </UButton>
        <UButton
          v-if="leaveDialogKind === 'leaveSave'"
          data-testid="leave-dialog-save"
          @click="saveAndLeave"
        >
          {{ t('form.leaveDialog.saveAndLeave') }}
        </UButton>
      </template>
    </UModal>
  </CitizenPage>
</template>

<style scoped>
.public-form-main :deep([data-slot="placeholder"].text-dimmed) {
  color: var(--ui-text-muted);
}
</style>

<style scoped>
.embed-mode {
  /* In embed mode: remove any extra padding, ensure clean edges */
  padding-top: 0;
}
</style>
