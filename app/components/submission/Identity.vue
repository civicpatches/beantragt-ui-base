<script setup lang="ts">
import { useAttrs, useId } from 'vue';
import Login from './Login.vue';
import { accountLoginAddress } from '~/utils/account-label';
import { SUBMISSION_STAFF_ROLES } from '~/utils/submission-identity';
import type { PublicFormPathInput } from '~/utils/public-form-path';
import type {
    SubmissionIdentityData,
    SubmissionIdentityRequirements
} from '~/utils/submission-identity';

const props = withDefaults(defineProps<{
    requirements: SubmissionIdentityRequirements
    errors?: Record<string, string>
    workspace?: PublicFormPathInput
    redirectPath?: string
    compact?: boolean
    fieldsOnly?: boolean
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
    errors: () => ({}),
    workspace: undefined,
    redirectPath: undefined,
    compact: false,
    disabled: false,
    hideStaffNotice: false,
    beforeExternalLogin: null
});

const emit = defineEmits<{
    authRedirect: [provider: 'passwordless' | 'bundid']
    staffSessionChange: [active: boolean]
}>();

const identity = defineModel<SubmissionIdentityData>('identity', { required: true });
// Field ids follow the section id, so an error summary can link to each field.
const attrs = useAttrs();
const fallbackSectionId = useId();
const fieldIdBase = computed(() => typeof attrs.id === 'string' && attrs.id ? attrs.id : `submission-identity-${fallbackSectionId}`);

const { t } = useI18n();
const auth = useAuth();
const showFullName = computed(() => props.requirements.fullName !== 'none');
const showEmail = computed(() => props.requirements.email !== 'none');
const shouldUseSessionEmail = computed(() => Boolean(
    props.requirements.authMode !== 'anonymous' && props.requirements.providers.includes('passwordless')
    && auth.authenticated.value && !auth.user.value?.roles?.some(role => SUBMISSION_STAFF_ROLES.has(role))
    && accountLoginAddress(auth.user.value)
));
const sessionOwnerId = computed(() => {
    const uid = auth.user.value?.uid;
    if (typeof uid === 'number' || typeof uid === 'string') return `uid:${uid}`;
    const email = auth.user.value?.email;
    return typeof email === 'string' && email.trim() ? `email:${email.trim().toLowerCase()}` : null;
});
let appliedSessionEmail: string | null = null;
let appliedSessionEmailOwnerId: string | null = null;
watch([sessionOwnerId, () => auth.user.value?.email, shouldUseSessionEmail], ([ownerId, email, useSessionEmail]) => {
    const sessionEmail = typeof email === 'string' ? email.trim() : '';
    const currentEmail = identity.value.email;

    if (appliedSessionEmailOwnerId !== null && ownerId !== null && appliedSessionEmailOwnerId !== ownerId) {
        const nextEmail = useSessionEmail ? sessionEmail : '';
        identity.value = { ...identity.value, email: nextEmail };
        appliedSessionEmail = nextEmail || null;
        appliedSessionEmailOwnerId = nextEmail ? ownerId : null;
        return;
    }

    if (appliedSessionEmail !== null) {
        if (currentEmail !== appliedSessionEmail) {
            appliedSessionEmail = null;
            return;
        }

        const nextEmail = useSessionEmail ? sessionEmail : '';
        identity.value = { ...identity.value, email: nextEmail };
        appliedSessionEmail = nextEmail || null;
        if (!nextEmail) appliedSessionEmailOwnerId = null;
        return;
    }

    if (useSessionEmail && sessionEmail && !currentEmail) {
        identity.value = { ...identity.value, email: sessionEmail };
        appliedSessionEmail = sessionEmail;
        appliedSessionEmailOwnerId = ownerId;
    }
}, { immediate: true });

const fullNameModel = computed({
    get: () => identity.value.fullName,
    set: (fullName: string) => {
        identity.value = { ...identity.value, fullName };
    }
});

const emailModel = computed({
    get: () => identity.value.email,
    set: (email: string) => {
        identity.value = { ...identity.value, email };
    }
});
</script>

<template>
  <section
    v-if="requirements.show && (!fieldsOnly || showFullName || showEmail)"
    class="rounded-lg border border-default bg-elevated/40 p-4"
    :class="compact ? 'space-y-3' : 'space-y-4'"
    :aria-label="t(fieldsOnly ? 'form.sidebar.applicant' : 'form.identityTitle')"
  >
    <Login
      v-if="!fieldsOnly"
      :requirements="requirements"
      :workspace="workspace"
      :redirect-path="redirectPath"
      :compact="compact"
      :disabled="disabled"
      :hide-staff-notice="hideStaffNotice"
      :before-external-login="beforeExternalLogin"
      :prepare-login-return="prepareLoginReturn"
      @auth-redirect="emit('authRedirect', $event)"
      @staff-session-change="emit('staffSessionChange', $event)"
    />
    <h2
      v-else
      class="text-sm font-semibold text-highlighted"
    >
      {{ t('form.sidebar.applicant') }}
    </h2>

    <div
      v-if="showFullName || showEmail"
      class="grid grid-cols-1 gap-4 md:grid-cols-2"
    >
      <UFormField
        v-if="showFullName"
        :id="`${fieldIdBase}-full-name`"
        name="applicant_full_name"
        :label="t('form.identityFullName')"
        :required="requirements.fullName === 'required'"
        :error="errors.fullName"
      >
        <UInput
          v-model="fullNameModel"
          type="text"
          autocomplete="name"
          :placeholder="t('form.identityFullNamePlaceholder')"
          class="w-full"
          :disabled="disabled"
        />
      </UFormField>

      <UFormField
        v-if="showEmail"
        :id="`${fieldIdBase}-email`"
        name="applicant_email"
        :label="t('form.identityEmail')"
        :required="requirements.email === 'required'"
        :error="errors.email"
      >
        <UInput
          v-model="emailModel"
          type="email"
          autocomplete="email"
          inputmode="email"
          :placeholder="t('form.identityEmailPlaceholder')"
          class="w-full"
          :disabled="disabled"
        />
      </UFormField>
    </div>
  </section>
</template>
