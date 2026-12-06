import { cloudflareTest } from '@cloudflare/vitest-pool-workers';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [
    cloudflareTest({
      // The AI binding in wrangler.toml is remote-only; tests inject a fake instead of logging in to Cloudflare.
      remoteBindings: false,
      wrangler: { configPath: './wrangler.toml' },
      miniflare: {
        bindings: {
          STORAGE_BACKEND: 'do',
        },
      },
    }),
  ],
  resolve: {
    alias: {
      '@shared': new URL('../shared', import.meta.url).pathname,
      rrule: new URL('./node_modules/rrule/dist/esm/index.js', import.meta.url).pathname,
      'rrule-internals': new URL('./node_modules/rrule/dist/esm', import.meta.url).pathname,
      valibot: new URL('./node_modules/valibot', import.meta.url).pathname,
      'drizzle-orm': new URL('./node_modules/drizzle-orm', import.meta.url).pathname,
    },
  },
  test: {
    include: ['test/workers/**/*.workers.test.ts'],
  },
});
