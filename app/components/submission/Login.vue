<script setup lang="ts">
import { useSingleJurisdiction } from '~/composables/useSingleJurisdiction';
import Disclosure from './FormDisclosure.vue';
import { useBundidAvailability } from '~/composables/useBundidAvailability';
import { ssoErrorMessageKey } from '~/utils/sso-error';
import { FORM_LOGIN_DRAFT_QUERY } from '~/utils/form-login-draft';
import { SUBMISSION_STAFF_ROLES } from '~/utils/submission-identity';
import { appBasePath } from '#shared/app-base-path';
import type { PublicFormPathInput } from '~/utils/public-form-path';
import type {
    SubmissionIdentityRequirements
} from '~/utils/submission-identity';
import {
    publicLoginPath,
    publicWorkspaceFromRoute
} from '~/utils/public-form-path';

const props = withDefaults(defineProps<{
    requirements: SubmissionIdentityRequirements
    workspace?: PublicFormPathInput
    redirectPath?: string
    sidebar?: boolean
    compact?: boolean
    disabled?: boolean
    hideStaffNotice?: boolean
    /**
     * Asked before the BundID login leaves the page by a full page load;
     * false keeps the citizen on the form. The e-mail login is a link and
     * goes through the page's route guard instead.
     */
    beforeExternalLogin?: (() => boolean | Promise<boolean>) | null
    prepareLoginReturn?: (provider: 'passwordless' | 'bundid') => Promise<string | null>
}>(), {
    workspace: undefined,
    redirectPath: undefined,
    sidebar: false,
    disabled: false,
    hideStaffNotice: false,
    beforeExternalLogin: null
});

const emit = defineEmits<{
    authRedirect: [provider: 'passwordless' | 'bundid']
    staffSessionChange: [active: boolean]
}>();

const { t } = useI18n();
const route = useRoute();
const singleJurisdiction = useSingleJurisdiction();
const router = useRouter();
const { app: { baseURL } } = useRuntimeConfig();
const bundIdAvailable = useBundidAvailability();
const auth = useAuth();
const ssoLoading = ref(false);
const ssoError = ref<string | null>(null);

const AUTH_PROVIDER_ALIASES: Record<string, string> = {
    bundid_mock: 'bundid'
};

onMounted(() => {
    if (props.requirements.authMode !== 'anonymous') {
        void auth.checkStatus();
    }

    // Clear the one-time SSO error after surfacing it.
    if (route.query.sso_error !== undefined) {
        ssoError.value = t(ssoErrorMessageKey(route.query.sso_error));
        if (props.prepareLoginReturn && route.query[FORM_LOGIN_DRAFT_QUERY] !== undefined) return;
        const { sso_error: _ssoError, ...rest } = route.query;
        void router.replace({ query: rest, hash: route.hash });
    }
});

const activeWorkspace = computed(() => props.workspace ? { ...props.workspace, singleJurisdiction } : publicWorkspaceFromRoute(route, singleJurisdiction));
const returnPath = computed(() => {
    const raw = props.redirectPath || route.fullPath || route.path || '/';
    return raw.startsWith('/') && !raw.startsWith('//') ? raw : '/';
});
const isAssistantDraftRedirect = computed(() => returnPath.value.includes('assistantDraft='));
const loginPath = computed(() => {
    const path = publicLoginPath(activeWorkspace.value);
    return `${path}?redirect=${encodeURIComponent(returnPath.value)}`;
});
const roles = computed(() => auth.user.value?.roles || []);
const shouldUseAuthSession = computed(() => props.requirements.authMode !== 'anonymous');
const isStaffSession = computed(() => shouldUseAuthSession.value && auth.authenticated.value && roles.value.some(role => SUBMISSION_STAFF_ROLES.has(role)));
const currentProvider = computed(() => normalizeAuthProvider(auth.user.value?.auth_provider));
const allowedProviders = computed(() => new Set(props.requirements.providers.map(normalizeAuthProvider)));
const matchesProvider = computed(() => allowedProviders.value.size > 0 && allowedProviders.value.has(currentProvider.value));
const isCitizenSession = computed(() => shouldUseAuthSession.value && auth.authenticated.value && !isStaffSession.value && matchesProvider.value);
const isUnsupportedCitizenSession = computed(() => shouldUseAuthSession.value && auth.authenticated.value && !isStaffSession.value && !matchesProvider.value);
const allowsBundId = computed(() => props.requirements.providers.includes('bundid'));
const canUseBundId = computed(() => allowsBundId.value && bundIdAvailable.value === true);
const canUsePasswordless = computed(() => props.requirements.providers.includes('passwordless'));
const canUseAuth = computed(() => props.requirements.authMode !== 'anonymous' && (canUsePasswordless.value || canUseBundId.value));
const authRequired = computed(() => props.requirements.authMode === 'required');
const hasUnavailableRequiredProvider = computed(() => authRequired.value && !canUseAuth.value && !isCitizenSession.value
  && (!allowsBundId.value || bundIdAvailable.value === false));
const showFullName = computed(() => props.requirements.fullName !== 'none');
const showEmail = computed(() => props.requirements.email !== 'none');
const hasSupplementalFields = computed(() => showFullName.value || showEmail.value);
const signedInEmail = computed(() => currentProvider.value === 'passwordless' ? auth.user.value?.email : null);
const signedInDescription = computed(() => signedInEmail.value
    ? t('form.identitySignedInAs', { email: signedInEmail.value })
    : t('form.identitySignedIn')
);
const loginHeading = computed(() => {
    if (!props.sidebar) return t('form.identityTitle');
    if (isCitizenSession.value) {
        const account = auth.user.value?.displayName?.trim() || signedInEmail.value;
        return account
            ? t('form.sidebar.signedInAs', { account })
            : t('form.sidebar.signedIn');
    }
    return t(authRequired.value ? 'form.sidebar.loginRequired' : 'form.sidebar.loginOptional');
});
const disclosureOpen = ref(route.query.sso_error !== undefined);
const cardRef = ref<HTMLElement | null>(null);

async function openAndFocus(): Promise<void> {
    disclosureOpen.value = true;
    await nextTick();
    const target = cardRef.value?.querySelector<HTMLElement>('button:not(:disabled), a[href]') ?? cardRef.value;
    target?.scrollIntoView?.({ block: 'nearest' });
    target?.focus();
}

defineExpose({ openAndFocus });
// The box says what fits the state: a signed-in citizen reads that the
// application goes to the account and is not asked to sign in again. A
// staff session keeps the citizen login, because its own account is never
// taken over as applicant (the page says so above the form).
const showLoginActions = computed(() => canUseAuth.value && !isCitizenSession.value);
const description = computed(() => {
    if (props.requirements.authMode === 'anonymous') return t('form.identityAnonymous');
    if (isCitizenSession.value) return props.sidebar ? t('form.sidebar.linkedToAccount') : signedInDescription.value;
    if (authRequired.value) return t('form.identityLoginRequired');
    if (!showLoginActions.value) return hasSupplementalFields.value ? t('form.identityDescription') : '';
    if (hasSupplementalFields.value) return t('form.identityAuthOptional');
    return t('form.identityAuthOptionalWithFormFields');
});
const loginBenefit = computed(() => showLoginActions.value && !authRequired.value ? t('form.identityLoginBenefit') : '');

watch(isStaffSession, active => emit('staffSessionChange', active), { immediate: true });

function normalizeAuthProvider(value: unknown): string {
    if (typeof value !== 'string') return 'unknown';
    const provider = value.trim().toLowerCase();
    if (!provider) return 'unknown';
    return AUTH_PROVIDER_ALIASES[provider] || provider;
}

async function handleBundIdLogin() {
    if (props.disabled) return;
    if (props.beforeExternalLogin && !(await props.beforeExternalLogin())) return;
    const targetReturn = props.prepareLoginReturn ? await props.prepareLoginReturn('bundid') : returnPath.value;
    if (!targetReturn) return;
    ssoError.value = null;
    emit('authRedirect', 'bundid');
    ssoLoading.value = true;
    const target = `/api/auth/sso-login?returnTo=${encodeURIComponent(targetReturn)}`;
    window.location.assign(appBasePath(baseURL, target));
}

async function handlePasswordlessLogin() {
    if (props.disabled) return;
    emit('authRedirect', 'passwordless');
    if (!props.prepareLoginReturn) return;
    const targetReturn = await props.prepareLoginReturn('passwordless');
    if (targetReturn) {
        await navigateTo({ path: publicLoginPath(activeWorkspace.value), query: { redirect: targetReturn } });
    }
}
</script>

<template>
  <Disclosure
    v-model:open="disclosureOpen"
    :label="loginHeading"
    :enabled="sidebar"
  >
    <div
      ref="cardRef"
      :tabindex="sidebar ? -1 : undefined"
      :class="sidebar ? 'space-y-3 rounded-lg border border-default bg-elevated/40 p-4' : (compact ? 'space-y-3' : 'space-y-4')"
    >
      <div class="flex items-start gap-3">
        <div class="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
          <UIcon
            name="i-lucide-user-check"
            class="size-5"
          />
        </div>
        <div class="min-w-0">
          <component
            :is="sidebar ? 'h2' : 'p'"
            class="text-sm font-semibold wrap-anywhere text-highlighted"
            :class="sidebar ? 'hidden lg:block' : undefined"
          >
            {{ loginHeading }}
          </component>
          <p
            v-if="description"
            class="mt-1 text-sm leading-relaxed text-muted"
            data-testid="submission-identity-description"
          >
            {{ description }}
          </p>
          <p
            v-if="loginBenefit"
            class="mt-1 text-sm leading-relaxed text-muted"
            data-testid="submission-identity-login-benefit"
          >
            {{ loginBenefit }}
          </p>
        </div>
      </div>

      <UAlert
        v-if="ssoError"
        color="error"
        role="alert"
        icon="i-lucide-circle-x"
        :title="ssoError"
      />

      <UAlert
        v-if="isUnsupportedCitizenSession"
        role="status"
        color="warning"
        icon="i-lucide-triangle-alert"
        :title="t('form.identityProviderMismatch')"
      />
      <UAlert
        v-else-if="isStaffSession && !hideStaffNotice"
        role="status"
        color="warning"
        icon="i-lucide-triangle-alert"
        :title="t('form.identityStaffSession')"
      />
      <UAlert
        v-else-if="hasUnavailableRequiredProvider"
        role="status"
        color="warning"
        icon="i-lucide-triangle-alert"
        :title="t('form.identityProviderUnavailable')"
      />

      <div
        v-if="showLoginActions"
        class="flex flex-col gap-2"
        :class="sidebar ? '' : 'sm:flex-row'"
      >
        <UButton
          v-if="canUseBundId"
          type="button"
          color="neutral"
          variant="outline"
          icon="i-lucide-shield-check"
          :loading="ssoLoading"
          :disabled="disabled || ssoLoading"
          @click="handleBundIdLogin"
        >
          {{ t('form.identityBundId') }}
        </UButton>
        <UButton
          v-if="canUsePasswordless"
          :to="prepareLoginReturn ? undefined : loginPath"
          type="button"
          color="neutral"
          variant="soft"
          icon="i-lucide-mail"
          :disabled="disabled"
          @click="handlePasswordlessLogin"
        >
          {{ t('form.identityEmailLogin') }}
        </UButton>
      </div>
      <p
        v-if="showLoginActions && isAssistantDraftRedirect"
        class="text-sm leading-relaxed text-muted"
      >
        {{ t('form.identityDraftRedirectHint') }}
      </p>
    </div>
  </Disclosure>
</template>
