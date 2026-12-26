<script setup lang="ts">
/**
 * Branding Settings Page (P4.4 Config-as-Content)
 *
 * Loads the `branding` config section for the current jurisdiction workspace from
 * the Drupal-backed proxy and persists the edited subset via PATCH.
 */
import { shallowRef } from 'vue';
import { staffFetch } from '~~/casework-layer/app/composables/api/useStaffSessionFetch';
import { SETTINGS_SECTION_REFUSAL_CODES, useSettingsLoadState } from '~~/casework-layer/app/composables/useSettingsLoadState';
import {
    BRANDING_FAVICON_MAX_BYTES,
    BRANDING_FONT_HASH_PATTERN,
    BRANDING_FONT_MAX_FACES,
    BRANDING_FONT_ROLES,
    brandingFaviconDataUrl,
    brandingFontSlot,
    type BrandingFontRole
} from '#shared/jurisdiction-branding';
import {
    brandingFontAssignments,
    brandingFontDrafts,
    brandingFontDraftSignature,
    brandingFontUploadDescriptor,
    type BrandingFontDraft,
    type StoredBrandingFonts
} from '~~/casework-layer/app/utils/branding-font-draft';
import { validBrandingFontFamily } from '~~/casework-layer/app/utils/branding-font-file';
import BrandingFontFamily from '~~/casework-layer/app/components/admin/BrandingFontFamily.vue';
import SettingsLoadNotice from '~~/casework-layer/app/components/admin/SettingsLoadNotice.vue';
import AppCard from '~/components/app/Card.vue';
import { svgLogoColorModes } from '~/utils/svg-logo-color-modes';
import { refreshPublicJurisdictionConfigs } from '~/composables/usePublicJurisdictionConfig';
import { JURISDICTION_NEUTRALS, jurisdictionThemeTokens, normalizeJurisdictionNeutral } from '~/utils/public-theme';

definePageMeta({
    layout: 'dashboard',
    middleware: 'admin'
});

const { t, te } = useI18n();
const { workspaceRoute, selectedWorkspaceSlug, loadWorkspaces } = useWorkspaceContext();
const colorMode = useColorMode();
const { jurisdictionThemeContrast } = useRuntimeConfig().public;

useHead({
    title: computed(() => `${t('admin.settings.branding.label')} - ${t('common.settings')} - beantragt.ai`)
});

const toast = useToast();

interface BrandingSectionData {
    primaryColor?: string
    secondaryColor?: string
    neutralColor?: string
    customCss?: string
    logoDataUrl?: string
    /** Optional logo for the dark view of the screen pages (mails, letterhead and print use `logoDataUrl`). */
    logoDarkDataUrl?: string
    logoAlt?: string
    faviconDataUrl?: string
    fonts?: StoredBrandingFonts
}

interface BrandingSectionResponse {
    section: string
    data: BrandingSectionData
}

// ── Color State ─────────────────────────────────────────────────
// `tailwind` is carried for parity with the backend palette-name support; the
// UI persists the hex value. Preset labels render from i18n colorPresets keys.

const PRESET_COLORS = [
    { labelKey: 'blue', value: '#2563eb', tailwind: 'blue' },
    { labelKey: 'green', value: '#16a34a', tailwind: 'green' },
    { labelKey: 'red', value: '#dc2626', tailwind: 'red' },
    { labelKey: 'orange', value: '#ea580c', tailwind: 'orange' },
    { labelKey: 'violet', value: '#7c3aed', tailwind: 'violet' },
    { labelKey: 'cyan', value: '#0891b2', tailwind: 'cyan' },
    { labelKey: 'pink', value: '#db2777', tailwind: 'pink' },
    { labelKey: 'amber', value: '#d97706', tailwind: 'amber' }
] as const;

const primaryColor = ref('#2563eb');
const secondaryColor = ref('#7c3aed');
const neutralColor = ref<ReturnType<typeof normalizeJurisdictionNeutral>>();
const neutralItems = computed(() => JURISDICTION_NEUTRALS.map(value => ({
    value,
    label: t(`admin.settings.branding.neutralPalettes.${value}`)
})));
const previewStyle = computed(() => {
    const { light, dark } = jurisdictionThemeTokens({
        primary: primaryColor.value,
        secondary: secondaryColor.value,
        neutral: neutralColor.value
    }, jurisdictionThemeContrast);
    return {
        ...light,
        ...(colorMode.value === 'dark' ? dark : {}),
        fontFamily: 'bea-preview-body, var(--font-sans)'
    };
});
const customCss = ref('');
// "Eigenes CSS" is a closed card that opens by itself when it holds text.
const customCssOpen = ref(false);

// Logo state. Empty string removes the persisted logo on save.
const logoDataUrl = ref('');
/**
 * An SVG that styles itself for dark mode stands without the plate in its dark
 * form, as the citizen header shows it (`MunicipalityBrand`); also for an
 * upload that is not saved yet. Both forms are pictures only (`<img src>`).
 */
/** A derived picture that did not load: the original on its plate instead. */
const failedLogoForms = ref<ReadonlySet<string>>(new Set());
function onDerivedLogoError(event: Event) {
    const src = (event.currentTarget as HTMLImageElement | null)?.getAttribute('src');
    if (src && !failedLogoForms.value.has(src)) failedLogoForms.value = new Set([...failedLogoForms.value, src]);
}
const logoModes = computed(() => {
    const modes = svgLogoColorModes(logoDataUrl.value);
    return modes && !failedLogoForms.value.has(modes.light) && !failedLogoForms.value.has(modes.dark) ? modes : null;
});
const logoLightSrc = computed(() => logoModes.value?.light || logoDataUrl.value);

/**
 * Own logo for the dark view. Empty string removes it on save. It is sent only when the person
 * changed it or the server already returned the key, so a save against a backend without the key
 * stays as it was.
 */
const logoDarkDataUrl = ref('');
const serverKnowsLogoDark = ref(false);
const logoDarkFileInput = ref<HTMLInputElement | null>(null);
/** Which of the three cases of the dark view applies; a dark logo without a logo shows nothing. */
const darkLogoCase = computed<'own' | 'derived' | 'plate' | 'none'>(() => {
    if (!logoDataUrl.value) return 'none';
    // An own dark logo that does not load puts the logo on its plate, as in the header.
    if (logoDarkDataUrl.value) return failedLogoForms.value.has(logoDarkDataUrl.value) ? 'plate' : 'own';
    if (logoModes.value) return 'derived';
    return 'plate';
});
/** The picture of the dark view: own dark logo, else the derived dark form; null for the plate. */
const logoDarkViewSrc = computed(() => {
    if (darkLogoCase.value === 'own') return logoDarkDataUrl.value;
    if (darkLogoCase.value === 'derived') return logoModes.value!.dark;
    return null;
});
const darkLogoSentenceKey = computed(() => ({
    own: 'admin.settings.branding.logoDarkUploaded',
    derived: 'admin.settings.branding.logoDarkOwn',
    plate: 'admin.settings.branding.logoDarkFallback',
    none: 'admin.settings.branding.logoDarkFallback'
})[darkLogoCase.value]);
const logoAlt = ref('');
const logoFileInput = ref<HTMLInputElement | null>(null);

const faviconDataUrl = ref('');
const faviconError = ref('');
const faviconFileInput = ref<HTMLInputElement | null>(null);
const readingFavicon = ref(false);
const serverKnowsFavicon = ref(false);
const fontDrafts = ref(brandingFontDrafts());
const storedFonts = shallowRef<StoredBrandingFonts | undefined>();
const fontUploadsApplied = ref(false);
const fontErrors = ref<Record<string, string>>({});
const selectingFonts = reactive({ heading: false, body: false });
const isReadingFiles = computed(() => readingFavicon.value || selectingFonts.heading || selectingFonts.body);
const fontSignature = computed(() => brandingFontDraftSignature(fontDrafts.value));
const fontLabels = { heading: 'fontHeading', body: 'fontBody' } as const;

// Track initial values for dirty detection.
const initialState = ref({ primary: '', secondary: '', neutral: neutralColor.value, css: '', logo: '', logoDark: '', logoAlt: '', favicon: '', fonts: '' });

// A refused load shows its reason without retry and without the form; a page
// that never loaded has nothing to lose, so the leave guard stays quiet.
const {
    refusal: loadRefusal,
    retryable: loadRetryable,
    loaded: settingsLoaded,
    begin: beginLoad,
    succeed: loadSucceeded,
    fail: loadFailed,
    failLocally: loadFailedLocally
} = useSettingsLoadState({ refusalCodes: SETTINGS_SECTION_REFUSAL_CODES });

const isDirty = computed(() => {
    if (!settingsLoaded.value) return false;
    return primaryColor.value !== initialState.value.primary
      || secondaryColor.value !== initialState.value.secondary
      || neutralColor.value !== initialState.value.neutral
      || customCss.value !== initialState.value.css
      || logoDataUrl.value !== initialState.value.logo
      || logoDarkDataUrl.value !== initialState.value.logoDark
      || logoAlt.value !== initialState.value.logoAlt
      || faviconDataUrl.value !== initialState.value.favicon
      || fontSignature.value !== initialState.value.fonts
      || fontUploadsApplied.value;
});

const isSaving = ref(false);
const isLoading = ref(true);
const loadError = ref<string | null>(null);

// ── Color Validation ────────────────────────────────────────────
// The free-text inputs accept anything; validate to a hex code, a known preset
// value, or a Tailwind palette name before allowing a save, and surface an
// inline field error. Mirrors the backend allowlist in
// JurisdictionConfigValidator (VALID_TAILWIND_PALETTES + #RGB/#RRGGBB).
const HEX_PATTERN = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const PRESET_VALUES = new Set(PRESET_COLORS.map(c => c.value));
const TAILWIND_PALETTES = new Set([
    'slate', 'gray', 'zinc', 'neutral', 'stone',
    'mauve', 'olive', 'mist', 'taupe',
    'red', 'orange', 'amber', 'yellow', 'lime',
    'green', 'emerald', 'teal', 'cyan', 'sky',
    'blue', 'indigo', 'violet', 'purple', 'fuchsia',
    'pink', 'rose'
]);

const colorErrors = reactive<Record<'primary' | 'secondary' | 'neutral', string | undefined>>({
    primary: undefined,
    secondary: undefined,
    neutral: undefined
});

function isValidColor(value: string): boolean {
    return HEX_PATTERN.test(value)
      || PRESET_VALUES.has(value as typeof PRESET_COLORS[number]['value'])
      || TAILWIND_PALETTES.has(value);
}

watch(primaryColor, () => {
    colorErrors.primary = undefined;
});
watch(secondaryColor, () => {
    colorErrors.secondary = undefined;
});
watch(neutralColor, () => {
    colorErrors.neutral = undefined;
});

// The two colour fields share one layout: label, sentence, picker, hex, presets.
const colorSlots = computed(() => [
    {
        key: 'primary' as const,
        label: t('admin.settings.branding.primaryColor'),
        description: t('admin.settings.branding.primaryColorDescription'),
        groupLabel: t('admin.settings.branding.primaryColorGroupAria'),
        placeholder: '#2563eb',
        value: primaryColor.value,
        error: colorErrors.primary,
        set: (value: string) => {
            primaryColor.value = value;
        }
    },
    {
        key: 'secondary' as const,
        label: t('admin.settings.branding.secondaryColor'),
        description: t('admin.settings.branding.secondaryColorDescription'),
        groupLabel: t('admin.settings.branding.secondaryColorGroupAria'),
        placeholder: '#7c3aed',
        value: secondaryColor.value,
        error: colorErrors.secondary,
        set: (value: string) => {
            secondaryColor.value = value;
        }
    }
]);

function takeSnapshot() {
    initialState.value = {
        primary: primaryColor.value,
        secondary: secondaryColor.value,
        neutral: neutralColor.value,
        css: customCss.value,
        logo: logoDataUrl.value,
        logoDark: logoDarkDataUrl.value,
        logoAlt: logoAlt.value,
        favicon: faviconDataUrl.value,
        fonts: fontSignature.value
    };
}

useUnsavedChangesGuard(isDirty);

// ── Logo Handling ───────────────────────────────────────────────

function triggerLogoUpload() {
    logoFileInput.value?.click();
}

/** The same file checks and size limit for both logos; returns the file or null after a message. */
function acceptedLogoFile(event: Event): File | null {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';

    if (!file || isSaving.value) return null;

    const allowedTypes = ['image/svg+xml', 'image/png', 'image/jpeg'];
    if (!allowedTypes.includes(file.type)) {
        toast.add({ title: t('admin.settings.branding.logoTypeError'), color: 'error' });
        return null;
    }
    if (file.size > 500 * 1024) {
        toast.add({ title: t('admin.settings.branding.logoSizeError'), color: 'error' });
        return null;
    }
    return file;
}

function handleLogoChange(event: Event) {
    const file = acceptedLogoFile(event);
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (e) => {
        logoDataUrl.value = e.target?.result as string;
        if (!logoAlt.value.trim()) {
            logoAlt.value = file.name.replace(/\.[^.]+$/, '').slice(0, 160);
        }
    };
    reader.readAsDataURL(file);
}

function triggerLogoDarkUpload() {
    logoDarkFileInput.value?.click();
}

function handleLogoDarkChange(event: Event) {
    const file = acceptedLogoFile(event);
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (e) => {
        logoDarkDataUrl.value = e.target?.result as string;
    };
    reader.readAsDataURL(file);
}

function removeLogoDark() {
    logoDarkDataUrl.value = '';
}

function removeLogo() {
    logoDataUrl.value = '';
    // The dark logo belongs to the logo: it goes with it in the same save.
    logoDarkDataUrl.value = '';
}

async function handleFaviconChange(event: Event) {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file || readingFavicon.value || isSaving.value) return;

    faviconError.value = '';
    const contentType = file.type || (/\.png$/iu.test(file.name) ? 'image/png' : /\.svg$/iu.test(file.name) ? 'image/svg+xml' : '');
    if (contentType !== 'image/png' && contentType !== 'image/svg+xml') {
        faviconError.value = t('admin.settings.branding.faviconTypeError');
        return;
    }
    if (file.size > BRANDING_FAVICON_MAX_BYTES) {
        faviconError.value = t('admin.settings.branding.faviconSizeError');
        return;
    }

    readingFavicon.value = true;
    try {
        const source = await new Promise<string | ArrayBuffer | null>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = reject;
            reader.readAsDataURL(file.type ? file : file.slice(0, file.size, contentType));
        });
        const dataUrl = brandingFaviconDataUrl(source);
        if (!dataUrl) throw new Error('Invalid favicon');
        faviconDataUrl.value = dataUrl;
    } catch {
        faviconError.value = t('errors.admin.branding.invalidFavicon');
    } finally {
        readingFavicon.value = false;
    }
}

function removeFavicon() {
    faviconDataUrl.value = '';
    faviconError.value = '';
    focusField('branding-favicon-upload');
}

function updateFontDraft(role: BrandingFontRole, draft: BrandingFontDraft) {
    fontDrafts.value[role] = draft;
    const region = `fonts.${role}`;
    fontErrors.value = Object.fromEntries(Object.entries(fontErrors.value).filter(([field]) => field !== 'fonts' && field !== region && !field.startsWith(`${region}.`)));
}

function validateFonts(): string | undefined {
    const errors: Record<string, string> = {};
    for (const role of BRANDING_FONT_ROLES) {
        const { name, cuts } = fontDrafts.value[role];
        const field = `fonts.${role}`;
        if (!name && cuts.length) {
            errors[`${field}.family`] = t('admin.settings.branding.fontNameRequired');
        } else if (name && !validBrandingFontFamily(name)) {
            errors[`${field}.family`] = t('admin.settings.branding.fontNameInvalid');
        } else if (name && !cuts.length) {
            errors[`${field}.faces`] = t('admin.settings.branding.fontCutsRequired');
        }
        const slots = new Set<string>();
        cuts.forEach((cut, index) => {
            const slot = brandingFontSlot(cut);
            if (slots.has(slot)) errors[`${field}.faces.${index}`] = t('admin.settings.branding.fontDuplicateCut');
            slots.add(slot);
        });
    }
    fontErrors.value = errors;
    return Object.keys(errors)[0];
}

function focusFontError(field: string) {
    if (field === 'fonts') {
        focusField('branding-font-heading-name');
        return;
    }
    const [, role, part, index] = field.split('.');
    if (role !== 'heading' && role !== 'body') return;
    const prefix = `branding-font-${role}`;
    const row = index === undefined ? undefined : fontDrafts.value[role].cuts[Number(index)];
    if (row) focusField(`${prefix}-${row.id}-weight`);
    else if (part !== 'family' && fontDrafts.value[role].cuts.length < BRANDING_FONT_MAX_FACES) focusField(`${prefix}-upload`);
    else focusField(`${prefix}-name`);
}

// ── Load + Save ─────────────────────────────────────────────────

function applySection(data: BrandingSectionData) {
    if (typeof data.primaryColor === 'string' && data.primaryColor) {
        primaryColor.value = data.primaryColor;
    }
    if (typeof data.secondaryColor === 'string' && data.secondaryColor) {
        secondaryColor.value = data.secondaryColor;
    }
    neutralColor.value = normalizeJurisdictionNeutral(data.neutralColor);
    customCss.value = typeof data.customCss === 'string' ? data.customCss : '';
    customCssOpen.value = customCss.value.trim() !== '';
    logoDataUrl.value = typeof data.logoDataUrl === 'string' ? data.logoDataUrl : '';
    serverKnowsLogoDark.value = Object.prototype.hasOwnProperty.call(data, 'logoDarkDataUrl');
    logoDarkDataUrl.value = typeof data.logoDarkDataUrl === 'string' ? data.logoDarkDataUrl : '';
    logoAlt.value = typeof data.logoAlt === 'string' ? data.logoAlt : '';
    serverKnowsFavicon.value = Object.prototype.hasOwnProperty.call(data, 'faviconDataUrl');
    faviconDataUrl.value = brandingFaviconDataUrl(data.faviconDataUrl) ?? '';
    storedFonts.value = data.fonts;
    fontDrafts.value = brandingFontDrafts(data.fonts);
    fontUploadsApplied.value = false;
}

async function loadSettings() {
    isLoading.value = true;
    loadError.value = null;
    beginLoad();

    // Branding applies to the jurisdiction (not the org segment).
    if (!selectedWorkspaceSlug.value) {
        await loadWorkspaces();
    }
    const slug = selectedWorkspaceSlug.value;
    if (!slug) {
        loadError.value = t('admin.settings.selectWorkspace');
        loadFailedLocally();
        isLoading.value = false;
        return;
    }

    try {
        const response = await staffFetch<BrandingSectionResponse>(
            `/api/admin/jurisdictions/${slug}/settings/branding`
        );
        applySection(response.data || {});
        takeSnapshot();
        loadSucceeded();
    } catch (e: unknown) {
        if (loadFailed(e) === 'technical') {
            loadError.value = t('admin.settings.branding.loadError');
        }
    } finally {
        isLoading.value = false;
    }
}

/** Surface a backend color field error inline; returns true when handled. */
function applyColorFieldError(field: string | null, detail: string | null): boolean {
    const message = detail || t('admin.settings.branding.colorInvalid');
    if (field === 'primaryColor') {
        colorErrors.primary = message;
        focusField('settings-branding-primaryColor');
        return true;
    }
    if (field === 'secondaryColor') {
        colorErrors.secondary = message;
        focusField('settings-branding-secondaryColor');
        return true;
    }
    if (field === 'neutralColor') {
        colorErrors.neutral = message;
        focusField('settings-branding-neutralColor');
        return true;
    }
    return false;
}

function focusField(id: string) {
    nextTick(() => {
        document.getElementById(id)?.focus();
    });
}

async function handleSave() {
    if (isSaving.value || isReadingFiles.value || !isDirty.value) return;
    const firstFontError = validateFonts();
    colorErrors.primary = undefined;
    colorErrors.secondary = undefined;
    colorErrors.neutral = undefined;

    let hasError = false;
    if (!isValidColor(primaryColor.value)) {
        colorErrors.primary = t('admin.settings.branding.colorInvalid');
        hasError = true;
    }
    if (!isValidColor(secondaryColor.value)) {
        colorErrors.secondary = t('admin.settings.branding.colorInvalid');
        hasError = true;
    }
    if (hasError) {
        focusField(colorErrors.primary
            ? 'settings-branding-primaryColor'
            : 'settings-branding-secondaryColor');
        return;
    }
    if (firstFontError) {
        focusFontError(firstFontError);
        return;
    }

    const slug = selectedWorkspaceSlug.value;
    if (!slug) {
        toast.add({
            title: t('admin.settings.selectWorkspace'),
            icon: 'i-lucide-circle-x',
            color: 'error'
        });
        return;
    }

    const endpoint = `/api/admin/jurisdictions/${slug}/settings/branding`;
    isSaving.value = true;
    let uploading: { field: string, file: string } | undefined;
    let focusAfterSave: (() => void) | undefined;
    try {
        for (const role of BRANDING_FONT_ROLES) {
            const draft = fontDrafts.value[role];
            for (const [index, cut] of draft.cuts.entries()) {
                if (!cut.file || cut.hash) continue;
                uploading = { field: `fonts.${role}.faces.${index}`, file: cut.file.name };
                const descriptor = brandingFontUploadDescriptor(storedFonts.value ?? {}, fontDrafts.value, role, cut);
                if (!descriptor) throw new Error('No available font assignment');
                const body = new FormData();
                body.set('file', cut.file);
                body.set('role', role);
                body.set('family', storedFonts.value?.[role]?.family ?? draft.name.trim());
                body.set('weight', String(descriptor.weight));
                body.set('style', descriptor.style);

                const response = await staffFetch<BrandingSectionResponse>(`${endpoint}/fonts`, { method: 'POST', body });
                fontUploadsApplied.value = true;
                storedFonts.value = response.data.fonts;
                const face = storedFonts.value?.[role]?.faces.find(face => brandingFontSlot(face) === brandingFontSlot(descriptor));
                if (!face || !BRANDING_FONT_HASH_PATTERN.test(face.hash)) throw new Error('Font upload did not return an assignment');
                cut.hash = face.hash;
            }
        }
        uploading = undefined;
        const response = await staffFetch<BrandingSectionResponse>(
            endpoint,
            {
                method: 'PATCH',
                body: {
                    data: {
                        primaryColor: primaryColor.value,
                        secondaryColor: secondaryColor.value,
                        ...(neutralColor.value && neutralColor.value !== initialState.value.neutral
                            ? { neutralColor: neutralColor.value }
                            : {}),
                        customCss: customCss.value,
                        logoDataUrl: logoDataUrl.value,
                        ...(serverKnowsLogoDark.value || logoDarkDataUrl.value !== initialState.value.logoDark
                            ? { logoDarkDataUrl: logoDarkDataUrl.value }
                            : {}),
                        logoAlt: logoAlt.value.trim(),
                        ...(serverKnowsFavicon.value || faviconDataUrl.value !== initialState.value.favicon
                            ? { faviconDataUrl: faviconDataUrl.value }
                            : {}),
                        ...(storedFonts.value !== undefined || fontSignature.value !== initialState.value.fonts
                            ? { fonts: brandingFontAssignments(fontDrafts.value) }
                            : {})
                    }
                }
            }
        );
        applySection(response.data || {});
        faviconError.value = '';
        takeSnapshot();
        // Header and sidebar read the public config: take the saved logo and colours at once (glogo6).
        void refreshPublicJurisdictionConfigs(slug);

        toast.add({
            title: t('common.success'),
            description: t('admin.settings.branding.saved'),
            color: 'success'
        });
    } catch (e: unknown) {
        const { status, field, detail, code } = parseSettingsError(e);

        if (status === 401) {
            return;
        }

        const message = code?.startsWith('errors.admin.branding.') && te(code) ? t(code) : undefined;
        if (status === 403) {
            toast.add({ title: t('admin.settings.branding.savePermissionError'), color: 'error' });
        } else if (field === 'faviconDataUrl' || code === 'errors.admin.branding.invalidFavicon') {
            faviconError.value = message ?? t('errors.admin.branding.invalidFavicon');
            focusAfterSave = () => focusField('branding-favicon-upload');
        } else if (uploading || field === 'fonts' || (field && /^fonts\.(?:heading|body)(?:$|\.)/u.test(field))) {
            const target = uploading && !field?.endsWith('.family') ? uploading.field : field!;
            fontErrors.value[target] = message ?? (uploading
                ? t('admin.settings.branding.fontUploadFailed', { file: uploading.file })
                : t('admin.settings.branding.saveError'));
            focusAfterSave = () => focusFontError(target);
        } else if (!applyColorFieldError(field, detail)) {
            toast.add({
                title: t('admin.settings.branding.saveError'),
                icon: 'i-lucide-circle-x',
                color: 'error'
            });
        }
    } finally {
        isSaving.value = false;
        focusAfterSave?.();
    }
}

onMounted(() => {
    loadSettings();
});
</script>

<template>
  <AppPageLayout
    :title="t('admin.settings.branding.title')"
    :description="t('admin.settings.branding.subtitle')"
    :breadcrumbs="[{ label: t('common.settings'), to: workspaceRoute('/admin/settings') }, { label: t('admin.settings.branding.label') }]"
  >
    <!-- Hidden file input -->
    <input
      ref="logoFileInput"
      type="file"
      accept=".svg,.png,.jpg,.jpeg"
      class="hidden"
      :aria-label="t('admin.settings.branding.logoUploadAria')"
      @change="handleLogoChange"
    >
    <input
      ref="logoDarkFileInput"
      type="file"
      accept=".svg,.png,.jpg,.jpeg"
      class="hidden"
      :aria-label="t('admin.settings.branding.uploadLogoDark')"
      data-testid="branding-logo-dark-input"
      @change="handleLogoDarkChange"
    >
    <!-- Loading state -->
    <div
      v-if="isLoading"
      class="space-y-4"
    >
      <USkeleton class="h-9 w-full max-w-xl" />
      <USkeleton class="h-9 w-full max-w-xl" />
      <USkeleton class="h-9 w-full max-w-xl" />
    </div>

    <!-- Refused load (reason, no retry) or technical error (retry) -->
    <SettingsLoadNotice
      v-else-if="loadRefusal || loadError"
      :refusal="loadRefusal"
      :error="loadError"
      :retryable="loadRetryable"
      @retry="loadSettings"
    />

    <!-- One form card like 22 and the preview  -->
    <div
      v-else
      class="grid gap-6 lg:grid-cols-3"
    >
      <AppCard
        class="w-full min-w-0 max-w-3xl lg:col-span-2"
        data-testid="branding-form-card"
      >
        <fieldset
          :disabled="isSaving"
          class="min-w-0 space-y-8"
        >
          <!-- Logo: the one logo where it stands in light and in dark mode -->
          <section
            class="space-y-4"
            aria-labelledby="branding-logo-heading"
            data-testid="branding-logo"
          >
            <h3
              id="branding-logo-heading"
              class="text-sm font-semibold text-highlighted"
            >
              {{ t('admin.settings.branding.logo') }}
            </h3>
            <div class="grid gap-4 sm:grid-cols-2">
              <div class="space-y-3">
                <p class="text-sm text-muted">
                  {{ t('admin.settings.branding.logoLightPlace') }}
                </p>
                <!-- Fixed background on purpose: the box shows the logo where it will stand. -->
                <div
                  class="flex h-24 items-center justify-center rounded-md bg-white p-4 ring ring-default"
                  data-testid="branding-logo-light"
                >
                  <img
                    v-if="logoDataUrl"
                    :src="logoLightSrc"
                    :alt="logoAlt || t('admin.settings.branding.logoAlt')"
                    class="h-10 w-auto max-w-48 object-contain"
                    @error="onDerivedLogoError"
                  >
                  <span
                    v-else
                    class="text-sm text-neutral-600"
                  >{{ t('admin.settings.branding.noLogo') }}</span>
                </div>
                <div class="flex flex-wrap gap-2">
                  <UButton
                    icon="i-lucide-upload"
                    color="neutral"
                    variant="outline"
                    data-testid="branding-logo-upload"
                    @click="triggerLogoUpload"
                  >
                    {{ t('admin.settings.branding.uploadLogo') }}
                  </UButton>
                  <UButton
                    v-if="logoDataUrl"
                    icon="i-lucide-trash-2"
                    color="neutral"
                    variant="ghost"
                    data-testid="branding-logo-remove"
                    @click="removeLogo"
                  >
                    {{ t('common.remove') }}
                  </UButton>
                </div>
                <p
                  class="mt-2 text-sm text-muted"
                  data-testid="branding-logo-hint"
                >
                  {{ t('admin.settings.branding.logoHint') }}
                </p>
              </div>
              <div class="space-y-3">
                <p class="text-sm text-muted">
                  {{ t('admin.settings.branding.logoDarkPlace') }}
                </p>
                <!-- Own dark logo, else the derived dark form of a self-styled SVG, else the logo on the white plate. -->
                <div
                  class="flex h-24 items-center justify-center rounded-md bg-neutral-900 p-4 ring ring-default"
                  data-testid="branding-logo-dark"
                  :data-case="darkLogoCase"
                >
                  <img
                    v-if="logoDarkViewSrc"
                    :src="logoDarkViewSrc"
                    alt=""
                    class="h-10 w-auto max-w-48 object-contain"
                    data-testid="branding-logo-dark-own"
                    @error="onDerivedLogoError"
                  >
                  <span
                    v-else-if="logoDataUrl"
                    class="inline-flex items-center rounded-md bg-white px-2.5 py-1.5"
                  >
                    <img
                      :src="logoDataUrl"
                      alt=""
                      class="h-10 w-auto max-w-48 object-contain"
                    >
                  </span>
                  <span
                    v-else
                    class="text-sm text-neutral-400"
                  >{{ t('admin.settings.branding.noLogo') }}</span>
                </div>
                <!-- A dark logo needs the logo: without one there is nothing to upload it for. -->
                <div
                  v-if="logoDataUrl"
                  class="flex flex-wrap gap-2"
                >
                  <UButton
                    icon="i-lucide-upload"
                    color="neutral"
                    variant="outline"
                    data-testid="branding-logo-dark-upload"
                    @click="triggerLogoDarkUpload"
                  >
                    {{ t('admin.settings.branding.uploadLogoDark') }}
                  </UButton>
                  <UButton
                    v-if="logoDarkDataUrl"
                    icon="i-lucide-trash-2"
                    color="neutral"
                    variant="ghost"
                    data-testid="branding-logo-dark-remove"
                    @click="removeLogoDark"
                  >
                    {{ t('common.remove') }}
                  </UButton>
                </div>
                <p
                  class="max-w-prose text-sm text-muted"
                  data-testid="branding-logo-dark-sentence"
                >
                  {{ t(darkLogoSentenceKey) }}
                </p>
              </div>
            </div>
            <UFormField
              :label="t('admin.settings.branding.logoAltLabel')"
              :description="t('admin.settings.branding.logoAltDescription')"
              name="logoAlt"
            >
              <UInput
                v-model="logoAlt"
                :placeholder="t('admin.settings.branding.logoAltPlaceholder')"
                :maxlength="160"
                class="w-full max-w-xl"
              />
            </UFormField>
          </section>

          <section
            aria-labelledby="branding-favicon-heading"
            class="space-y-3"
          >
            <h3
              id="branding-favicon-heading"
              class="text-sm font-semibold text-highlighted"
            >
              {{ t('admin.settings.branding.favicon') }}
            </h3>
            <p class="text-sm text-muted">
              {{ t('admin.settings.branding.faviconPlace') }}
            </p>
            <div
              v-if="faviconDataUrl"
              class="grid grid-cols-2 gap-4"
              aria-hidden="true"
            >
              <div
                v-for="background in ['bg-white', 'bg-neutral-900']"
                :key="background"
                class="flex h-16 items-center justify-center gap-3 rounded-md ring ring-default"
                :class="background"
              >
                <img
                  :src="faviconDataUrl"
                  alt=""
                  width="16"
                  height="16"
                  class="size-4 object-contain"
                >
                <img
                  :src="faviconDataUrl"
                  alt=""
                  width="32"
                  height="32"
                  class="size-8 object-contain"
                >
              </div>
            </div>
            <p
              v-else
              class="text-sm text-muted"
            >
              {{ t('admin.settings.branding.noFavicon') }}
            </p>
            <input
              ref="faviconFileInput"
              type="file"
              accept=".png,.svg,image/png,image/svg+xml"
              class="hidden"
              data-testid="branding-favicon-input"
              @change="handleFaviconChange"
            >
            <div class="flex flex-wrap gap-2">
              <UButton
                id="branding-favicon-upload"
                icon="i-lucide-upload"
                color="neutral"
                variant="outline"
                :disabled="readingFavicon"
                :aria-invalid="faviconError ? 'true' : undefined"
                :aria-describedby="faviconError ? 'branding-favicon-hint branding-favicon-error' : 'branding-favicon-hint'"
                @click="faviconFileInput?.click()"
              >
                {{ t('admin.settings.branding.uploadFavicon') }}
              </UButton>
              <UButton
                v-if="faviconDataUrl"
                color="neutral"
                variant="ghost"
                :disabled="readingFavicon"
                data-testid="branding-favicon-remove"
                @click="removeFavicon"
              >
                {{ t('common.remove') }}
              </UButton>
            </div>
            <p
              id="branding-favicon-hint"
              class="text-sm text-muted"
            >
              {{ t('admin.settings.branding.faviconHint') }}
            </p>
            <p
              v-if="faviconError"
              id="branding-favicon-error"
              role="alert"
              class="mt-2 text-sm text-error"
            >
              {{ faviconError }}
            </p>
          </section>

          <!-- Colours: one field per colour, presets as swatches -->
          <section
            class="space-y-4"
            aria-labelledby="branding-colors-heading"
            data-testid="branding-colors"
          >
            <h3
              id="branding-colors-heading"
              class="text-sm font-semibold text-highlighted"
            >
              {{ t('admin.settings.branding.colors') }}
            </h3>
            <UFormField
              v-for="slot in colorSlots"
              :key="slot.key"
              :label="slot.label"
              :description="slot.description"
              :name="`${slot.key}Color`"
            >
              <div class="flex flex-wrap items-center gap-2">
                <input
                  :value="slot.value"
                  type="color"
                  class="size-8 cursor-pointer rounded-md border border-default bg-transparent p-0.5"
                  :title="t('admin.settings.branding.colorPickerAria')"
                  :aria-label="t('admin.settings.branding.colorPickerAria')"
                  @input="slot.set(($event.target as HTMLInputElement).value)"
                >
                <UInput
                  :id="`settings-branding-${slot.key}Color`"
                  :model-value="slot.value"
                  :placeholder="slot.placeholder"
                  class="w-32 font-mono"
                  :aria-label="t('admin.settings.branding.colorHexAria')"
                  :aria-invalid="Boolean(slot.error)"
                  :aria-describedby="slot.error ? `settings-branding-${slot.key}Color-error` : undefined"
                  @update:model-value="slot.set(String($event ?? ''))"
                />
                <div
                  class="flex flex-wrap items-center gap-2"
                  role="group"
                  :aria-label="slot.groupLabel"
                  :data-testid="`branding-${slot.key}-presets`"
                >
                  <UTooltip
                    v-for="color in PRESET_COLORS"
                    :key="color.value"
                    :text="t(`admin.settings.branding.colorPresets.${color.labelKey}`)"
                  >
                    <button
                      type="button"
                      class="size-6 rounded-full ring-1 ring-accented transition-shadow focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                      :class="slot.value === color.value ? 'ring-2 ring-primary ring-offset-2 ring-offset-default' : undefined"
                      :style="{ backgroundColor: color.value }"
                      :aria-label="t(`admin.settings.branding.colorPresets.${color.labelKey}`)"
                      :aria-pressed="slot.value === color.value"
                      @click="slot.set(color.value)"
                    />
                  </UTooltip>
                </div>
              </div>
              <p
                v-if="slot.error"
                :id="`settings-branding-${slot.key}Color-error`"
                class="mt-2 text-sm text-error"
              >
                {{ slot.error }}
              </p>
            </UFormField>
            <UFormField
              :label="t('admin.settings.branding.neutralColor')"
              :description="t('admin.settings.branding.neutralColorDescription')"
              :error="colorErrors.neutral"
              name="neutralColor"
            >
              <USelect
                id="settings-branding-neutralColor"
                v-model="neutralColor"
                :items="neutralItems"
                :placeholder="t('admin.settings.branding.neutralColorDefault')"
                class="w-48"
              />
            </UFormField>
          </section>

          <section
            aria-labelledby="branding-fonts-heading"
            class="space-y-4"
          >
            <div class="space-y-1">
              <h3
                id="branding-fonts-heading"
                class="text-sm font-semibold text-highlighted"
              >
                {{ t('admin.settings.branding.fonts') }}
              </h3>
              <p class="text-sm text-muted">
                {{ t('admin.settings.branding.fontsLicense') }}
              </p>
              <p
                v-if="fontErrors.fonts"
                role="alert"
                class="mt-2 text-sm text-error"
              >
                {{ fontErrors.fonts }}
              </p>
            </div>
            <BrandingFontFamily
              v-for="role in BRANDING_FONT_ROLES"
              :key="role"
              v-bind="{ slot: role }"
              :label="t(`admin.settings.branding.${fontLabels[role]}`)"
              :model-value="fontDrafts[role]"
              :slug="selectedWorkspaceSlug"
              :errors="fontErrors"
              :disabled="isSaving"
              @update:model-value="updateFontDraft(role, $event)"
              @selecting="selectingFonts[role] = $event"
            />
          </section>

          <!-- Eigenes CSS: a closed part of the card, open by itself when CSS is stored -->
          <UCollapsible
            v-model:open="customCssOpen"
            :unmount-on-hide="false"
            data-testid="branding-css"
          >
            <UButton
              color="neutral"
              variant="ghost"
              icon="i-lucide-chevron-right"
              class="group -ms-2.5"
              :ui="{ leadingIcon: 'transition-transform group-data-[state=open]:rotate-90' }"
              data-testid="branding-css-toggle"
            >
              {{ t('admin.settings.branding.customCss') }}
            </UButton>
            <template #content>
              <div class="pt-3">
                <UFormField
                  :label="t('admin.settings.branding.customCss')"
                  :description="t('admin.settings.branding.customCssDescription')"
                  name="customCss"
                >
                  <UTextarea
                    v-model="customCss"
                    :rows="10"
                    class="w-full font-mono text-sm"
                    placeholder="/* CSS */
:root {
  --custom-bg: #f5f5f5;
}"
                  />
                </UFormField>
              </div>
            </template>
          </UCollapsible>
        </fieldset>

        <template #footer>
          <UButton
            :loading="isSaving"
            :disabled="!isDirty || isSaving || isReadingFiles"
            data-testid="branding-save"
            @click="handleSave"
          >
            {{ t('admin.settings.branding.save') }}
          </UButton>
        </template>
      </AppCard>

      <!-- Preview: a small, true citizen page with the unsaved logo and colour -->
      <div class="min-w-0 lg:sticky lg:top-6 lg:col-span-1 lg:self-start">
        <AppCard
          :title="t('admin.settings.branding.preview')"
          data-testid="branding-preview-card"
        >
          <p class="sr-only">
            {{ t('admin.settings.branding.previewNote') }}
          </p>
          <div
            inert
            aria-hidden="true"
            class="space-y-4 rounded-md border border-default bg-default p-3 text-default"
            :class="colorMode.value === 'dark' ? 'dark' : 'light'"
            :style="previewStyle"
            data-testid="branding-preview"
          >
            <div class="border-b border-default pb-3">
              <span
                v-if="logoDataUrl"
                class="inline-flex items-center rounded-md px-1.5 py-1.5 sm:px-2.5"
                :class="{ 'dark:bg-white': !logoDarkViewSrc }"
                data-testid="branding-preview-logo"
              >
                <UColorModeImage
                  v-if="logoDarkViewSrc"
                  :light="logoLightSrc"
                  :dark="logoDarkViewSrc"
                  alt=""
                  class="h-10 w-auto max-w-48 object-contain object-left"
                  @error="onDerivedLogoError"
                />
                <img
                  v-else
                  :src="logoLightSrc"
                  alt=""
                  class="h-10 w-auto max-w-48 object-contain object-left"
                  @error="onDerivedLogoError"
                >
              </span>
              <MunicipalityBrand v-else />
            </div>
            <p
              class="text-base font-semibold text-highlighted"
              style="font-family: bea-preview-heading, var(--bea-installation-font-heading, var(--font-sans))"
            >
              {{ t('admin.settings.branding.previewTitle') }}
            </p>
            <UFormField :label="t('admin.settings.branding.previewFirstName')">
              <UInput
                model-value=""
                class="w-full"
                tabindex="-1"
              />
            </UFormField>
            <UCheckbox
              :model-value="true"
              :label="t('admin.settings.branding.previewConsent')"
              color="secondary"
              tabindex="-1"
            />
            <UButton
              tabindex="-1"
            >
              {{ t('admin.settings.branding.previewSubmit') }}
            </UButton>
          </div>
        </AppCard>
      </div>
    </div>
  </AppPageLayout>
</template>
