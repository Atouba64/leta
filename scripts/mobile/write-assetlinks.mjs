#!/usr/bin/env node
/**
 * Android App Links: write website/.well-known/assetlinks.json for the Leta app (zero dependencies).
 *
 *   node scripts/mobile/write-assetlinks.mjs --package repair.leta.app --sha256 <fp> [--sha256 <fp> …]
 *        [--out website/.well-known/assetlinks.json] [--check] [--print]
 *
 * --sha256   SHA-256 certificate fingerprint(s): the Play App Signing key (Play Console → Test and release
 *            → App integrity → App signing) and the upload key. 64 hex digits, with or without colons, any
 *            case; written as uppercase colon-separated bytes. At least one is required: there is no
 *            placeholder file, because a wrong fingerprint silently breaks App Link verification.
 * --out      Output path (default website/.well-known/assetlinks.json).
 * --check    Don't write; exit 1 unless the file at --out already matches exactly.
 * --print    Print the JSON to stdout instead of writing it.
 *
 * Hosting: Netlify must serve this file as `Content-Type: application/json` with a short cache, e.g. in
 * netlify.toml:
 *   [[headers]]
 *     for = "/.well-known/assetlinks.json"
 *     [headers.values]
 *       Content-Type = "application/json"
 *       Cache-Control = "public, max-age=300"
 * Verify after deploy: https://digitalassetlinks.googleapis.com/v1/statements:list?source.web.site=https://leta.repair&relation=delegate_permission/common.handle_all_urls
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DEFAULT_OUT = path.join(root, 'website/.well-known/assetlinks.json');

const PACKAGE_RE = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/i;

/** 64 hex digits (colons optional, any case) → "AB:CD:…" (32 bytes); throws otherwise. */
export function normalizeFingerprint(value) {
  const raw = String(value || '').trim();
  const hex = raw.replace(/:/g, '');
  if (!/^[0-9a-fA-F]{64}$/.test(hex) || (raw.includes(':') && !/^([0-9a-fA-F]{2}:){31}[0-9a-fA-F]{2}$/.test(raw))) {
    throw new Error(`Not a SHA-256 certificate fingerprint: "${raw}" (expected 32 bytes of hex, e.g. AB:CD:…)`);
  }
  return hex.toUpperCase().match(/.{2}/g).join(':');
}

export function assetLinks(packageName, fingerprints) {
  if (!PACKAGE_RE.test(String(packageName || ''))) throw new Error(`Not an Android package name: "${packageName}"`);
  const list = [...new Set((fingerprints || []).map(normalizeFingerprint))];
  if (!list.length) throw new Error('At least one --sha256 fingerprint is required (no placeholder assetlinks.json is written).');
  return `${JSON.stringify([
    {
      relation: ['delegate_permission/common.handle_all_urls'],
      target: { namespace: 'android_app', package_name: packageName, sha256_cert_fingerprints: list },
    },
  ], null, 2)}\n`;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  let values;
  try {
    ({ values } = parseArgs({
      options: {
        package: { type: 'string' },
        sha256: { type: 'string', multiple: true, default: [] },
        out: { type: 'string', default: DEFAULT_OUT },
        check: { type: 'boolean', default: false },
        print: { type: 'boolean', default: false },
      },
    }));
  } catch (err) {
    console.error(err.message);
    process.exit(2);
  }
  let json;
  try {
    json = assetLinks(values.package, values.sha256);
  } catch (err) {
    console.error(`write-assetlinks: ${err.message}`);
    process.exit(2);
  }
  const out = path.resolve(values.out);
  if (values.print) {
    process.stdout.write(json);
  } else if (values.check) {
    let current = null;
    try {
      current = await readFile(out, 'utf8');
    } catch {
      /* missing */
    }
    if (current !== json) {
      console.error(`${path.relative(process.cwd(), out)} ${current === null ? 'is missing' : 'differs'} — re-run without --check to write it.`);
      process.exit(1);
    }
    console.log(`${path.relative(process.cwd(), out)} is up to date`);
  } else {
    await mkdir(path.dirname(out), { recursive: true });
    await writeFile(out, json);
    console.log(`wrote ${path.relative(process.cwd(), out)} (${values.package}, ${JSON.parse(json)[0].target.sha256_cert_fingerprints.length} fingerprint(s))`);
  }
}
