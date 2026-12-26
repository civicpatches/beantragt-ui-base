import {
    BRANDING_FONT_MAX_FACES,
    BRANDING_FONT_ROLES,
    BRANDING_FONT_WEIGHTS,
    brandingFontSlot,
    type BrandingFontDescriptor,
    type BrandingFontFamilies,
    type BrandingFontRole
} from '#shared/jurisdiction-branding';

export interface StoredBrandingFont extends BrandingFontDescriptor {
    hash: string
    originalName?: string
    size?: number
}

export interface BrandingFontCut extends BrandingFontDescriptor {
    id: string
    hash?: string
    originalName?: string
    size?: number
    file?: File
    bytes?: ArrayBuffer
}

export interface BrandingFontDraft {
    name: string
    cuts: BrandingFontCut[]
}

export type StoredBrandingFonts = BrandingFontFamilies<StoredBrandingFont>;
export type BrandingFontDrafts = Record<BrandingFontRole, BrandingFontDraft>;

export function brandingFontDrafts(fonts?: StoredBrandingFonts): BrandingFontDrafts {
    return Object.fromEntries(BRANDING_FONT_ROLES.map(role => [role, {
        name: fonts?.[role]?.family ?? '',
        cuts: (fonts?.[role]?.faces ?? []).map((face, index) => ({ ...face, id: `stored-${index}` }))
    }])) as BrandingFontDrafts;
}

export function brandingFontDraftSignature(fonts: BrandingFontDrafts): string {
    return JSON.stringify(BRANDING_FONT_ROLES.map(role => [fonts[role].name, fonts[role].cuts.map(cut => [
        cut.hash, cut.weight, cut.style, cut.file ? cut.id : null
    ])]));
}

export function brandingFontAssignments(fonts: BrandingFontDrafts): StoredBrandingFonts {
    const assignments: StoredBrandingFonts = {};
    for (const role of BRANDING_FONT_ROLES) {
        const { name, cuts } = fonts[role];
        if (cuts.length > 0) {
            assignments[role] = {
                family: name.trim(),
                faces: cuts.map(({ hash, weight, style }) => {
                    if (!hash) throw new Error('Font upload did not return a hash');
                    return { hash, weight, style };
                })
            };
        }
    }
    return assignments;
}

/** A POST immediately assigns its face. Keep every hash the final PATCH still needs. */
export function brandingFontUploadDescriptor(
    stored: StoredBrandingFonts,
    drafts: BrandingFontDrafts,
    role: BrandingFontRole,
    cut: BrandingFontDescriptor
): BrandingFontDescriptor | undefined {
    const faces = stored[role]?.faces ?? [];
    const desiredHashes = new Set(BRANDING_FONT_ROLES.flatMap(key => drafts[key].cuts.map(face => face.hash)));
    const storedHashes = BRANDING_FONT_ROLES.flatMap(key => stored[key]?.faces.map(face => face.hash) ?? []);
    const replaceable = faces.filter(face => !desiredHashes.has(face.hash)
      || storedHashes.filter(hash => hash === face.hash).length > 1);
    const occupied = new Set(faces.map(brandingFontSlot));
    const desiredSlot = brandingFontSlot(cut);
    if (replaceable.some(face => brandingFontSlot(face) === desiredSlot)) return cut;
    if (faces.length < BRANDING_FONT_MAX_FACES) {
        if (!occupied.has(desiredSlot)) return cut;
        for (const weight of BRANDING_FONT_WEIGHTS) {
            const descriptor = { weight, style: 'normal' } as const;
            if (!occupied.has(brandingFontSlot(descriptor))) return descriptor;
        }
    }
    return replaceable[0];
}
