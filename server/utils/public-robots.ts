const INTERNAL_PREFIXES = [
    '/api',
    '/auth',
    '/_nuxt/',
    '/_nuxt_icon/',
    '/__nuxt',
    '/_i18n/',
    '/@vite/',
    '/__vite_ping'
];

/** Static files actually shipped in `public/`. Anything else file-shaped gets a real 404. */
const SHIPPED_PUBLIC_FILES = new Set([
    '/favicon.ico',
    '/favicon.svg',
    '/apple-touch-icon.png',
    '/brand/beantragt-logo.svg',
    '/brand/beantragt-logo-dark.svg',
    '/brand/beantragt-mark.svg',
    '/brand/beantragt-mark-dark.svg',
    '/brand/civic-patches-logo.svg',
    '/brand/civic-patches-logo-dark.svg'
]);

/** Closed staff page probes in citizen mode stay on the ui-mode middleware. */
const ADMIN_DOCUMENT_PROBE_RE = /^(?:\/[^/]+){0,2}\/admin(?:\/.*)?\/(?:index\.html?|_payload\.json)$/iu;

const UNKNOWN_FILE_EXT_RE = /\.(?:txt|json|xml|yaml|yml|toml|ini|env|webmanifest|css|js|mjs|cjs|map|png|jpe?g|gif|svg|ico|webp|avif|woff2?|ttf|otf|eot|pdf|zip|gz|tar|php|aspx?|jsp|cgi|html?)$/iu;

/**
 * Generates an RFC 9309 robots.txt response. Production portals allow public
 * citizen pages by default while keeping staff, auth and API paths disallowed;
 * non-indexed deployments such as the demo disallow all crawling.
 */
export function buildRobotsTxt(noindex: boolean): string {
    if (noindex) {
        return 'User-agent: *\nDisallow: /\n';
    }

    return [
        'User-agent: *',
        'Allow: /',
        'Disallow: /admin',
        'Disallow: /*/admin$',
        'Disallow: /*/admin/',
        'Disallow: /api/',
        'Disallow: /auth/',
        'Disallow: /*/auth/',
        'Disallow: /confirm/',
        'Disallow: /workspace/',
        'Disallow: /status',
        'Disallow: /*/status$',
        'Disallow: /*/status/',
        'Disallow: /meine-antraege',
        'Disallow: /*/meine-antraege',
        'Disallow: /meine-daten',
        'Disallow: /*/meine-daten',
        'Disallow: /demo-access',
        'Disallow: /demo/'
    ].join('\n') + '\n';
}

/**
 * Identifies non-page probes (`/.well-known/*`, `/llms.txt`, `/llms-full.txt`,
 * unknown file-like paths) that must answer 404 instead of the SPA HTML shell.
 */
export function isUnknownNonPagePath(pathname: string): boolean {
    const clean = pathname.split('?')[0] || '/';
    if (clean === '/' || clean === '/robots.txt') return false;
    if (SHIPPED_PUBLIC_FILES.has(clean)) return false;

    for (const prefix of INTERNAL_PREFIXES) {
        if (prefix.endsWith('/')) {
            if (clean.startsWith(prefix)) return false;
        } else if (clean === prefix || clean.startsWith(`${prefix}/`)) {
            return false;
        }
    }

    if (ADMIN_DOCUMENT_PROBE_RE.test(clean)) return false;

    const lower = clean.toLowerCase();
    const trimmed = lower.replace(/\/+$/u, '');
    if (trimmed === '/.well-known' || lower.startsWith('/.well-known/')) return true;
    if (trimmed === '/llms.txt' || trimmed === '/llms-full.txt') return true;

    const lastSegment = clean.slice(clean.lastIndexOf('/') + 1);
    return Boolean(lastSegment) && UNKNOWN_FILE_EXT_RE.test(lastSegment);
}
