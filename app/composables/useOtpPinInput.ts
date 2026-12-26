import { computed, nextTick, onScopeDispose, ref, watch, type Ref } from 'vue';

export interface PinInputInstance {
    $el?: HTMLElement
    inputsRef?: Array<{ $el?: HTMLInputElement } | HTMLInputElement | null>
}

export interface UseOtpPinInputOptions {
    active: Readonly<Ref<boolean>>
    length: Readonly<Ref<number>>
    locale: Readonly<Ref<string>>
    error: Readonly<Ref<string | null>>
    digitLabel: (index: number, total: number) => string
    digitTestIdPrefix: string
}

/**
 * Manages the numeric OTP `UPinInput` boxes on the login code step:
 * - localizes per-box `aria-label` (overriding `reka-ui`'s hard-coded English default)
 * - keeps per-box `data-testid`, `aria-invalid`, and field error `aria-describedby` in sync
 * - distributes multi-digit autofill events that omit `event.data` via `@input.capture`
 * - focuses the first empty box on validation, retry, or resend
 */
export function useOtpPinInput(options: UseOtpPinInputOptions) {
    const codeDigits = ref<(number | undefined)[]>([]);
    const codeField = ref<PinInputInstance | null>(null);

    const code = computed(() => codeDigits.value
        .map(digit => (digit === undefined || digit === null ? '' : String(digit)))
        .join('')
        .replace(/\D/gu, '')
        .slice(0, options.length.value));

    const isValidCode = computed(() => code.value.length === options.length.value);

    function pinInputElements(): HTMLInputElement[] {
        return (codeField.value?.inputsRef ?? [])
            .map(entry => (entry instanceof HTMLInputElement ? entry : entry?.$el))
            .filter((element): element is HTMLInputElement => element instanceof HTMLInputElement);
    }

    function rootElement(): HTMLElement | null {
        if (codeField.value?.$el instanceof HTMLElement) {
            return codeField.value.$el;
        }
        return pinInputElements()[0]?.parentElement ?? null;
    }

    function errorDescribedById(root: HTMLElement | null): string | null {
        const describedBy = root?.getAttribute('aria-describedby');
        if (!describedBy) return null;
        return describedBy.split(/\s+/u).find(token => token.endsWith('-error')) ?? null;
    }

    function focusCodeField() {
        void nextTick(() => {
            const inputs = pinInputElements();
            if (!inputs.length) return;
            const firstEmptyIndex = inputs.findIndex((_, index) => {
                const value = codeDigits.value[index];
                return value === undefined || value === null || String(value) === '';
            });
            (inputs[firstEmptyIndex >= 0 ? firstEmptyIndex : 0] ?? inputs[0])?.focus();
        });
    }

    function applyCodeInputAttributes() {
        const inputs = pinInputElements();
        const total = inputs.length || options.length.value;
        const errorId = options.error.value ? errorDescribedById(rootElement()) : null;
        inputs.forEach((element, index) => {
            const label = options.digitLabel(index + 1, total);
            if (element.getAttribute('aria-label') !== label) {
                element.setAttribute('aria-label', label);
            }
            const testId = `${options.digitTestIdPrefix}-${index + 1}`;
            if (element.getAttribute('data-testid') !== testId) {
                element.setAttribute('data-testid', testId);
            }
            if (options.error.value) {
                if (element.getAttribute('aria-invalid') !== 'true') {
                    element.setAttribute('aria-invalid', 'true');
                }
                if (errorId) {
                    if (element.getAttribute('aria-describedby') !== errorId) {
                        element.setAttribute('aria-describedby', errorId);
                    }
                } else if (element.hasAttribute('aria-describedby')) {
                    element.removeAttribute('aria-describedby');
                }
            } else {
                if (element.hasAttribute('aria-invalid')) {
                    element.removeAttribute('aria-invalid');
                }
                if (element.hasAttribute('aria-describedby')) {
                    element.removeAttribute('aria-describedby');
                }
            }
        });
    }

    /**
     * Some browsers and password managers dispatch OTP autofill as a plain `input`
     * event without `event.data`. `reka-ui`'s `PinInputInput` only distributes multiple
     * characters when `event.data.length > 1` and otherwise keeps only the last digit.
     * Catch that case in capture phase, distribute the digits ourselves, and stop the event.
     */
    function handleCodeInputCapture(event: Event) {
        const target = event.target;
        if (!(target instanceof HTMLInputElement)) return;
        if ('isComposing' in event && (event as InputEvent).isComposing) return;
        const data = 'data' in event ? (event as InputEvent).data : null;
        if (data || target.value.length <= 1) return;

        const inputs = pinInputElements();
        const startIndex = inputs.indexOf(target);
        if (startIndex < 0) return;

        const digits = target.value.replace(/\D/gu, '');
        if (!digits) return;

        event.stopPropagation();

        const total = inputs.length || options.length.value;
        const initialIndex = digits.length >= total ? 0 : startIndex;
        const nextDigits = codeDigits.value.slice(0, total);
        const lastIndex = Math.min(initialIndex + digits.length, total);
        for (let i = initialIndex; i < lastIndex; i++) {
            nextDigits[i] = Number(digits[i - initialIndex]);
        }
        const slotValue = nextDigits[startIndex];
        target.value = slotValue === undefined ? '' : String(slotValue);
        codeDigits.value = nextDigits;
        void nextTick(() => {
            const targetInput = inputs[lastIndex] ?? (codeDigits.value.length ? inputs[lastIndex - 1] : undefined);
            targetInput?.focus();
        });
    }

    let codeLabelObserver: MutationObserver | null = null;
    let observedRoot: HTMLElement | null = null;

    function stopCodeLabelObserver() {
        codeLabelObserver?.disconnect();
        codeLabelObserver = null;
        observedRoot = null;
    }

    function observeCodeInputs() {
        const root = rootElement();
        if (!root || typeof MutationObserver === 'undefined') {
            stopCodeLabelObserver();
            return;
        }
        if (codeLabelObserver && observedRoot === root) return;
        stopCodeLabelObserver();
        codeLabelObserver = new MutationObserver(() => {
            applyCodeInputAttributes();
        });
        observedRoot = root;
        codeLabelObserver.observe(root, {
            attributes: true,
            attributeFilter: ['aria-label', 'aria-describedby'],
            subtree: true
        });
    }

    watch(
        [options.active, codeField, options.length, options.locale, options.error],
        () => {
            if (options.active.value) {
                applyCodeInputAttributes();
                observeCodeInputs();
            } else {
                stopCodeLabelObserver();
            }
        },
        { immediate: true, flush: 'post' }
    );

    onScopeDispose(stopCodeLabelObserver);

    return {
        codeDigits,
        codeField,
        code,
        isValidCode,
        focusCodeField,
        handleCodeInputCapture
    };
}
