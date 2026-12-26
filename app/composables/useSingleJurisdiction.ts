/** The value comes from the running Nitro server's public runtime config. */
export function useSingleJurisdiction(): string {
    return useRuntimeConfig().public?.singleJurisdiction || '';
}
