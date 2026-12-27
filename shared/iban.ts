/** The shape Drupal accepts too: country, check digits, account; spaces are fine. */
const IBAN_SHAPE = /^[A-Za-z]{2}[0-9]{2}[A-Za-z0-9 ]{11,30}$/u;

/** ISO 13616 check digits (mod 97) of an IBAN without separators. */
export function hasValidIbanCheckDigits(compact: string): boolean {
    let remainder = 0;
    for (const char of (compact.slice(4) + compact.slice(0, 4)).toUpperCase()) {
        const digits = /\d/.test(char) ? char : String(char.charCodeAt(0) - 55);
        for (const digit of digits) remainder = (remainder * 10 + Number(digit)) % 97;
    }
    return remainder === 1;
}

export function hasIbanShape(value: string): boolean {
    return IBAN_SHAPE.test(value);
}

/** Same rule as PublicFieldContract::isValidIban() in Drupal. */
export function isValidIban(value: string): boolean {
    return hasIbanShape(value) && hasValidIbanCheckDigits(value.replaceAll(' ', ''));
}
