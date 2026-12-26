import { useSingleJurisdiction } from '~/composables/useSingleJurisdiction';
import {
    publicLoginPath,
    publicWorkspaceFromRoute,
    publicWorkspacePath
} from '~/utils/public-form-path';
import { useGlobalMaintenance } from '~/composables/useGlobalMaintenance';
import { registerUnauthorizedApiErrorHandler } from '~/composables/api/useErrorHandler';

export interface StaffSessionRoute {
    path?: string
    fullPath?: string
    params?: Record<string, unknown>
}

export interface StaffSessionLoginTarget {
    path: string
    query: {
        redirect: string
        session_expired?: '1'
    }
}

type StaffFetchRequest = Parameters<typeof $fetch>[0];
type StaffFetchOptions = Parameters<typeof $fetch>[1];

let redirectPromise: Promise<unknown> | null = null;

function statusFromError(error: unknown): number | null {
    const candidate = (error ?? {}) as {
        statusCode?: unknown
        status?: unknown
        response?: { status?: unknown }
        data?: { statusCode?: unknown }
    };
    const status = candidate.statusCode
      ?? candidate.status
      ?? candidate.response?.status
      ?? candidate.data?.statusCode;
    return typeof status === 'number' ? status : null;
}

function cleanRoutePath(route: StaffSessionRoute): string {
    return (route.path || route.fullPath || '/').split('?')[0] || '/';
}

export function isStaffSessionRoute(route: StaffSessionRoute, singleJurisdiction = ''): boolean {
    const path = cleanRoutePath(route);
    const workspace = publicWorkspaceFromRoute({ ...route, path }, singleJurisdiction, true);
    const prefix = publicWorkspacePath(workspace);
    if (prefix && !path.toLowerCase().startsWith(`${prefix}/`)) return false;
    return /^\/(?:admin|dashboard)(?:\/|$)/iu.test(path.slice(prefix.length));
}

export function staffSessionLoginTarget(route: StaffSessionRoute, singleJurisdiction = ''): StaffSessionLoginTarget {
    return {
        path: publicLoginPath(publicWorkspaceFromRoute({ ...route, path: cleanRoutePath(route) }, singleJurisdiction, true)),
        query: {
            redirect: route.fullPath || route.path || '/'
        }
    };
}

export function expiredStaffSessionLoginTarget(route: StaffSessionRoute, singleJurisdiction = ''): StaffSessionLoginTarget {
    const target = staffSessionLoginTarget(route, singleJurisdiction);
    return {
        ...target,
        query: {
            ...target.query,
            session_expired: '1'
        }
    };
}

export function staffSessionRedirectTarget(
    error: unknown,
    route: StaffSessionRoute,
    singleJurisdiction = ''
): StaffSessionLoginTarget | null {
    if (statusFromError(error) !== 401 || !isStaffSessionRoute(route, singleJurisdiction)) return null;
    return expiredStaffSessionLoginTarget(route, singleJurisdiction);
}

export async function redirectStaffSessionOnUnauthorized(
    error: unknown,
    route?: StaffSessionRoute
): Promise<boolean> {
    if (statusFromError(error) !== 401) return false;
    const target = staffSessionRedirectTarget(error, route ?? useRoute(), useSingleJurisdiction());
    if (!target) return false;
    useAuth().expireSession();
    if (!redirectPromise) {
        redirectPromise = Promise.resolve(navigateTo(target, { replace: true }));
    }
    try {
        await redirectPromise;
    } finally {
        redirectPromise = null;
    }
    return true;
}

export function installStaffSessionErrorHandler(): void {
    registerUnauthorizedApiErrorHandler((error, route) => {
        if (!staffSessionRedirectTarget(error, route)) return false;
        void redirectStaffSessionOnUnauthorized(error, route).catch(() => {});
        return true;
    });
}

export async function staffFetch<T>(
    request: StaffFetchRequest,
    options?: StaffFetchOptions
): Promise<T> {
    try {
        return options === undefined
            ? await $fetch<T>(request)
            : await $fetch<T>(request, options);
    } catch (error: unknown) {
        const unauthorizedRedirected = await redirectStaffSessionOnUnauthorized(error);
        if (!unauthorizedRedirected) {
            await useGlobalMaintenance().handleRequestError(error);
        }
        throw error;
    }
}
