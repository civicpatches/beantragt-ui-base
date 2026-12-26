<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, useId, useTemplateRef, watch } from 'vue';
import {
    MAX_SCHEMA_IMPORT_BYTES,
    MAX_SCHEMA_IMPORT_NOTICE_FIELDS,
    SCHEMA_IMPORT_ACCEPT,
    resolveSchemaImportContentType,
    type SchemaImportFormat,
    type SchemaImportNotice,
    type SchemaImportNoticeCode,
    type SchemaImportSummary
} from '#shared/schema-file-import';
import type { AdminWorkspace } from '../../composables/useWorkspaceContext';
import { TEXT_LINK_CLASS } from '~/utils/text-link';

interface SchemaImportResponse {
    entityId: string
    importSummary?: SchemaImportSummary
}

interface CompletedImport {
    entityId: string
    summary: SchemaImportSummary
}

const FORMAT_LABEL_KEYS: Record<SchemaImportFormat, string> = {
    json: 'admin.forms.schemaFileImport.formats.json',
    waimea: 'admin.forms.schemaFileImport.formats.waimea',
    xsd: 'admin.forms.schemaFileImport.formats.xsd',
    formcycle: 'admin.forms.schemaFileImport.formats.formcycle'
};

const NOTICE_LABEL_KEYS: Record<SchemaImportNoticeCode, string> = {
    time_mapped_to_text: 'admin.forms.schemaFileImport.notices.time_mapped_to_text',
    editable_combo_mapped_to_select: 'admin.forms.schemaFileImport.notices.editable_combo_mapped_to_select',
    readonly_calculated_field: 'admin.forms.schemaFileImport.notices.readonly_calculated_field',
    js_computation_unmapped: 'admin.forms.schemaFileImport.notices.js_computation_unmapped',
    js_multi_value_switch_unmapped: 'admin.forms.schemaFileImport.notices.js_multi_value_switch_unmapped',
    js_confirm_dialog_unmapped: 'admin.forms.schemaFileImport.notices.js_confirm_dialog_unmapped',
    js_mutual_exclusion_unmapped: 'admin.forms.schemaFileImport.notices.js_mutual_exclusion_unmapped',
    js_dead_boilerplate_ignored: 'admin.forms.schemaFileImport.notices.js_dead_boilerplate_ignored',
    prefilled_values_discarded: 'admin.forms.schemaFileImport.notices.prefilled_values_discarded',
    template_checkbox_text_discarded: 'admin.forms.schemaFileImport.notices.template_checkbox_text_discarded',
    encoding_loss_suspected: 'admin.forms.schemaFileImport.notices.encoding_loss_suspected',
    formcycle_data_skeleton_only: 'admin.forms.schemaFileImport.notices.formcycle_data_skeleton_only',
    xsd_unsupported_construct_skipped: 'admin.forms.schemaFileImport.notices.xsd_unsupported_construct_skipped',
    xsd_recursion_truncated: 'admin.forms.schemaFileImport.notices.xsd_recursion_truncated'
};

const props = defineProps<{
    workspace: Pick<AdminWorkspace, 'id' | 'key' | 'label' | 'jurisdictionSlug' | 'organisationSlug' | 'canCreateFormSchema'>
    inline?: boolean
    inlineLabel?: string
    disabled?: boolean
}>();
const emit = defineEmits<{
    imported: [result: { workspaceId: string, workspaceKey: string, entityId: string, hasSummary: boolean }]
}>();

const { t } = useI18n();
const { resolveApiErrorMessage } = useApiErrorMessage();
const { workspaceRoute } = useWorkspaceContext();
const open = ref(false);
const file = shallowRef<File | null>(null);
const busy = ref(false);
const error = ref('');
const completedImport = shallowRef<CompletedImport | null>(null);
const fileInput = useTemplateRef<HTMLInputElement>('fileInput');
const summaryRegion = useTemplateRef<HTMLElement>('summaryRegion');
const fileId = useId();
const errorMessage = computed(() => fileError.value || error.value);
const fileDescription = computed(() => errorMessage.value ? `${fileId}-hint ${fileId}-error` : `${fileId}-hint`);
const triggerLabel = computed(() => (props.inline && props.inlineLabel) || t('admin.forms.schemaFileImport.action'));
const modalTitle = computed(() =>
    completedImport.value
        ? t('admin.forms.schemaFileImport.summaryTitle')
        : t('admin.forms.schemaFileImport.action')
);
const modalDescription = computed(() =>
    completedImport.value
        ? t('admin.forms.schemaFileImport.summaryDescription')
        : t('admin.forms.schemaFileImport.target', { workspace: props.workspace.label })
);
const openDraftRoute = computed(() =>
    completedImport.value ? workspaceRoute(`/admin/forms/${completedImport.value.entityId}/edit`) : undefined
);
let workspaceVersion = 0;

function sanitizeImportFileNameHeader(name: string): string {
    const base = name.split(/[/\\]/u).pop() ?? '';
    return base
        .replace(/Ä/gu, 'Ae')
        .replace(/Ö/gu, 'Oe')
        .replace(/Ü/gu, 'Ue')
        .replace(/ä/gu, 'ae')
        .replace(/ö/gu, 'oe')
        .replace(/ü/gu, 'ue')
        .replace(/ß/gu, 'ss')
        .normalize('NFKD')
        .replace(/[^\x20-\x7e]/gu, '')
        .replace(/\s+/gu, ' ')
        .trim()
        .slice(0, 120);
}

function formatLabel(format: SchemaImportFormat): string {
    const key = FORMAT_LABEL_KEYS[format];
    return key ? t(key) : format;
}

function noticeLabel(code: SchemaImportNoticeCode): string {
    const key = NOTICE_LABEL_KEYS[code];
    return key ? t(key) : code;
}

function hiddenFieldCount(notice: SchemaImportNotice): number {
    if (!notice.fields || notice.fields.length < MAX_SCHEMA_IMPORT_NOTICE_FIELDS) return 0;
    if (typeof notice.count !== 'number' || notice.count <= notice.fields.length) return 0;
    return notice.count - notice.fields.length;
}

function setOpen(value: boolean) {
    if (busy.value || (value && props.disabled)) return;
    open.value = value;
    file.value = null;
    error.value = '';
    completedImport.value = null;
}

watch(() => [props.workspace.id, props.workspace.key, props.workspace.canCreateFormSchema], () => {
    workspaceVersion++;
    open.value = false;
    file.value = null;
    error.value = '';
    completedImport.value = null;
});

const fileError = computed(() => {
    if (!file.value) return '';
    if (file.value.size > MAX_SCHEMA_IMPORT_BYTES) return t('errors.schema.importTooLarge');
    if (!file.value.size) return t('errors.schema.importMalformed');
    return '';
});

function selectFile(event: Event) {
    file.value = (event.target as HTMLInputElement).files?.[0] ?? null;
    error.value = '';
}

async function submit() {
    if (!open.value || completedImport.value || !file.value || fileError.value || busy.value || props.disabled || props.workspace.canCreateFormSchema !== true) return;

    const { id: workspaceId, key: workspaceKey, jurisdictionSlug, organisationSlug } = props.workspace;
    const version = workspaceVersion;
    const contentType = resolveSchemaImportContentType(file.value);
    const headers: Record<string, string> = { 'Content-Type': contentType };
    if (contentType === 'application/xml') {
        const headerName = sanitizeImportFileNameHeader(file.value.name);
        if (headerName) headers['X-Import-Filename'] = headerName;
    }

    busy.value = true;
    error.value = '';
    try {
        const response = await $fetch.raw<SchemaImportResponse>('/api/admin/schemas/import', {
            method: 'POST',
            headers,
            query: { jurisdiction: jurisdictionSlug, ...(organisationSlug ? { organisation: organisationSlug } : {}) },
            body: file.value,
            retry: 0
        });
        if (version !== workspaceVersion) return;
        if (response.status !== 201 || !response._data?.entityId) {
            error.value = t('errors.schema.importFailed');
            return;
        }

        const { entityId, importSummary } = response._data;
        file.value = null;

        if (importSummary) {
            completedImport.value = { entityId, summary: importSummary };
            emit('imported', { workspaceId, workspaceKey, entityId, hasSummary: true });
            return;
        }

        open.value = false;
        emit('imported', { workspaceId, workspaceKey, entityId, hasSummary: false });
    } catch (failure: unknown) {
        if (version === workspaceVersion) {
            const code = (failure as { data?: { data?: { code?: string } } } | null)?.data?.data?.code;
            error.value = code === 'errors.schema.invalid'
                ? t('errors.schema.importSemantic')
                : resolveApiErrorMessage(failure, 'errors.schema.importFailed');
        }
    } finally {
        busy.value = false;
        if (open.value && version === workspaceVersion) {
            if (completedImport.value) {
                await nextTick();
                if (open.value && version === workspaceVersion && completedImport.value) {
                    summaryRegion.value?.focus();
                }
            } else if (error.value) {
                await nextTick();
                if (open.value && version === workspaceVersion) {
                    fileInput.value?.focus();
                }
            }
        }
    }
}
</script>

<template>
  <UModal
    :open="open"
    :title="modalTitle"
    :description="modalDescription"
    :dismissible="!busy"
    :close="!busy"
    :ui="{ body: 'overscroll-contain', footer: 'flex-wrap' }"
    @update:open="setOpen"
  >
    <UButton
      v-if="inline"
      color="neutral"
      variant="link"
      :label="triggerLabel"
      :disabled="busy || disabled"
      class="min-h-6 max-w-full p-0 align-baseline"
      :class="TEXT_LINK_CLASS"
      data-test="schema-file-import-trigger"
    />
    <UButton
      v-else
      color="neutral"
      variant="outline"
      icon="i-lucide-upload"
      :label="triggerLabel"
      :disabled="busy || disabled"
      data-test="schema-file-import-trigger"
    />

    <template #body>
      <div
        v-if="completedImport"
        class="space-y-4"
        data-test="import-summary"
      >
        <section
          ref="summaryRegion"
          tabindex="-1"
          :aria-label="t('admin.forms.schemaFileImport.summaryTitle')"
          class="rounded-lg border border-default bg-elevated/50 p-4 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          data-test="import-summary-overview"
        >
          <div class="flex flex-wrap items-center justify-between gap-2">
            <span class="text-sm font-medium text-highlighted">
              {{ t('admin.forms.schemaFileImport.formatLabel') }}
            </span>
            <UBadge
              color="neutral"
              :label="formatLabel(completedImport.summary.format)"
              data-test="import-summary-format"
            />
          </div>
          <p
            class="mt-2 text-sm text-toned tabular-nums"
            data-test="import-summary-counts"
          >
            <span>{{ t('admin.forms.schemaFileImport.summarySections', { count: completedImport.summary.sections }) }}</span>
            <span aria-hidden="true"> · </span>
            <span>{{ t('admin.forms.schemaFileImport.summaryFields', { count: completedImport.summary.fields }) }}</span>
            <template v-if="completedImport.summary.conditionalFields > 0">
              <span aria-hidden="true"> · </span>
              <span>{{ t('admin.forms.schemaFileImport.summaryConditionalFields', { count: completedImport.summary.conditionalFields }) }}</span>
            </template>
          </p>
        </section>

        <div
          v-if="completedImport.summary.notices.length > 0"
          class="space-y-2"
          data-test="import-summary-notices"
        >
          <h3 class="flex items-center gap-1.5 text-sm font-medium text-highlighted">
            <UIcon
              name="i-lucide-triangle-alert"
              class="size-4 shrink-0 text-warning"
              aria-hidden="true"
            />
            <span>{{ t('admin.forms.schemaFileImport.noticesHeading') }}</span>
          </h3>
          <ul class="space-y-2">
            <li
              v-for="notice in completedImport.summary.notices"
              :key="notice.code"
              class="rounded-md border border-default bg-default p-3 text-sm text-default"
              :data-test="`import-notice-${notice.code}`"
            >
              <div class="flex items-start justify-between gap-2">
                <p class="min-w-0">
                  {{ noticeLabel(notice.code) }}
                </p>
                <UBadge
                  v-if="typeof notice.count === 'number' && notice.count > 0"
                  color="neutral"
                  :label="t('admin.forms.schemaFileImport.noticeCount', { count: notice.count })"
                  class="shrink-0 tabular-nums"
                />
              </div>
              <div
                v-if="notice.fields?.length"
                class="mt-2 flex flex-wrap gap-1.5"
              >
                <code
                  v-for="fieldRef in notice.fields"
                  :key="fieldRef"
                  translate="no"
                  class="max-w-full break-all rounded bg-elevated px-1.5 py-0.5 font-mono text-xs text-toned"
                >{{ fieldRef }}</code>
                <span
                  v-if="hiddenFieldCount(notice) > 0"
                  class="self-center text-xs text-toned tabular-nums"
                  data-test="import-notice-more-fields"
                >
                  {{ t('admin.forms.schemaFileImport.moreFields', { count: hiddenFieldCount(notice) }) }}
                </span>
              </div>
            </li>
          </ul>
        </div>

        <UAlert
          v-else
          color="success"
          icon="i-lucide-circle-check"
          :title="t('admin.forms.schemaFileImport.noNoticesTitle')"
          :description="t('admin.forms.schemaFileImport.noNoticesDescription')"
          data-test="import-summary-no-notices"
        />
      </div>

      <div
        v-else
        class="space-y-4"
      >
        <div class="space-y-1">
          <label
            :for="fileId"
            class="block text-sm font-medium text-default"
          >{{ t('admin.forms.schemaFileImport.file') }}</label>
          <p
            :id="`${fileId}-hint`"
            class="text-sm text-muted"
          >
            {{ t('admin.forms.schemaFileImport.fileHint') }}
          </p>
          <input
            :id="fileId"
            ref="fileInput"
            name="schemaFile"
            type="file"
            :accept="SCHEMA_IMPORT_ACCEPT"
            :disabled="busy"
            :aria-invalid="errorMessage ? true : undefined"
            :aria-describedby="fileDescription"
            class="block w-full text-sm text-default focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:pointer-events-none disabled:opacity-75 file:mr-3 file:rounded-md file:border file:border-accented file:bg-elevated file:px-3 file:py-1.5 file:text-sm file:font-medium file:text-default hover:file:bg-accented"
            @change="selectFile"
          >
          <p
            v-if="errorMessage"
            :id="`${fileId}-error`"
            role="alert"
            class="text-sm text-error"
          >
            {{ errorMessage }}
          </p>
        </div>
        <p
          v-if="busy"
          role="status"
          class="text-sm text-muted"
        >
          {{ t('admin.forms.schemaFileImport.saving') }}
        </p>
      </div>
    </template>

    <template #footer>
      <template v-if="completedImport">
        <UButton
          color="neutral"
          variant="outline"
          :label="t('admin.forms.schemaFileImport.close')"
          data-test="import-summary-close"
          @click="setOpen(false)"
        />
        <UButton
          :to="openDraftRoute"
          icon="i-lucide-arrow-right"
          trailing
          :label="t('admin.forms.schemaFileImport.openDraft')"
          data-test="import-summary-open-draft"
        />
      </template>
      <template v-else>
        <UButton
          color="neutral"
          variant="outline"
          :label="t('admin.forms.schemaFileImport.cancel')"
          :disabled="busy"
          @click="setOpen(false)"
        />
        <UButton
          :label="t('admin.forms.schemaFileImport.submit')"
          :loading="busy"
          :disabled="!file || !!fileError || busy || disabled"
          @click="submit"
        />
      </template>
    </template>
  </UModal>
</template>
