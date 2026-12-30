<script setup lang="ts">
/** Asks before the fields what happens with the entries of an earlier visit. Shows no entry, only the date. */
const props = defineProps<{ savedAt: number }>();
defineEmits<{ resume: [], discard: [] }>();

const { t, locale } = useI18n();
const savedAtText = computed(() => new Intl.DateTimeFormat(locale.value, { dateStyle: 'long', timeStyle: 'short' }).format(props.savedAt));
</script>

<template>
  <UAlert
    icon="i-lucide-save"
    :ui="{ actions: 'mt-3 flex-wrap gap-2' }"
    data-testid="device-save-return"
  >
    <template #title>
      <h2 class="text-sm font-semibold">
        {{ t('form.deviceSave.returnTitle') }}
      </h2>
    </template>
    <template #description>
      {{ t('form.deviceSave.returnDescription', { date: savedAtText }) }}
    </template>
    <template #actions>
      <UButton
        type="button"
        data-testid="device-save-resume"
        @click="$emit('resume')"
      >
        {{ t('form.deviceSave.resume') }}
      </UButton>
      <UButton
        type="button"
        color="neutral"
        variant="outline"
        data-testid="device-save-discard"
        @click="$emit('discard')"
      >
        {{ t('form.deviceSave.discard') }}
      </UButton>
    </template>
  </UAlert>
</template>
