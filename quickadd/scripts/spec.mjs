// Runs the shared quick-add spec (app/app/src/test/resources/quickadd-parse-cases.json) against the Kotlin parser
// compiled to JavaScript. The JVM side is src/jvmTest/.../QuickAddSpecTest.kt; both read the same file.
// Usage: ./gradlew jsNodeProductionLibraryDistribution && node scripts/spec.mjs
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const lib = await import(resolve(here, '../build/dist/js/productionLibrary/quickadd.mjs'));
const parse = lib.parseQuickAdd;
const spec = JSON.parse(readFileSync(resolve(here, '../../app/app/src/test/resources/quickadd-parse-cases.json'), 'utf8'));

const failures = [];
for (const c of spec.cases) {
  const p = JSON.parse(parse(c.in, c.now ?? spec.now));
  const actual = [p.date, p.time, p.recurrence, p.rest];
  const expected = [c.date ?? null, c.time ?? null, c.recurrence ?? null, c.rest ?? null];
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    failures.push(`${c.in}  [now ${c.now ?? spec.now}]\n    expected ${JSON.stringify(expected)}\n    actual   ${JSON.stringify(actual)}`);
  }
}
console.log(`${spec.cases.length - failures.length} of ${spec.cases.length} spec cases pass on JS`);
if (failures.length) {
  console.log(failures.join('\n'));
  process.exit(1);
}
