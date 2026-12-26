import type { ComputedRef } from 'vue';
import { brandingFaviconDataUrl } from '#shared/jurisdiction-branding';
import { generatePublicFontCSS } from '~/utils/public-branding';
import { generateJurisdictionThemeCSS } from '~/utils/public-theme';

/** The normal and error frames load the same public config for the active workspace. */
export function usePublicPrimaryTheme(slug: ComputedRef<string | null | undefined>, showBranding?: ComputedRef<boolean>) {
    const { config } = usePublicJurisdictionConfig(slug);
    const { jurisdictionThemeContrast } = useRuntimeConfig().public;
    useHead(() => {
        if (!config.value) return { style: [] };
        const theme = config.value.theme;
        const isCitizen = showBranding?.value ?? true;
        // Keep the municipality's house primary colour in both the citizen portal and the admin dashboard so the
        // workspace branding stays consistent, while secondary/neutral palettes, fonts and favicon stay citizen-only.
        const colors = generateJurisdictionThemeCSS(
            isCitizen ? theme : { primary: theme?.primary },
            jurisdictionThemeContrast
        );
        const fonts = isCitizen ? generatePublicFontCSS(theme?.fonts, slug.value) : '';
        const favicon = isCitizen ? brandingFaviconDataUrl(theme?.faviconDataUrl) : undefined;
        const css = [colors, fonts].filter(Boolean).join('\n');
        return {
            style: [{
                id: 'beantragt-primary-theme',
                tagPosition: 'bodyClose',
                // Non-empty placeholder guarantees Unhead overrides the SSR neutral platformPrimaryCSS tag during
                // hydration even when a jurisdiction has no custom primary colour configured.
                innerHTML: css || '/* installation */'
            }],
            link: favicon
                ? [{
                    key: 'beantragt-favicon',
                    rel: 'icon',
                    type: favicon.startsWith('data:image/png;') ? 'image/png' : 'image/svg+xml',
                    href: favicon
                }]
                : []
        };
    });
}
