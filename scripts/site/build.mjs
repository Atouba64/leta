#!/usr/bin/env node
/**
 * Leta static-site build (zero dependencies).
 *
 *   node scripts/site/build.mjs          # sync partials + vendor core into website/
 *   node scripts/site/build.mjs --check  # CI: fail if any page's header/footer drifted from the partials,
 *                                        # or an app-legal page drifted from its source
 *
 * 1. Partials: every HTML page under website/ may contain marker pairs
 *      <!-- @partial:header --> ... <!-- @end:header -->
 *    The content between the markers is replaced with scripts/site/partials/<name>.html.
 *    Pages without markers (legacy/internal pages) are left untouched.
 *
 * 2. Core: packages/core/src/** is copied to website/assets/js/core/ so the browser can
 *    import the exact same (tested) modules the backend uses. That folder is generated
 *    and git-ignored — never edit it by hand.
 *
 * 3. Service worker: on deploy builds (env NETLIFY or CI, or --stamp-sw) the VERSION constant in
 *    website/sw.js is set to a hash of everything under website/assets plus every other file sw.js
 *    precaches (e.g. /offline.html, which embeds the header/footer partials), so returning visitors
 *    never get stale cached CSS/JS or a stale offline page after a release. Local builds leave sw.js
 *    untouched.
 *
 * 4. App-legal pages: website/app-legal/{privacy,terms,help}.html — nav-free copies of the legal pages
 *    for the mobile apps — are regenerated after the partials sync (scripts/site/build-app-legal.mjs);
 *    --check fails if they drifted from website/privacy.html / terms.html or the help template.
 */
import { readFile, writeFile, readdir, mkdir, rm, cp, stat } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { buildAppLegal } from './build-app-legal.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const websiteDir = path.join(root, 'website');
const partialsDir = path.join(root, 'scripts/site/partials');
const coreSrc = path.join(root, 'packages/core/src');
const coreDest = path.join(websiteDir, 'assets/js/core');
const checkOnly = process.argv.includes('--check');
const stampSw = !checkOnly && (process.argv.includes('--stamp-sw') || Boolean(process.env.NETLIFY || process.env.CI));

const SKIP_DIRS = new Set(['node_modules', 'core', '.netlify']);

async function walkHtml(dir, out = []) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) await walkHtml(full, out);
    else if (entry.name.endsWith('.html')) out.push(full);
  }
  return out;
}

async function loadPartials() {
  const partials = {};
  let names = [];
  try {
    names = await readdir(partialsDir);
  } catch {
    return partials;
  }
  for (const name of names) {
    if (!name.endsWith('.html')) continue;
    partials[name.replace(/\.html$/, '')] = (await readFile(path.join(partialsDir, name), 'utf8')).trim();
  }
  return partials;
}

function applyPartials(html, partials) {
  return html.replace(
    /([ \t]*)<!-- @partial:([a-z0-9-]+) -->[\s\S]*?<!-- @end:\2 -->/g,
    (match, indent, name) => {
      const body = partials[name];
      if (body === undefined) {
        throw new Error(`Unknown partial "${name}" (expected scripts/site/partials/${name}.html)`);
      }
      const indented = body
        .split('\n')
        .map((line) => (line ? indent + line : line))
        .join('\n');
      return `${indent}<!-- @partial:${name} -->\n${indented}\n${indent}<!-- @end:${name} -->`;
    },
  );
}

async function syncPartials() {
  const partials = await loadPartials();
  const files = await walkHtml(websiteDir);
  const drifted = [];
  let updated = 0;
  for (const file of files) {
    const html = await readFile(file, 'utf8');
    if (!html.includes('<!-- @partial:')) continue;
    const next = applyPartials(html, partials);
    if (next !== html) {
      drifted.push(path.relative(root, file));
      if (!checkOnly) {
        await writeFile(file, next);
        updated += 1;
      }
    }
  }
  return { drifted, updated, scanned: files.length };
}

async function vendorCore() {
  try {
    await stat(coreSrc);
  } catch {
    return 0;
  }
  await rm(coreDest, { recursive: true, force: true });
  await mkdir(coreDest, { recursive: true });
  await cp(coreSrc, coreDest, { recursive: true });
  await writeFile(
    path.join(coreDest, 'README.md'),
    '# Generated — do not edit\n\nCopied from `packages/core/src` by `scripts/site/build.mjs`.\n',
  );
  return 1;
}

async function hashDir(dir, hash) {
  const entries = (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) await hashDir(full, hash);
    else hash.update(path.relative(websiteDir, full)).update(await readFile(full));
  }
}

/**
 * Site-relative paths sw.js precaches outside /assets/ (already hashed as a whole). Read from sw.js
 * itself so the hash and the precache list can't drift apart: every quoted "/…" entry in the PRECACHE
 * array, plus the OFFLINE_URL constant it references.
 */
function precachedNonAssetPaths(sw) {
  const paths = new Set();
  const offline = sw.match(/const OFFLINE_URL = "([^"]+)";/);
  if (offline) paths.add(offline[1]);
  const block = sw.match(/const PRECACHE = \[([\s\S]*?)\];/);
  for (const m of (block ? block[1] : '').matchAll(/"(\/[^"]*)"/g)) paths.add(m[1]);
  return [...paths].filter((p) => !p.startsWith('/assets/')).sort();
}

async function stampServiceWorker() {
  const swPath = path.join(websiteDir, 'sw.js');
  let sw;
  try {
    sw = await readFile(swPath, 'utf8');
  } catch {
    return null;
  }
  const hash = createHash('sha256');
  await hashDir(path.join(websiteDir, 'assets'), hash);
  // Runs after syncPartials, so offline.html is hashed with its current header/footer.
  for (const rel of precachedNonAssetPaths(sw)) {
    try {
      hash.update(rel).update(await readFile(path.join(websiteDir, rel.replace(/^\/+/, ''))));
    } catch {
      /* missing file: nothing to hash (the worker's install would fail loudly anyway) */
    }
  }
  const version = `leta-${hash.digest('hex').slice(0, 12)}`;
  const next = sw.replace(/const VERSION = "[^"]*";/, `const VERSION = "${version}";`);
  if (next !== sw) await writeFile(swPath, next);
  return version;
}

const { drifted, updated, scanned } = await syncPartials();
// After the partials sync, so the app-legal copies are generated from up-to-date canonical pages.
const appLegal = await buildAppLegal({ check: checkOnly });
if (checkOnly) {
  if (drifted.length) {
    console.error('Header/footer drift detected — run `npm run site:build` and commit:\n  ' + drifted.join('\n  '));
  }
  if (appLegal.drifted.length) {
    console.error('App-legal pages drifted from their sources — run `npm run site:build` and commit:\n  ' + appLegal.drifted.join('\n  '));
  }
  if (drifted.length || appLegal.drifted.length) process.exit(1);
  console.log(`partials: ${scanned} pages scanned, all in sync · app-legal: ${appLegal.pages.length} pages in sync`);
} else {
  await vendorCore();
  const swVersion = stampSw ? await stampServiceWorker() : null;
  console.log(`partials: ${scanned} pages scanned, ${updated} updated · app-legal: ${appLegal.written} of ${appLegal.pages.length} written · core vendored → website/assets/js/core/` + (swVersion ? ` · sw.js VERSION=${swVersion}` : ''));
}
