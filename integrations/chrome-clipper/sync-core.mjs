#!/usr/bin/env node
/** Copies pure-ESM @leta/core modules into integrations/chrome-clipper/core/ for zero-build unpacked MV3 use. */
import { cpSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const src = join(root, 'packages', 'core', 'src');
const dest = join(here, 'core');

rmSync(dest, { recursive: true, force: true });
mkdirSync(dest, { recursive: true });
cpSync(src, dest, { recursive: true });
console.log(`Synced @leta/core -> ${dest}`);
