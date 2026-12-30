import { computed, onBeforeUnmount, onMounted, ref, shallowRef, toValue, watch, type MaybeRefOrGetter, type Ref } from 'vue';
import type { FormSchema } from '~/types/form';
import {
    FORM_DEVICE_SAVE_DAYS,
    formDeviceSaveAvailable,
    formDeviceSaveKey,
    hasFormDeviceSave,
    readFormDeviceSave,
    removeFormDeviceSave,
    writeFormDeviceSave,
    type FormDeviceSaveEntry
} from '~/utils/form-device-save';
import type { SubmissionIdentityData } from '~/utils/submission-identity';

const WRITE_DELAY = 800;
const DAY = 24 * 60 * 60_000;

/**
 * Saving a public form on this device.
 *
 * Nothing is written before the citizen presses the button. From then on the
 * copy follows the form, because "gespeichert" above newer unsaved entries
 * would be wrong. The copy ends with the submission, the delete button, a
 * sign-out or the last day; a copy that is gone is never written again without
 * a new press of the button.
 */
export function useFormDeviceSave(options: {
    schema: Ref<FormSchema | null>
    schemaId: string
    formData: Ref<Record<string, unknown>>
    identityData: Ref<SubmissionIdentityData>
    /** Not in an embedded form, not for staff, not after the submission. */
    enabled: MaybeRefOrGetter<boolean>
    /** Whether the citizen entered this answer and sees the field now. */
    isKept: (fieldId: string) => boolean
    /** Name and email address as far as the citizen typed them. */
    enteredIdentity: () => SubmissionIdentityData
}) {
    // Assumed until the page is mounted, so the server already leaves room for the offer.
    const available = ref(true);
    const active = ref(false);
    const failed = ref(false);
    const savedAt = ref<number | null>(null);
    /** Entries of an earlier visit; the citizen decides what happens with them. */
    const found = shallowRef<FormDeviceSaveEntry | null>(null);
    let timer: ReturnType<typeof setTimeout> | undefined;

    const key = formDeviceSaveKey(options.schemaId);
    const enabled = computed(() => available.value && toValue(options.enabled));
    const canStart = computed(() => enabled.value && !active.value && !found.value);
    /** The last day on which the copy is there until midnight. */
    const savedUntil = computed(() => savedAt.value === null
        ? null
        : new Date(savedAt.value + (FORM_DEVICE_SAVE_DAYS - 1) * DAY)
    );

    function write(): boolean {
        clearTimeout(timer);
        const schema = options.schema.value;
        const time = schema && writeFormDeviceSave(key, schema, {
            values: options.formData.value,
            identity: options.enteredIdentity(),
            isKept: options.isKept
        });
        failed.value = !time;
        if (time) savedAt.value = time;
        return Boolean(time);
    }

    /** Another tab, a sign-out or the submission may have removed the copy. */
    function recheck(): void {
        if (hasFormDeviceSave(key)) return;
        clearTimeout(timer);
        active.value = false;
        found.value = null;
    }

    /** Writes pending changes now. */
    function flush(): void {
        if (!active.value) return;
        recheck();
        if (active.value && toValue(options.enabled)) write();
    }

    /** The press of the button. */
    function start(): boolean {
        if (!canStart.value) return false;
        active.value = write();
        return active.value;
    }

    function remove(): void {
        clearTimeout(timer);
        removeFormDeviceSave(key);
        active.value = false;
        failed.value = false;
        found.value = null;
    }

    /**
     * Looks for entries of an earlier visit. Call once the form has its values.
     *
     * `continues`: this visit had saving switched on, went to the sign-in and
     * came back with its entries, so there is nothing to ask. That also holds
     * for a copy that has no answer yet.
     */
    function look(continues = false): void {
        const schema = options.schema.value;
        if (!enabled.value || active.value || !schema) return;
        if (continues && hasFormDeviceSave(key)) {
            active.value = true;
            write();
            return;
        }
        found.value = readFormDeviceSave(key, schema);
    }

    /** Hands the entries found to the form; from here on the copy follows it. */
    function resume(): FormDeviceSaveEntry | null {
        const entry = found.value;
        found.value = null;
        if (!entry) return null;
        savedAt.value = entry.savedAt;
        active.value = true;
        return entry;
    }

    watch([options.formData, options.identityData], () => {
        if (!active.value) return;
        clearTimeout(timer);
        timer = setTimeout(flush, WRITE_DELAY);
    }, { deep: true });

    // A phone discards a page in the background without any further event.
    function onVisibilityChange(): void {
        if (document.visibilityState === 'hidden') flush();
        else recheck();
    }
    function onStorage(event: StorageEvent): void {
        if (event.key === null || event.key === key) recheck();
    }

    onMounted(() => {
        available.value = formDeviceSaveAvailable();
        window.addEventListener('pagehide', flush);
        window.addEventListener('storage', onStorage);
        document.addEventListener('visibilitychange', onVisibilityChange);
    });
    onBeforeUnmount(() => {
        flush();
        clearTimeout(timer);
        window.removeEventListener('pagehide', flush);
        window.removeEventListener('storage', onStorage);
        document.removeEventListener('visibilitychange', onVisibilityChange);
    });

    return { enabled, active, failed, found, savedUntil, canStart, start, remove, look, resume, flush, recheck };
}
