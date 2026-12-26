import {
    BRANDING_FONT_FAMILY_PATTERN,
    BRANDING_FONT_FILENAME_PATTERN,
    BRANDING_FONT_MAX_FACES,
    BRANDING_FONT_ROLES,
    BRANDING_FONT_WEIGHTS,
    brandingFontPath,
    brandingFontSlot,
    type BrandingFontRole
} from '#shared/jurisdiction-branding';
import { normalizePublicJurisdictionSlug, type PublicJurisdictionConfig } from './public-jurisdiction-config';

export function generatePublicFontCSS(fonts: NonNullable<PublicJurisdictionConfig['theme']>['fonts'], rawSlug: unknown): string {
    const slug = normalizePublicJurisdictionSlug(rawSlug);
    if (!slug || !fonts) return '';

    const css: string[] = [];
    const families: Partial<Record<BrandingFontRole, string>> = {};
    for (const role of BRANDING_FONT_ROLES) {
        const assignment = fonts[role];
        if (!assignment || typeof assignment.family !== 'string' || !assignment.family.trim()
          || !BRANDING_FONT_FAMILY_PATTERN.test(assignment.family) || !Array.isArray(assignment.faces)) continue;
        // Two roles can use the same advertised name with different files.
        const family = `"bea-${role} ${assignment.family}"`;
        const descriptors = new Set<string>();
        for (const face of assignment.faces.slice(0, BRANDING_FONT_MAX_FACES)) {
            if (!face || typeof face.url !== 'string' || !BRANDING_FONT_WEIGHTS.includes(face.weight)
              || (face.style !== 'normal' && face.style !== 'italic')) continue;
            const filename = face.url.split('/').at(-1);
            if (!filename || !BRANDING_FONT_FILENAME_PATTERN.test(filename)) continue;
            const path = brandingFontPath(slug, filename.slice(0, -6));
            if (face.url !== path || descriptors.has(brandingFontSlot(face))) continue;
            descriptors.add(brandingFontSlot(face));
            css.push(`@font-face { font-family: ${family}; src: url("${path}") format("woff2"); font-weight: ${face.weight}; font-style: ${face.style}; font-display: swap; }`);
        }
        if (descriptors.size) families[role] = family;
    }

    if (families.body) {
        css.push(`@layer base { body { --bea-font-body: ${families.body}, var(--font-sans, sans-serif); font-family: var(--bea-font-body); } }`);
    }
    if (families.heading || families.body) {
        const headingStack = [families.heading, 'var(--bea-installation-font-heading, sans-serif)'].filter(Boolean).join(', ');
        css.push(`@layer base { h1, h2, h3, h4, h5, h6 { font-family: ${headingStack}; } }`);
    }
    return css.join('\n');
}
