import { parseUiMode } from './mode.mjs';
import { parseSingleJurisdiction } from './single-jurisdiction.mjs';

try {
    parseUiMode(process.env.BEANTRAGT_UI_MODE);
    parseSingleJurisdiction(process.env.NUXT_PUBLIC_SINGLE_JURISDICTION, process.env.NUXT_PUBLIC_DEFAULT_WORKSPACE);
} catch (error) {
    console.error(error.message);
    process.exit(1);
}
await import('../../.output/server/index.mjs');
