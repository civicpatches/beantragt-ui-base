import { removeExpiredFormDeviceSaves } from '~/utils/form-device-save';

/** Clears form entries saved on this device once their days are over, whichever page is opened. */
export default defineNuxtPlugin(() => {
    if (useRoute().query.embed !== 'true') removeExpiredFormDeviceSaves();
});
