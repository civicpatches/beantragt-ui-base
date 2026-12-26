// Contrast harness for theme documents. The check itself lives in the app
// (`app/utils/theme/theme-check.ts`), because the build runs it on the installation's theme; the gate test and the
// build therefore measure the same way. This file adds what only the tests need: reading the primary plugin's CSS.
export { CONTRAST_PAIRS, measureTheme, type PairResult } from '../../../app/utils/theme/theme-check';
export type { Mode } from '../../../app/utils/theme/product-theme';

/** The custom properties of the primary plugin's CSS (`generatePrimaryThemeCSS`), per mode. */
export function pluginOverrides(css: string): Record<'light' | 'dark', Record<string, string>> {
    const block = (selector: string) => {
        const match = css.match(new RegExp(`${selector}\\s*\\{([^}]*)\\}`, 'u'));
        return Object.fromEntries([...(match?.[1] ?? '').matchAll(/(--[\w-]+)\s*:\s*([^;]+);/gu)].map(entry => [entry[1]!, entry[2]!.trim()]));
    };
    const light = block('html:root');
    return { light, dark: { ...light, ...block('html\\.dark:root') } };
}
