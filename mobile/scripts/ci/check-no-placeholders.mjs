#!/usr/bin/env node
/**
 * Fails while any route under src/app still renders the scaffold's PlaceholderScreen. Expected to fail during
 * parallel development; required on main and mobile-v* tags.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const appDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'src', 'app');
const hits = [];
function walk(d) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p);
    else if (/\.[jt]sx?$/.test(e.name) && fs.readFileSync(p, 'utf8').includes('@/components/PlaceholderScreen')) {
      hits.push(path.relative(appDir, p));
    }
  }
}
walk(appDir);
if (hits.length) {
  console.error(`${hits.length} route(s) still use PlaceholderScreen:\n${hits.map((h) => `  src/app/${h}`).join('\n')}`);
  process.exit(1);
}
console.log('check-no-placeholders: OK');
