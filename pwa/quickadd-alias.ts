import { existsSync } from 'node:fs';
import path from 'node:path';

// The shared Kotlin quick-add parser, compiled by `npm run build:quickadd` (needs a JDK). Without it the PWA still runs:
// the alias points at a stub that throws when called, and capture keeps the typed text as the title. Anything that
// ships (CI, deploy) sets REQUIRE_QUICKADD=1 so a missing build fails loudly instead of shipping the stub.
const built = path.resolve(__dirname, '../quickadd/build/dist/js/productionLibrary/quickadd.mjs');
const stub = path.resolve(__dirname, 'src/quickadd/missing-parser.ts');

export function quickAddAlias(): string {
  if (existsSync(built)) return built;
  if (process.env['REQUIRE_QUICKADD']) throw new Error('REQUIRE_QUICKADD is set but quickadd/ has not been built (npm run build:quickadd).');
  return stub;
}
