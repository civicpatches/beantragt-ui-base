<script setup lang="ts">
import { useId } from 'vue';

withDefaults(defineProps<{
    label: string
    enabled?: boolean
}>(), { enabled: true });

const open = defineModel<boolean>('open', { default: false });
const contentId = useId();
</script>

<template>
  <div>
    <UButton
      v-if="enabled"
      type="button"
      color="neutral"
      variant="ghost"
      block
      :trailing-icon="open ? 'i-lucide-chevron-up' : 'i-lucide-chevron-down'"
      :aria-expanded="open"
      :aria-controls="contentId"
      class="min-h-11 justify-between text-start lg:hidden"
      :ui="{ trailingIcon: 'shrink-0' }"
      @click="open = !open"
    >
      <span class="min-w-0 wrap-anywhere">{{ label }}</span>
    </UButton>
    <div
      :id="enabled ? contentId : undefined"
      :class="{ 'hidden lg:block': enabled && !open }"
    >
      <slot />
    </div>
  </div>
</template>
