import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
    resolve: {
        alias: {
            '#shared': fileURLToPath(new URL('shared', import.meta.url)),
            '~~': fileURLToPath(new URL('.', import.meta.url)),
            '~': fileURLToPath(new URL('app', import.meta.url))
        }
    },
    test: {
        include: ['tests/unit/**/*.test.ts']
    }
});
