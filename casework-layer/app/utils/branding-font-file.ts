import {
    BRANDING_FONT_FAMILY_PATTERN,
    BRANDING_FONT_MAX_BYTES,
    BRANDING_FONT_WEIGHTS,
    type BrandingFontDescriptor
} from '#shared/jurisdiction-branding';

export const BRANDING_FONT_WEIGHT_ITEMS = BRANDING_FONT_WEIGHTS.map((value, index) => ({
    value,
    label: `${value} ${['Thin', 'ExtraLight', 'Light', 'Regular', 'Medium', 'SemiBold', 'Bold', 'ExtraBold', 'Black'][index]}`
}));

export function guessBrandingFont(name: string): BrandingFontDescriptor & { family: string } {
    const stem = name.replace(/\.woff2$/iu, '');
    const compact = stem.toLowerCase().replace(/[-_ ]/gu, '');
    const weightName = /(?:extralight|semibold|extrabold|thin|light|regular|medium|bold|black)(?=italic$|$)/u.exec(compact)?.[0];
    const weight = BRANDING_FONT_WEIGHT_ITEMS.find(item => item.label.split(' ')[1]?.toLowerCase() === weightName)?.value ?? 400;
    return {
        family: (stem.split(/[-_]/u)[0] ?? '').replace(/[^A-Za-z0-9 ]/gu, '').trim().slice(0, 64).trimEnd(),
        weight,
        style: /italic$/u.test(compact) ? 'italic' : 'normal'
    };
}

export function validBrandingFontFamily(family: string): boolean {
    return BRANDING_FONT_FAMILY_PATTERN.test(family);
}

export function brandingFontFileError(file: Pick<File, 'name' | 'size'>): 'fontTypeError' | 'fontSizeError' | undefined {
    if (!/\.woff2$/iu.test(file.name)) return 'fontTypeError';
    if (file.size > BRANDING_FONT_MAX_BYTES) return 'fontSizeError';
}

export function hasBrandingFontHeader(bytes: ArrayBuffer): boolean {
    return bytes.byteLength >= 4 && new DataView(bytes).getUint32(0) === 0x774f4632;
}
