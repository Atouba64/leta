#!/usr/bin/env node
/**
 * Scans an `expo export` output directory for secrets that must never ship in JS.
 *   node scripts/ci/check-bundle.mjs dist [--production]
 * Fails on: sk_live_, sk_test_, whsec_, PEM blocks, private keys, Google API keys (AIza…).
 * With --production it also reports dev-only strings (10.0.2.2, demo-leta, PlaceholderScreen) — warnings in
 * this scaffold version; the quality unit turns them into failures once the units have landed.
 */
import fs from 'node:fs';
import path from 'node:path';

const dir = process.argv[2];
const production = process.argv.includes('--production');
if (!dir || !fs.existsSync(dir)) {
  console.error('usage: check-bundle.mjs <distDir> [--production]');
  process.exit(2);
}

const SECRET = [/sk_live_[0-9A-Za-z]{4,}/, /sk_test_[0-9A-Za-z]{4,}/, /whsec_[0-9A-Za-z]{4,}/, /-----BEGIN/, /PRIVATE KEY/, /AIza[0-9A-Za-z_-]{10,}/];
const DEV_ONLY = ['10.0.2.2', 'demo-leta', 'PlaceholderScreen'];

function* walk(d) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) yield* walk(p);
    else yield p;
  }
}

const redact = (s) => s.replace(/([A-Za-z_]{4,8}[_-]?)[0-9A-Za-z_-]{6,}/g, '$1••••');
let failures = 0;
let warnings = 0;
for (const file of walk(dir)) {
  const text = fs.readFileSync(file).toString('latin1'); // works for .js and Hermes .hbc string tables
  for (const re of SECRET) {
    const m = re.exec(text);
    if (m) {
      failures++;
      console.error(`FAIL ${path.relative(dir, file)}: ${redact(text.slice(Math.max(0, m.index - 20), m.index + 30))}`);
    }
  }
  if (production) {
    for (const s of DEV_ONLY) {
      if (text.includes(s)) {
        warnings++;
        console.warn(`WARN ${path.relative(dir, file)}: contains "${s}"`);
      }
    }
  }
}
console.log(`check-bundle: ${failures} failure(s), ${warnings} warning(s)`);
process.exit(failures ? 1 : 0);
