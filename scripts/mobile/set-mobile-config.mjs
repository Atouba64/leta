#!/usr/bin/env node
/**
 * Validate and write the public-read `config/mobile` document the Leta app reads at launch
 * (forced/soft update gate, maintenance banner, remote feature flags, support links).
 * Shape and defaults: scripts/mobile/lib/mobile-config.mjs. Rules: config/mobile is world-readable,
 * never client-writable — only the Admin SDK (this script) writes it.
 *
 * Usage (needs Google credentials with Firebase Admin access — e.g. `gcloud auth application-default login`
 * or GOOGLE_APPLICATION_CREDENTIALS):
 *   node scripts/mobile/set-mobile-config.mjs                                   # dry run: print the before/after diff
 *   node scripts/mobile/set-mobile-config.mjs --apply                           # create the doc with the defaults
 *   node scripts/mobile/set-mobile-config.mjs --android-min-build 1000002 --android-latest-build 1000003 --apply
 *   node scripts/mobile/set-mobile-config.mjs --feature pushNotifications=true --feature contactAfterHire=true --apply
 *   node scripts/mobile/set-mobile-config.mjs --maintenance "Back at 5 pm ET" --apply   # or --maintenance off
 *   node scripts/mobile/set-mobile-config.mjs --project demo-leta --apply       # against the emulators
 *
 * Other flags: --ios-min-build N, --ios-latest-build N, --ios-store-url URL|null, --by NAME (written to
 * updatedBy — the doc is public, so use a role or initials, not an email; default 'set-mobile-config').
 * Every applied change also writes an audit_log entry (action 'config.mobile.update').
 */
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { applyMobileConfigChanges, diffPaths, parseBuild, parseFeatureFlags } from './lib/mobile-config.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(join(root, 'functions', 'package.json'));

function fail(message) {
  console.error(`set-mobile-config: ${message}`);
  process.exit(1);
}

let values;
try {
  ({ values } = parseArgs({
    options: {
      project: { type: 'string', default: process.env.GCLOUD_PROJECT || 'leta-e7d8d' },
      apply: { type: 'boolean', default: false },
      'android-min-build': { type: 'string' },
      'android-latest-build': { type: 'string' },
      'ios-min-build': { type: 'string' },
      'ios-latest-build': { type: 'string' },
      'ios-store-url': { type: 'string' },
      feature: { type: 'string', multiple: true, default: [] },
      maintenance: { type: 'string' },
      by: { type: 'string', default: 'set-mobile-config' },
    },
    strict: true,
    allowPositionals: false,
  }));
} catch (err) {
  fail(err.message);
}

let changes;
try {
  changes = {
    androidMinBuild: parseBuild(values['android-min-build'], '--android-min-build'),
    androidLatestBuild: parseBuild(values['android-latest-build'], '--android-latest-build'),
    iosMinBuild: parseBuild(values['ios-min-build'], '--ios-min-build'),
    iosLatestBuild: parseBuild(values['ios-latest-build'], '--ios-latest-build'),
    iosStoreUrl: values['ios-store-url'] === undefined ? undefined : values['ios-store-url'] === 'null' ? null : values['ios-store-url'],
    features: parseFeatureFlags(values.feature),
    maintenance: values.maintenance === undefined ? undefined : values.maintenance.trim().toLowerCase() === 'off' ? 'off' : values.maintenance,
  };
} catch (err) {
  fail(err.message);
}
const by = String(values.by || '').trim();
if (!/^[\w .:@-]{1,80}$/.test(by)) fail('--by must be 1-80 letters, digits, spaces or . _ : @ -');

const admin = require('firebase-admin');
admin.initializeApp({ projectId: values.project });
const db = admin.firestore();
const { FieldValue } = admin.firestore;
const emulator = process.env.FIRESTORE_EMULATOR_HOST ? ` (emulator ${process.env.FIRESTORE_EMULATOR_HOST})` : '';
console.log(`Project: ${values.project}${emulator}${values.apply ? '' : ' — dry run'}`);

const ref = db.doc('config/mobile');
const snap = await ref.get();
const { before, after, changed, errors } = applyMobileConfigChanges(snap.exists ? snap.data() : null, changes);
if (errors.length) fail(`invalid config:\n  - ${errors.join('\n  - ')}`);

console.log(`\nconfig/mobile ${snap.exists ? 'now' : '(does not exist yet)'}:`);
console.log(before ? JSON.stringify(before, null, 2) : '  —');
console.log(`\nconfig/mobile ${values.apply ? 'written' : 'would be'}:`);
console.log(JSON.stringify({ ...after, updatedBy: by }, null, 2));
console.log(`\nChanged: ${changed.length ? changed.join(', ') : 'nothing'}`);

// Keys present in the stored doc that the validated shape drops (unknown flags, stray fields).
const stored = snap.exists ? { ...snap.data() } : null;
if (stored) {
  delete stored.updatedAt;
  delete stored.updatedBy;
}
const dropped = stored ? diffPaths(stored, after).filter((p) => !changed.includes(p)) : [];
if (dropped.length) console.log(`Dropped unknown keys: ${dropped.join(', ')}`);

if (!values.apply) {
  console.log('\nDry run — nothing written. Re-run with --apply to write.');
  process.exit(0);
}
if (snap.exists && !changed.length && !dropped.length) {
  console.log('\nNothing to change — config/mobile left as it is.');
  process.exit(0);
}

const batch = db.batch();
// set (not merge): the stored doc is exactly the validated shape, so stray keys are dropped.
batch.set(ref, { ...after, updatedAt: FieldValue.serverTimestamp(), updatedBy: by });
batch.set(db.collection('audit_log').doc(), {
  actorId: 'script:set-mobile-config',
  actorTitle: null,
  action: 'config.mobile.update',
  target: 'config/mobile',
  details: { changed, by },
  at: FieldValue.serverTimestamp(),
});
await batch.commit();
console.log('\nWrote config/mobile and an audit_log entry.');
process.exit(0);
