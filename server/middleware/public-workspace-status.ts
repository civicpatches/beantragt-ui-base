import type { H3Event } from 'h3';
import { createRouterMatcher } from 'vue-router';
import { pages } from '#ui-mode-manifest';
import { RESERVED_TOP_LEVEL_SEGMENTS } from '../../scripts/ui-mode/workspace-route-segments.mjs';
import { appBasePath } from '#shared/app-base-path';
import { publicStartPath, publicWorkspaceFromRoute, publicWorkspacePath } from '../../app/utils/public-form-path';
import {
    isPublicWorkspaceDocumentRequest,
    publicWorkspaceRouteExists,
    publicWorkspaceRouteScope
} from '../utils/public-workspace-route';
import { checkRateLimit, getClientIp } from '../utils/rate-limit';

const singleJurisdictionMatcher = createRouterMatcher(pages
    .filter(page => !page.path.startsWith('/:workspace/:organisation'))
    .map(page => ({ path: page.path, name: page.path, component: {} })), {});
const rootRoute = { path: '/', params: {}, name: undefined, matched: [], meta: {} };
const missingJurisdictionLogs = new Map<string, number>();
const UNSCOPED_ROUTES = /^\/(?:api|auth\/sso|confirm|demo(?:-access)?|maintenance|workspace)(?:\/|$)/iu;
const STATUS_TOKEN_ROUTE = /\/form\/[^/]+\/status\/[^/]+(?:\/|$)/iu;

async function singleJurisdictionDocument(event: H3Event, pathname: string, singleJurisdiction: string) {
    if (STATUS_TOKEN_ROUTE.test(pathname) || /^\/confirm\/[^/]+/iu.test(pathname)) {
        setHeader(event, 'Referrer-Policy', 'same-origin');
    }
    if (UNSCOPED_ROUTES.test(pathname)) return;

    const route = singleJurisdictionMatcher.resolve({ path: pathname }, rootRoute);
    if (!route.name) return invalidWorkspaceResponse(event);

    const { organisationSlug } = publicWorkspaceFromRoute(route, singleJurisdiction);
    if (route.name.toString().startsWith('/:workspace')
      && (!organisationSlug || RESERVED_TOP_LEVEL_SEGMENTS.has(organisationSlug)
        || organisationSlug === 'tenant-reserved')) {
        return invalidWorkspaceResponse(event);
    }

    checkRateLimit(getClientIp(event), 'workspace_document', event);

    const jurisdiction = { valid: true as const, jurisdictionSlug: singleJurisdiction, organisationSlug: null };
    if (!await publicWorkspaceRouteExists(jurisdiction)) {
        const now = Date.now();
        if (now >= (missingJurisdictionLogs.get(singleJurisdiction) ?? 0)) {
            missingJurisdictionLogs.set(singleJurisdiction, now + 60_000);
            console.warn('[single-jurisdiction] Configured public jurisdiction could not be found.');
        }
        return invalidWorkspaceResponse(event);
    }
    if (organisationSlug && !await publicWorkspaceRouteExists({ ...jurisdiction, organisationSlug })) {
        return invalidWorkspaceResponse(event);
    }
}

function setNotFoundHeaders(event: H3Event): void {
    setResponseStatus(event, 404, 'Workspace not found');
    setHeader(event, 'Cache-Control', 'private, no-store, max-age=0');
}

/** A slug that can never be a municipality: no app page, a plain answer. */
function invalidWorkspaceResponse(event: H3Event): string {
    setNotFoundHeaders(event);
    setHeader(event, 'Content-Type', 'text/html;charset=utf-8');

    return '<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Seite nicht gefunden</title></head><body><h1>Seite nicht gefunden</h1><p><a href="/">Zur Startseite</a></p></body></html>';
}

/**
 * Unknown municipalities and organisations.
 *
 * The status stays 404 and the answer is never cached. Instead of a bare
 * English HTML page, the app itself answers: on the start path the start
 * page finds no forms and shows "not found" inside the normal frame in the
 * page language (`app/error.vue`); every other path of the unknown
 * workspace is sent there first, so no login or form page renders under a
 * municipality name that does not exist.
 */
export default defineEventHandler(async (event) => {
    const url = getRequestURL(event);
    const method = getMethod(event);
    const accept = getHeader(event, 'accept');
    const config = useRuntimeConfig(event);
    const base = config.app.baseURL.replace(/\/$/u, '');
    if (base && url.pathname !== base && !url.pathname.startsWith(`${base}/`)) return;
    const pathname = url.pathname.slice(base.length) || '/';

    if (!isPublicWorkspaceDocumentRequest(method, pathname, accept)) return;

    const singleJurisdiction = config.public?.singleJurisdiction;
    if (singleJurisdiction) return singleJurisdictionDocument(event, pathname, singleJurisdiction);

    const scope = publicWorkspaceRouteScope(pathname);
    if (!scope) return;

    if (!scope.valid) {
        return invalidWorkspaceResponse(event);
    }

    checkRateLimit(getClientIp(event), 'workspace_document', event);

    const exists = await publicWorkspaceRouteExists(scope);
    if (exists) return;

    const startPath = publicStartPath(scope);
    const path = (pathname.replace(/\/+$/u, '') || '/').toLowerCase();
    if (path !== publicWorkspacePath(scope) && path !== startPath) {
        setHeader(event, 'Cache-Control', 'private, no-store, max-age=0');
        return sendRedirect(event, appBasePath(base, startPath), 302);
    }

    // Falls through to the app document with status 404 (the Nuxt renderer
    // keeps the status a middleware set).
    setNotFoundHeaders(event);
});
