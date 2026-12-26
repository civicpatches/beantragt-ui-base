import type { H3Event } from 'h3';
import { appBasePath } from '#shared/app-base-path';
import { legacySingleJurisdictionTarget } from '../../app/utils/public-form-path';
import { isPublicWorkspaceDocumentRequest } from './public-workspace-route';

export function redirectLegacySingleJurisdiction(event: H3Event): string | undefined {
    const config = useRuntimeConfig(event);
    const singleJurisdiction = config.public?.singleJurisdiction;
    if (!singleJurisdiction) return;

    const base = config.app.baseURL.replace(/\/$/u, '');
    const requestTarget = event.node.req.originalUrl || event.node.req.url || event.path;
    const pathname = requestTarget.split(/[?#]/u, 1)[0] || '/';
    if (base && pathname !== base && !pathname.startsWith(`${base}/`)) return;
    if (!isPublicWorkspaceDocumentRequest(getMethod(event), pathname.slice(base.length) || '/', getHeader(event, 'accept'))) return;

    // Validate the original target before the router normalizes separators
    // and dot segments. No status token is copied into the response body.
    const target = legacySingleJurisdictionTarget(requestTarget.slice(base.length), singleJurisdiction);
    if (target === undefined) return;

    setHeader(event, 'Cache-Control', 'no-store');
    setHeader(event, 'Referrer-Policy', 'same-origin');
    if (target === null) {
        setResponseStatus(event, 404, 'Workspace not found');
    } else {
        setResponseStatus(event, 301);
        setHeader(event, 'Location', appBasePath(base, target));
    }
    return '';
}
