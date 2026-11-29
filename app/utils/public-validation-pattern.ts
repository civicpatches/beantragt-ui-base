/**
 * The custom validation pattern of a public form field, with the rules Drupal applies on submit
 * (PublicFieldContract::validationPattern and PublicApplicationSubmissionValidator):
 *
 * - a stored `validation.pattern` is published and applied only when it is a non-empty string of at
 *   most 160 bytes (UTF-8, PHP `strlen`); a longer one is neither published nor applied;
 * - it is a PCRE pattern without delimiters, matched unanchored in UTF-8 mode, so a pattern that has
 *   to cover the whole answer carries its own `^` and `$` (unlike the HTML `pattern` attribute);
 * - it applies to a non-empty string answer after PHP `trim` (space, tab, line breaks, NUL, vertical tab).
 *
 * The browser runs the pattern with `new RegExp(pattern, 'u')`. A pattern that does not compile in
 * JavaScript (PCRE-only syntax such as `(?i)` or possessive quantifiers) is not checked here: the
 * citizen is not blocked and Drupal decides on submit. Only the citizen page runs these patterns;
 * the Nuxt server never does, as JavaScript has no match limit.
 */
export const MAX_PUBLIC_VALIDATION_PATTERN_BYTES = 160;

const MAX_COMPILED_PATTERNS = 64;
const compiledPatterns = new Map<string, RegExp | null>();
const utf8 = new TextEncoder();

/** The stored pattern the public projection publishes and Drupal applies, or undefined. */
export function publicValidationPattern(validation: unknown): string | undefined {
    if (!validation || typeof validation !== 'object' || Array.isArray(validation)) return undefined;
    const pattern = (validation as Record<string, unknown>).pattern;
    return typeof pattern === 'string'
      && pattern !== ''
      && utf8.encode(pattern).length <= MAX_PUBLIC_VALIDATION_PATTERN_BYTES
        ? pattern
        : undefined;
}

/** PHP `trim()` with its default characters, as Drupal trims an answer before the pattern. */
function phpTrim(value: string): string {
    // eslint-disable-next-line no-control-regex
    return value.replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/gu, '');
}

/**
 * Drupal wraps the pattern in `/.../u` after replacing every `/` with `\/`. A slash the pattern
 * already escapes (`\/`) then becomes `\\/`, which ends the PCRE pattern early, so Drupal cannot
 * compile it. Such a pattern is left to Drupal like any other that the browser cannot mirror.
 */
const SLASH_ESCAPED_BY_PATTERN = /(?:^|[^\\])(?:\\\\)*\\\//u;

/**
 * PHP's `/u` also turns on Unicode properties, so `\w`, `\b` and `\d` match letters and digits
 * of every script there, while JavaScript keeps them ASCII. `\d` and `\D` are rewritten to the
 * same Unicode class (`\p{Nd}`); a word class or word boundary depends on the PCRE version, so a
 * pattern with `\w`, `\W`, `\b` or `\B` is left to Drupal.
 */
const WORD_ESCAPE = /(?:^|[^\\])(?:\\\\)*\\[wWbB]/u;
const DIGIT_ESCAPE = /(?<!\\)((?:\\\\)*)\\([dD])/gu;

function browserPattern(pattern: string): string | null {
    if (SLASH_ESCAPED_BY_PATTERN.test(pattern) || WORD_ESCAPE.test(pattern)) return null;
    return pattern.replace(DIGIT_ESCAPE, (_, pairs: string, letter: string) => `${pairs}\\${letter === 'd' ? 'p' : 'P'}{Nd}`);
}

function compiledPattern(pattern: string): RegExp | null {
    if (compiledPatterns.has(pattern)) return compiledPatterns.get(pattern) ?? null;
    let regex: RegExp | null = null;
    const source = browserPattern(pattern);
    if (source !== null) {
        try {
            regex = new RegExp(source, 'u');
        } catch {
            regex = null;
        }
    }
    if (compiledPatterns.size >= MAX_COMPILED_PATTERNS) compiledPatterns.clear();
    compiledPatterns.set(pattern, regex);
    return regex;
}

/**
 * Whether an answer fails a published pattern, as far as the browser can tell. False for an empty
 * answer (after trimming) and for a pattern that does not compile in JavaScript.
 */
export function failsPublicValidationPattern(pattern: string, value: string): boolean {
    const trimmed = phpTrim(value);
    if (trimmed === '') return false;
    const regex = compiledPattern(pattern);
    return regex !== null && !regex.test(trimmed);
}
