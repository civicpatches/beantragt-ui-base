<script setup lang="ts">
import type { FormValidationSummaryItem } from '~/composables/useFormSubmission';
import { focusFormTarget } from '~/utils/form-focus';

const props = withDefaults(defineProps<{
    items: FormValidationSummaryItem[]
    prefix?: string
}>(), { prefix: '' });
const { t } = useI18n();
const titleId = `${props.prefix}form-error-summary-title`;
const root = ref<HTMLElement | null>(null);
defineExpose({ focus: () => root.value?.focus() });
</script>

<template>
  <div
    ref="root"
    role="group"
    tabindex="-1"
    class="mb-4 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-error"
    :aria-labelledby="titleId"
    data-testid="form-error-summary"
  >
    <UAlert
      color="error"
      icon="i-lucide-circle-x"
    >
      <template #title>
        <h2
          :id="titleId"
          class="text-sm font-semibold"
        >
          {{ t('form.errorSummary.title', { count: items.length }, items.length) }}
        </h2>
      </template>
      <template #description>
        <ul class="mt-2 list-disc space-y-1 ps-5">
          <li
            v-for="item in items"
            :key="item.key"
          >
            <ULink
              :to="`#${prefix}${item.targetId}`"
              class="text-error underline underline-offset-2"
              @click.prevent="focusFormTarget(prefix + item.targetId)"
            >
              {{ item.message }}
            </ULink>
          </li>
        </ul>
      </template>
    </UAlert>
  </div>
</template>
