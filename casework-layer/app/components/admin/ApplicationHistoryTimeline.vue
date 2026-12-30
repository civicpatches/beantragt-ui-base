<script setup lang="ts">
import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue';
import { staffFetch } from '~~/casework-layer/app/composables/api/useStaffSessionFetch';
import AppDisclosure from '~/components/app/Disclosure.vue';
import { formatDateTime } from '~/composables/useFormatters';
import { EDIT_ICON } from '~/utils/action-icons';
import type { ApplicationHistoryEntry } from '~~/casework-layer/app/utils/application-history';

/**
 * Status changes and data corrections of a case, newest first, loaded on opening.
 *
 * Follows the revision timeline of Mark-a-Spot (markaspot-ui,
 * RequestRevisionTimeline.vue) without its snapshots: older versions of the
 * application data are not shown here.
 */
const props = defineProps<{
    applicationId: string
    query: Record<string, unknown>
    /** Changes with every saved revision, so that an open history stays current. */
    version: string | null
}>();

const { t, locale } = useI18n();
const open = ref(false);
const entries = shallowRef<ApplicationHistoryEntry[] | null>(null);
const loading = ref(false);
const failed = ref(false);
let request: AbortController | undefined;

async function load() {
    const current = new AbortController();
    request?.abort();
    request = current;
    loading.value = true;
    failed.value = false;
    try {
        const { meta } = await staffFetch<{ meta: { history: ApplicationHistoryEntry[] } }>(`/api/admin/applications/${props.applicationId}/events`, {
            query: { ...props.query, includeHistory: '1' },
            signal: current.signal
        });
        if (!current.signal.aborted) entries.value = meta.history;
    } catch {
        if (!current.signal.aborted) {
            entries.value = null;
            failed.value = true;
        }
    } finally {
        if (request === current) loading.value = false;
    }
}

watch(open, (value) => {
    if (value && entries.value === null) void load();
});
watch(() => [props.applicationId, props.version], () => {
    request?.abort();
    loading.value = false;
    if (open.value) void load();
    else entries.value = null;
});
onScopeDispose(() => request?.abort());

function authorName(author: ApplicationHistoryEntry['author']): string {
    if (author?.role === 'system') return t('admin.detail.statusChangedBySystem');
    if (author?.role === 'applicant') return t('admin.detail.history.applicant');
    return author?.name ?? '';
}

const items = computed(() => (entries.value ?? []).map(entry => ({
    title: entry.kind === 'data_edited' ? t('admin.detail.history.dataEdited') : entry.label || t('status.unknown'),
    timestamp: entry.timestamp,
    author: authorName(entry.author),
    corrected: entry.kind === 'data_edited',
    dot: /^#[0-9a-f]{6}$/i.test(entry.color ?? '') ? { backgroundColor: entry.color } : undefined
})));
</script>

<template>
  <AppDisclosure
    v-model:open="open"
    :label="t('admin.detail.history.show')"
    data-testid="application-history"
  >
    <p
      v-if="loading && !items.length"
      role="status"
      class="text-sm text-muted"
    >
      {{ t('admin.detail.history.loading') }}
    </p>
    <UAlert
      v-else-if="failed"
      role="alert"
      color="error"
      icon="i-lucide-circle-x"
      :title="t('admin.detail.history.failed')"
      :actions="[{ label: t('common.retry'), color: 'neutral', variant: 'outline', onClick: () => load() }]"
    />
    <UTimeline
      v-else
      :items="items"
      size="xs"
      :ui="{ wrapper: 'min-w-0 pb-3' }"
    >
      <template #indicator="{ item }">
        <UIcon
          v-if="item.corrected"
          :name="EDIT_ICON"
          class="size-3.5"
          aria-hidden="true"
        />
        <span
          v-else
          class="size-2 rounded-full bg-(--ui-text-muted)"
          :style="item.dot"
          aria-hidden="true"
        />
      </template>
      <template #title="{ item }">
        <span class="wrap-break-word">{{ item.title }}</span>
      </template>
      <template #description="{ item }">
        <span class="wrap-break-word"><time :datetime="item.timestamp">{{ formatDateTime(item.timestamp, locale) }}</time><template v-if="item.author"> · {{ item.author }}</template></span>
      </template>
    </UTimeline>
  </AppDisclosure>
</template>
