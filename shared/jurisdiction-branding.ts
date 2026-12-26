export const BRANDING_FONT_ROLES = ['heading', 'body'] as const;
export const BRANDING_FONT_WEIGHTS = [100, 200, 300, 400, 500, 600, 700, 800, 900] as const;
export const BRANDING_FONT_MAX_FACES = 4;
export const BRANDING_FONT_MAX_BYTES = 512 * 1024;
export const BRANDING_FAVICON_MAX_BYTES = 100 * 1024;

export type BrandingFontRole = (typeof BRANDING_FONT_ROLES)[number];
export type BrandingFontWeight = (typeof BRANDING_FONT_WEIGHTS)[number];
export type BrandingFontStyle = 'normal' | 'italic';

export interface BrandingFontDescriptor {
    weight: BrandingFontWeight
    style: BrandingFontStyle
}

export type BrandingFontFamilies<Face extends BrandingFontDescriptor> = Partial<Record<BrandingFontRole, {
    family: string
    faces: Face[]
}>>;

export const BRANDING_FONT_FAMILY_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9 ]{0,62}[A-Za-z0-9])?$/u;
export const BRANDING_FONT_HASH_PATTERN = /^[a-f0-9]{64}$/u;
export const BRANDING_FONT_FILENAME_PATTERN = /^[a-f0-9]{64}\.woff2$/u;

export function brandingFontPath(slug: string, hash: string): string {
    return `/api/v1/jurisdictions/${encodeURIComponent(slug)}/fonts/${hash}.woff2`;
}

export function brandingFontSlot({ weight, style }: BrandingFontDescriptor): string {
    return `${weight}:${style}`;
}

export function brandingFaviconDataUrl(value: unknown): string | undefined {
    if (typeof value !== 'string' || value.length > Math.ceil(BRANDING_FAVICON_MAX_BYTES / 3) * 4 + 30) return;
    return /^data:image\/(?:png|svg\+xml);base64,[A-Za-z0-9+/]+={0,2}$/u.test(value) ? value : undefined;
}
