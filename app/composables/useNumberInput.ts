import type { FormField } from '~/types/form';
import { acceptsNumberEdit } from '~/utils/form-schema';

function normalizeNumberCharacters(value: string): string {
    // These digit blocks all start on a multiple of 16. Convert only
    // equivalent characters, never remove an internal separator.
    return value.replace(/[٠-٩۰-۹０-９]/gu, digit => String(digit.charCodeAt(0) % 16))
        .replace(/[−－]/gu, '-')
        .replaceAll('＋', '+')
        .replace(/[٫．]/gu, '.')
        .replaceAll('，', ',');
}

/** Native listeners forwarded by UInput. Reject a mixed paste as a unit:
 * removing individual characters could silently create a different number. */
export function useNumberInput(onReject: (id: string) => void) {
    const compositionResults = new WeakMap<HTMLInputElement, string>();
    const selections = new WeakMap<HTMLInputElement, [number, number]>();

    return function numberInputAttrs(field: FormField, previousValue: unknown) {
        if (field.type !== 'number') return {};
        const previous = String(previousValue ?? '');
        return {
            onCompositionstart(event: CompositionEvent) {
                const input = event.target as HTMLInputElement;
                compositionResults.delete(input);
                selections.set(input, [input.selectionStart ?? 0, input.selectionEnd ?? 0]);
            },
            onBeforeinputCapture(event: InputEvent) {
                if (event.isComposing) return;
                const input = event.target as HTMLInputElement;
                selections.set(input, [input.selectionStart ?? 0, input.selectionEnd ?? 0]);
            },
            onInputCapture(event: InputEvent) {
                // Nuxt UI emits every input, including provisional IME text.
                if (event.isComposing) {
                    event.stopImmediatePropagation();
                    return;
                }
                const input = event.target as HTMLInputElement;
                // Some keyboards follow compositionend with another input for
                // the same commit. Do not clear the rejection or emit twice.
                const committed = compositionResults.get(input);
                compositionResults.delete(input);
                if (committed === input.value) {
                    event.stopImmediatePropagation();
                    return;
                }
                const selection = selections.get(input);
                selections.delete(input);
                const raw = input.value;
                const caret = input.selectionStart ?? raw.length;
                const normalized = normalizeNumberCharacters(raw);
                const pasted = event.inputType === 'insertFromPaste';
                const value = pasted ? normalized.trim() : normalized;
                const blocked = !acceptsNumberEdit(field, value) && acceptsNumberEdit(field, previous);
                if (blocked) {
                    event.stopImmediatePropagation();
                    input.value = previous;
                    const start = Math.max(0, caret + previous.length - raw.length);
                    input.setSelectionRange(...(selection ?? [start, start] as const));
                    onReject(field.id);
                } else if (value !== raw) {
                    input.value = value;
                    const position = pasted ? Math.max(0, caret - (raw.length - raw.trimStart().length)) : caret;
                    input.setSelectionRange(position, position);
                }
            },
            onCompositionend(event: CompositionEvent) {
                // Some keyboards send no further non-composing input event.
                const input = event.target as HTMLInputElement;
                if (input.value === previous) return;
                input.dispatchEvent(new InputEvent('input', { bubbles: true }));
                compositionResults.set(input, input.value);
            }
        };
    };
}
