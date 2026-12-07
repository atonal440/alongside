#!/usr/bin/env node
// Create the Web Push (VAPID) key pair and store it as Worker secrets.
//
//   npm run push:keys -- --subject https://alongside.example.workers.dev
//   npm run push:keys -- --subject mailto:you@example.com --local   (writes worker/.dev.vars)
//   npm run push:keys -- --subject ... --dry-run                     (prints what it would set)
//
// The subject is the contact the push services see: an https: URL or a mailto: address.
// The private key goes straight to `wrangler secret put` (or .dev.vars with --local) and is
// never printed. Making a new pair turns off every enrolled browser: each has to enable
// notifications again in Settings.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const workerDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const flags = new Set(argv.filter(arg => arg.startsWith('--')));
const subjectIndex = argv.indexOf('--subject');
const subject = subjectIndex >= 0 ? argv[subjectIndex + 1] : undefined;

function fail(message) {
  console.error(message);
  process.exit(1);
}

if (!subject || !/^(mailto:\S+@\S+|https:\/\/\S+)$/.test(subject)) {
  fail('Usage: npm run push:keys -- --subject <https://your-worker-url | mailto:address> [--local] [--dry-run]');
}

const keypair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const jwk = { alg: 'ES256', ...(await crypto.subtle.exportKey('jwk', keypair.privateKey)) };
const privateKey = JSON.stringify(jwk);

if (flags.has('--dry-run')) {
  console.log(`[dry run] would set VAPID_SUBJECT=${subject} and a new VAPID_PRIVATE_KEY (not shown).`);
  process.exit(0);
}

if (flags.has('--local')) {
  const path = join(workerDir, '.dev.vars');
  const kept = existsSync(path)
    ? readFileSync(path, 'utf8').split('\n').filter(line => !/^VAPID_(PRIVATE_KEY|SUBJECT)=/.test(line)).join('\n').replace(/\n*$/, '\n')
    : '';
  writeFileSync(path, `${kept}VAPID_PRIVATE_KEY='${privateKey}'\nVAPID_SUBJECT=${subject}\n`);
  console.log(`Wrote VAPID_PRIVATE_KEY and VAPID_SUBJECT to ${path}. Restart wrangler dev to pick them up.`);
  process.exit(0);
}

const wranglerBin = createRequire(import.meta.url).resolve('wrangler/bin/wrangler.js');
for (const [name, value] of [['VAPID_SUBJECT', subject], ['VAPID_PRIVATE_KEY', privateKey]]) {
  console.log(`Setting ${name} with wrangler...`);
  execFileSync(process.execPath, [wranglerBin, 'secret', 'put', name], {
    cwd: workerDir, input: value, stdio: ['pipe', 'inherit', 'inherit'],
  });
}
console.log('\nDone. Open the PWA, go to Settings and enable notifications on each device.');
console.log('Making a new pair later turns off every enrolled browser until it enables notifications again.');
