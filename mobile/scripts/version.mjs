#!/usr/bin/env node
/**
 * Version helper (single source of truth: mobile/version.json).
 *   node scripts/version.mjs print                     → {"version":"1.0.0","build":1,"versionCode":1000001,"tag":"mobile-v1.0.0-b1"}
 *   node scripts/version.mjs bump patch|minor|major    → next version, build resets to 1
 *   node scripts/version.mjs bump build                → build + 1 (max 99)
 * versionCode = major*1000000 + minor*10000 + patch*100 + build (same formula as app.config.ts).
 * Minimal scaffold version; the quality unit extends it (verify-apk, tests).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'version.json');

export function versionCode({ version, build }) {
  const [maj, min, pat] = version.split('.').map(Number);
  return maj * 1_000_000 + min * 10_000 + pat * 100 + build;
}

export function validate(v) {
  if (!/^\d+\.\d+\.\d+$/.test(v.version)) throw new Error(`invalid version "${v.version}"`);
  const [maj, min, pat] = v.version.split('.').map(Number);
  if (min > 99 || pat > 99) throw new Error('minor and patch must be <= 99');
  if (maj < 1 || maj > 2000) throw new Error('major must be 1..2000');
  if (!Number.isInteger(v.build) || v.build < 1 || v.build > 99) throw new Error('build must be 1..99');
  return v;
}

export function bump(v, part) {
  const [maj, min, pat] = v.version.split('.').map(Number);
  switch (part) {
    case 'major':
      return validate({ version: `${maj + 1}.0.0`, build: 1 });
    case 'minor':
      return validate({ version: `${maj}.${min + 1}.0`, build: 1 });
    case 'patch':
      return validate({ version: `${maj}.${min}.${pat + 1}`, build: 1 });
    case 'build':
      if (v.build >= 99) throw new Error('build is already 99; bump patch instead');
      return validate({ version: v.version, build: v.build + 1 });
    default:
      throw new Error(`unknown bump "${part}" (patch|minor|major|build)`);
  }
}

function read() {
  return validate(JSON.parse(fs.readFileSync(FILE, 'utf8')));
}

function describe(v) {
  return { version: v.version, build: v.build, versionCode: versionCode(v), tag: `mobile-v${v.version}-b${v.build}` };
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isMain) {
  const [cmd, arg] = process.argv.slice(2);
  try {
    if (cmd === 'print' || !cmd) {
      process.stdout.write(`${JSON.stringify(describe(read()))}\n`);
    } else if (cmd === 'bump') {
      const next = bump(read(), arg);
      fs.writeFileSync(FILE, `${JSON.stringify({ version: next.version, build: next.build }, null, 2)}\n`);
      process.stdout.write(`${JSON.stringify(describe(next))}\n`);
    } else {
      throw new Error(`usage: version.mjs print | bump patch|minor|major|build`);
    }
  } catch (e) {
    process.stderr.write(`version.mjs: ${e.message}\n`);
    process.exit(1);
  }
}
