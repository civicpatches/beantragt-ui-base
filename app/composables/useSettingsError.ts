/**
 * Parse a settings-proxy error into the pieces the settings pages need:
 *  - `status`  HTTP status (401 means the session has expired).
 *  - `field`   Backend contract field key (platformName, primaryColor, ...),
 *              forwarded by the proxy only for 4xx validation responses.
 *  - `detail`  Backend-authored, already-localized validation message.
 *
 * The proxy exposes `{ statusCode, data: { code, detail?, field? } }` in its
 * response body. `$fetch` adds the body as `error.data`.
 */
export interface SettingsErrorInfo {
    status: number | null
    field: string | null
    code: string | null
    detail: string | null
}

interface SettingsErrorPayload {
    statusCode?: number
    field?: unknown
    detail?: unknown
    code?: unknown
}

export function parseSettingsError(e: unknown): SettingsErrorInfo {
    const err = (e ?? {}) as {
        statusCode?: number
        status?: number
        response?: { status?: number }
        data?: SettingsErrorPayload & { data?: SettingsErrorPayload }
    };
    const data = err.data?.data ?? err.data;
    const status = err.statusCode
      ?? err.status
      ?? err.response?.status
      ?? err.data?.statusCode
      ?? null;

    return {
        status: typeof status === 'number' ? status : null,
        field: typeof data?.field === 'string' ? data.field : null,
        code: typeof data?.code === 'string' ? data.code : null,
        detail: data && typeof data.detail === 'string' ? data.detail : null
    };
}
