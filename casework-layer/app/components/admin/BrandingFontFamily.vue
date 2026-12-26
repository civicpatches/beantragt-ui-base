<script setup lang="ts">
import {
    BRANDING_FONT_HASH_PATTERN,
    BRANDING_FONT_MAX_FACES,
    brandingFontPath,
    brandingFontSlot,
    type BrandingFontRole,
    type BrandingFontWeight
} from '#shared/jurisdiction-branding';
import type { BrandingFontCut, BrandingFontDraft } from '~~/casework-layer/app/utils/branding-font-draft';
import {
    BRANDING_FONT_WEIGHT_ITEMS,
    brandingFontFileError,
    guessBrandingFont,
    hasBrandingFontHeader
} from '~~/casework-layer/app/utils/branding-font-file';
import { formatFileSize } from '~/utils/file-size';

const props = defineProps<{
    slot: BrandingFontRole
    label: string
    slug: string | null
    errors: Record<string, string>
    disabled?: boolean
}>();
const model = defineModel<BrandingFontDraft>({ required: true });
const emit = defineEmits<{ selecting: [value: boolean] }>();
const { t, locale } = useI18n();
const prefix = `branding-font-${props.slot}`;
const field = `fonts.${props.slot}`;
const previewFamily = `bea-preview-${props.slot}`;
const uploadRef = ref<{ dropzoneRef?: HTMLElement | null } | null>(null);
const emptySelection: File[] = [];
const selectionErrors = ref<string[]>([]);
const announcement = ref('');
const selecting = ref(false);
let nextId = 0;

function fileLabel(cut: BrandingFontCut): string {
    return cut.originalName || `${cut.weight} ${t(cut.style === 'italic' ? 'admin.settings.branding.fontItalic' : 'admin.settings.branding.fontNormal')}`;
}

const duplicateCuts = computed(() => {
    const slots = new Set<string>();
    const duplicates = new Set<string>();
    for (const cut of model.value.cuts) {
        const descriptor = brandingFontSlot(cut);
        if (slots.has(descriptor)) duplicates.add(cut.id);
        slots.add(descriptor);
    }
    return duplicates;
});

function cutError(cut: BrandingFontCut, index: number): string | undefined {
    return props.errors[`${field}.faces.${index}`]
      || (duplicateCuts.value.has(cut.id) ? t('admin.settings.branding.fontDuplicateCut') : undefined);
}

function sampleFamily(cut: BrandingFontCut): string {
    return duplicateCuts.value.has(cut.id) ? `${previewFamily}-${cut.id}` : previewFamily;
}

const samples = ref<Record<string, 'ready' | 'unavailable'>>({});
watch([() => model.value.cuts, () => props.slug], ([cuts, slug], _previous, onCleanup) => {
    if (typeof document === 'undefined') return;
    const registered: FontFace[] = [];
    let active = true;
    samples.value = {};
    onCleanup(() => {
        active = false;
        for (const face of registered) document.fonts.delete(face);
    });

    for (const cut of cuts) {
        const source = cut.bytes ?? (slug && cut.hash && BRANDING_FONT_HASH_PATTERN.test(cut.hash)
            ? `url("${brandingFontPath(slug, cut.hash)}")`
            : null);
        const family = sampleFamily(cut);
        const descriptor = { weight: String(cut.weight), style: cut.style };
        void (async () => {
            try {
                if (!source) throw new Error('Missing font source');
                const face = await new FontFace(family, source, descriptor).load();
                if (!active) return;
                document.fonts.add(face);
                registered.push(face);
                samples.value[cut.id] = 'ready';
            } catch {
                if (active) samples.value[cut.id] = 'unavailable';
            }
        })();
    }
}, { immediate: true });

const familyError = computed(() => props.errors[`${field}.faces`] || props.errors[field]);
watchEffect(() => {
    const dropzone = uploadRef.value?.dropzoneRef;
    if (!dropzone) return;
    const hasError = Boolean(selectionErrors.value.length || familyError.value);
    dropzone.id = `${prefix}-upload`;
    dropzone.setAttribute('aria-label', t('admin.settings.branding.fontAddLabel'));
    dropzone.setAttribute('aria-describedby', hasError ? `${prefix}-hint ${prefix}-upload-errors` : `${prefix}-hint`);
    if (hasError) dropzone.setAttribute('aria-invalid', 'true');
    else dropzone.removeAttribute('aria-invalid');
}, { flush: 'post' });

function focus(id: string) {
    document.getElementById(`${prefix}-${id}`)?.focus();
}

async function selectFiles(files: File[] | null | undefined) {
    if (!files?.length || selecting.value || props.disabled) return;
    selecting.value = true;
    emit('selecting', true);
    selectionErrors.value = [];
    announcement.value = '';
    const additions: BrandingFontCut[] = [];
    const problems: string[] = [];
    try {
        for (const file of files) {
            const error = brandingFontFileError(file);
            let bytes: ArrayBuffer | undefined;
            if (!error && model.value.cuts.length + additions.length >= BRANDING_FONT_MAX_FACES) {
                problems.push(t('admin.settings.branding.fontTooMany', { file: file.name }));
                continue;
            }
            if (!error) {
                bytes = await file.arrayBuffer().catch(() => undefined);
                if (!bytes || !hasBrandingFontHeader(bytes)) {
                    problems.push(t('admin.settings.branding.fontHeaderError', { file: file.name }));
                    continue;
                }
            }
            if (error) {
                problems.push(t(`admin.settings.branding.${error}`, { file: file.name }));
                continue;
            }
            const { weight, style } = guessBrandingFont(file.name);
            additions.push({ id: `new-${++nextId}`, weight, style, originalName: file.name, size: file.size, file, bytes });
        }
        selectionErrors.value = problems;
        const first = additions[0];
        if (!first) return;
        model.value = {
            name: model.value.name || guessBrandingFont(first.originalName ?? '').family,
            cuts: [...model.value.cuts, ...additions]
        };
        announcement.value = t('admin.settings.branding.fontAdded', { files: additions.map(fileLabel).join(', ') });
    } finally {
        await nextTick();
        selecting.value = false;
        emit('selecting', false);
        await nextTick();
        const first = additions[0];
        focus(first ? `${first.id}-weight` : 'upload');
    }
}

function onDrop(event: DragEvent) {
    // The native drop gives us all files, including those filtered by the upload component's MIME check.
    void selectFiles(Array.from(event.dataTransfer?.files ?? []));
}

function updateCut(index: number, patch: Partial<BrandingFontCut>) {
    model.value = {
        ...model.value,
        cuts: model.value.cuts.map((cut, row) => row === index ? { ...cut, ...patch } : cut)
    };
}

async function removeCut(index: number, cut: BrandingFontCut) {
    const cuts = model.value.cuts.filter(item => item.id !== cut.id);
    model.value = { ...model.value, cuts };
    announcement.value = t('admin.settings.branding.fontCutRemoved', { file: fileLabel(cut) });
    await nextTick();
    const neighbour = cuts[index] ?? cuts[index - 1];
    focus(neighbour ? `${neighbour.id}-remove` : 'upload');
}

async function removeFamily() {
    announcement.value = t('admin.settings.branding.fontFamilyRemoved', { font: props.label });
    model.value = { name: '', cuts: [] };
    selectionErrors.value = [];
    await nextTick();
    focus('name');
}
</script>

<template>
  <div
    role="group"
    :aria-labelledby="`${prefix}-heading`"
    class="min-w-0 space-y-3"
  >
    <div class="flex flex-wrap items-center justify-between gap-2">
      <h4
        :id="`${prefix}-heading`"
        class="text-sm font-semibold text-highlighted"
      >
        {{ label }}
      </h4>
      <UButton
        v-if="model.name || model.cuts.length"
        variant="ghost"
        color="neutral"
        size="sm"
        :disabled="selecting || disabled"
        @click="removeFamily"
      >
        {{ t('admin.settings.branding.fontFamilyRemove') }}
      </UButton>
    </div>
    <UFormField
      :label="t('admin.settings.branding.fontName')"
      :description="t('admin.settings.branding.fontNameDescription')"
      :error="errors[`${field}.family`]"
      :name="`${field}.family`"
    >
      <UInput
        :id="`${prefix}-name`"
        :model-value="model.name"
        :maxlength="64"
        :disabled="selecting || disabled"
        class="w-full max-w-xl"
        autocomplete="off"
        spellcheck="false"
        @update:model-value="model = { ...model, name: String($event ?? '') }"
      />
      <template
        v-if="errors[`${field}.family`]"
        #error="{ error }"
      >
        <p
          role="alert"
          class="mt-2 text-sm text-error"
        >
          {{ error }}
        </p>
      </template>
    </UFormField>

    <ul
      v-if="model.cuts.length"
      class="divide-y divide-default"
    >
      <li
        v-for="(cut, index) in model.cuts"
        :key="cut.id"
        class="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 py-2 sm:grid-cols-[minmax(0,1fr)_auto_auto]"
      >
        <div class="min-w-0 text-sm">
          <p
            class="truncate font-medium"
            :title="fileLabel(cut)"
          >
            {{ fileLabel(cut) }}
          </p>
          <p
            v-if="typeof cut.size === 'number' && cut.size > 0"
            class="text-muted"
          >
            {{ formatFileSize(cut.size, locale) }}
          </p>
        </div>
        <div class="col-span-full row-start-2 flex flex-wrap items-center gap-x-3 gap-y-2 sm:col-span-1 sm:col-start-2 sm:row-start-1">
          <USelect
            :id="`${prefix}-${cut.id}-weight`"
            :model-value="cut.weight"
            :items="BRANDING_FONT_WEIGHT_ITEMS"
            value-key="value"
            class="w-40"
            :disabled="selecting || disabled"
            :aria-label="`${t('admin.settings.branding.fontWeight')}: ${fileLabel(cut)}`"
            :aria-invalid="cutError(cut, index) ? 'true' : undefined"
            :aria-describedby="cutError(cut, index) ? `${prefix}-${cut.id}-error` : undefined"
            @update:model-value="updateCut(index, { weight: $event as BrandingFontWeight })"
          />
          <USwitch
            :model-value="cut.style === 'italic'"
            :label="t('admin.settings.branding.fontItalic')"
            :aria-label="`${t('admin.settings.branding.fontItalic')}: ${fileLabel(cut)}`"
            size="xl"
            :disabled="selecting || disabled"
            @update:model-value="updateCut(index, { style: $event ? 'italic' : 'normal' })"
          />
        </div>
        <UTooltip :text="t('admin.settings.branding.fontCutRemove', { file: fileLabel(cut) })">
          <UButton
            :id="`${prefix}-${cut.id}-remove`"
            class="col-start-2 row-start-1 sm:col-start-3"
            icon="i-lucide-trash-2"
            variant="ghost"
            color="neutral"
            :disabled="selecting || disabled"
            :aria-label="t('admin.settings.branding.fontCutRemove', { file: fileLabel(cut) })"
            @click="removeCut(index, cut)"
          />
        </UTooltip>
        <p
          v-if="samples[cut.id] === 'ready'"
          aria-hidden="true"
          class="col-span-full text-lg [font-synthesis:none] wrap-anywhere"
          :style="{ fontFamily: sampleFamily(cut), fontWeight: cut.weight, fontStyle: cut.style }"
        >
          {{ t('admin.settings.branding.fontSample') }}
        </p>
        <p
          v-else-if="samples[cut.id] === 'unavailable'"
          class="col-span-full text-sm text-muted"
        >
          {{ t('admin.settings.branding.fontSampleUnavailable') }}
        </p>
        <p
          v-if="cutError(cut, index)"
          :id="`${prefix}-${cut.id}-error`"
          role="alert"
          class="col-span-full mt-2 text-sm text-error wrap-anywhere"
        >
          {{ cutError(cut, index) }}
        </p>
      </li>
    </ul>
    <p
      v-else
      class="text-sm text-muted"
    >
      {{ t('admin.settings.branding.fontEmpty') }}
    </p>

    <div
      v-if="model.cuts.length < BRANDING_FONT_MAX_FACES"
      @dragover.prevent
      @drop.capture.prevent="onDrop"
    >
      <UFileUpload
        ref="uploadRef"
        :model-value="emptySelection"
        multiple
        reset
        :preview="false"
        accept=".woff2,font/woff2"
        icon="i-lucide-file-up"
        :label="t('admin.settings.branding.fontAddLabel')"
        :description="t('admin.settings.branding.fontAddHint')"
        size="sm"
        :disabled="selecting || disabled"
        :highlight="Boolean(selectionErrors.length || familyError)"
        :color="selectionErrors.length || familyError ? 'error' : 'neutral'"
        @update:model-value="selectFiles"
      >
        <template #description>
          <span :id="`${prefix}-hint`">{{ t('admin.settings.branding.fontAddHint') }}</span>
        </template>
      </UFileUpload>
    </div>
    <p
      v-else
      class="text-sm text-muted"
    >
      {{ t('admin.settings.branding.fontFull') }}
    </p>
    <div
      v-if="selectionErrors.length || familyError"
      :id="`${prefix}-upload-errors`"
    >
      <p
        v-for="(error, index) in selectionErrors"
        :key="index"
        role="alert"
        class="mt-2 text-sm text-error wrap-anywhere"
      >
        {{ error }}
      </p>
      <p
        v-if="familyError"
        role="alert"
        class="mt-2 text-sm text-error"
      >
        {{ familyError }}
      </p>
    </div>
    <p
      class="sr-only"
      role="status"
    >
      {{ announcement }}
    </p>
  </div>
</template>
