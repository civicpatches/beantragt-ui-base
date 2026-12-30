<script setup lang="ts">
import FormDisclosure from '~/components/submission/FormDisclosure.vue';
import type { FormField } from '~/types/form';
import { FORM_DEVICE_SAVE_DAYS } from '~/utils/form-device-save';
import { getLocalizedFormFieldLabel, getLocalizedFormFieldLabelLang } from '~/utils/form-schema';

/** "Auf diesem Gerät speichern" beside the public form: the offer, or what is saved until when. */
const props = defineProps<{
    active: boolean
    failed: boolean
    savedUntil: Date | null
    /** The form has upload fields. */
    omitsFiles: boolean
    /** Other fields in sight whose answers are never saved. */
    omittedFields: FormField[]
}>();
const emit = defineEmits<{ start: [], remove: [] }>();

const { t, locale } = useI18n();
const removed = ref(false);
// One line on a phone, like its neighbours. What is saved stays in sight, also after the deletion.
const open = ref(props.active);
watch(() => props.active, (active) => {
    if (active) open.value = true;
});
const status = ref<HTMLElement | null>(null);

const statusText = computed(() => {
    if (props.active) {
        if (props.failed || !props.savedUntil) return '';
        const date = new Intl.DateTimeFormat(locale.value, { dateStyle: 'long' }).format(props.savedUntil);
        return t('form.deviceSave.status', { date });
    }
    return removed.value ? t('form.deviceSave.removed') : '';
});

// Both buttons disappear with the press, so the focus goes to the text that replaces them.
async function act(action: 'start' | 'remove'): Promise<void> {
    removed.value = action === 'remove';
    if (action === 'start') emit('start');
    else emit('remove');
    await nextTick();
    if (statusText.value) status.value?.focus();
}
</script>

<template>
  <FormDisclosure
    v-model:open="open"
    :label="t('form.deviceSave.title')"
    :enabled="!active"
  >
    <div
      class="space-y-3 rounded-lg border border-default bg-elevated/40 p-4 text-sm"
      data-testid="device-save"
    >
      <h2
        class="font-semibold text-highlighted"
        :class="{ 'hidden lg:block': !active }"
      >
        {{ t('form.deviceSave.title') }}
      </h2>
      <p
        ref="status"
        role="status"
        tabindex="-1"
        :class="statusText ? 'text-default' : 'sr-only'"
      >
        {{ statusText }}
      </p>
      <UAlert
        v-if="failed"
        role="alert"
        color="error"
        :title="t('form.deviceSave.failed')"
      />
      <div
        v-if="!active || omitsFiles || omittedFields.length"
        class="space-y-2 text-muted"
      >
        <div
          v-if="!active"
          id="device-save-help"
          class="space-y-2"
        >
          <p>{{ t('form.deviceSave.help', { days: FORM_DEVICE_SAVE_DAYS }) }}</p>
          <p>{{ t('form.deviceSave.sharedDevice') }}</p>
        </div>
        <p v-if="omitsFiles">
          {{ t('form.deviceSave.omitsFiles') }}
        </p>
        <template v-if="omittedFields.length">
          <p>{{ t('form.deviceSave.omitsFields') }}</p>
          <ul
            class="list-disc space-y-1 ps-5"
            data-testid="device-save-omitted"
          >
            <li
              v-for="field in omittedFields"
              :key="field.id"
              :lang="getLocalizedFormFieldLabelLang(field, locale)"
            >
              {{ getLocalizedFormFieldLabel(field, locale) }}
            </li>
          </ul>
        </template>
      </div>
      <UButton
        v-if="active"
        type="button"
        color="neutral"
        variant="outline"
        icon="i-lucide-trash-2"
        data-testid="device-save-remove"
        @click="act('remove')"
      >
        {{ t('form.deviceSave.remove') }}
      </UButton>
      <UButton
        v-else
        type="button"
        color="neutral"
        variant="outline"
        icon="i-lucide-save"
        aria-describedby="device-save-help"
        data-testid="device-save-start"
        @click="act('start')"
      >
        {{ t('form.deviceSave.start') }}
      </UButton>
    </div>
  </FormDisclosure>
</template>
