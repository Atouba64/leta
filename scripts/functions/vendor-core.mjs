#!/usr/bin/env node
/**
 * Copies the shared @leta/core library into functions/vendor/core so the Cloud Functions bundle is
 * self-contained (firebase deploy uploads only functions/). Runs as a firebase.json predeploy hook.
 * The copy is generated — never edit it; edit packages/core/src instead.
 */
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const src = join(root, 'packages', 'core', 'src');
const dest = join(root, 'functions', 'vendor', 'core');

rmSync(dest, { recursive: true, force: true });
mkdirSync(dest, { recursive: true });
cpSync(src, dest, { recursive: true });
// functions/ is CommonJS; mark the vendored copy as ESM so `import()` treats it correctly.
writeFileSync(join(dest, 'package.json'), JSON.stringify({ type: 'module', private: true }, null, 2) + '\n');
writeFileSync(join(dest, 'README.md'), '# Generated\n\nCopied from `packages/core/src` by `scripts/functions/vendor-core.mjs`. Do not edit.\n');
console.log(`vendored @leta/core → ${dest}`);
