import type { H3Event } from 'h3';

/** Adds the runtime workspace scope to a Drupal path in single mode. */
export function withSingleJurisdictionQuery(event: H3Event, path: string, params = new URLSearchParams()): string {
    const jurisdiction = useRuntimeConfig(event).public?.singleJurisdiction;
    if (jurisdiction) params.set('jurisdiction', jurisdiction);
    const query = params.toString();
    return query ? `${path}?${query}` : path;
}
