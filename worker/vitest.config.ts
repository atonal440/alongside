import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@shared': new URL('../shared', import.meta.url).pathname,
      rrule: new URL('./node_modules/rrule/dist/esm/index.js', import.meta.url).pathname,
      'rrule-internals': new URL('./node_modules/rrule/dist/esm', import.meta.url).pathname,
      valibot: new URL('./node_modules/valibot', import.meta.url).pathname,
      'cloudflare:workers': new URL('./test/helpers/cloudflareWorkersShim.ts', import.meta.url).pathname,
    },
  },
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
    exclude: ['test/workers/**'],
  },
});
