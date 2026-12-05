#!/usr/bin/env node
/**
 * One-off fix: job-alert notifications written by the aggregator before 2026-12 stored
 * `createdAt` as an ISO **string**, while every Cloud Function writes a Firestore **Timestamp**.
 * Firestore orders by type first, so `orderBy('createdAt', 'desc')` listed every job alert above
 * every application/job notification (web portals and the mobile inbox). The aggregator now writes
 * Timestamps; this converts the old docs:
 *
 *   users/{uid}/notifications/{id}.createdAt   ISO string → Timestamp
 *   users/{uid}/alerts/{id}.lastNotifiedAt     ISO string → Timestamp
 *
 * No collection-group index is needed: it walks `users` with listDocuments() (which also returns
 * users that only have subcollections) and runs a per-user `where(field, '>=', '')` query — a range
 * filter on a string only matches string values, served by the automatic single-field index.
 * Strings that aren't ISO dates are reported and left alone. Updates don't fire the
 * onNotificationCreated push trigger (it listens to creates only).
 *
 * Usage (needs Google credentials with Firebase Admin access — e.g. `gcloud auth application-default login`
 * or GOOGLE_APPLICATION_CREDENTIALS):
 *   node scripts/mobile/fix-notification-createdAt.mjs                          # dry run: report only
 *   node scripts/mobile/fix-notification-createdAt.mjs --apply                  # write
 *   FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 node scripts/mobile/fix-notification-createdAt.mjs --project demo-leta --apply
 */
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(join(root, 'functions', 'package.json'));
const admin = require('firebase-admin');

const { values } = parseArgs({
  options: {
    project: { type: 'string', default: process.env.GCLOUD_PROJECT || 'leta-e7d8d' },
    apply: { type: 'boolean', default: false },
  },
});

const apply = values.apply;
const emulator = process.env.FIRESTORE_EMULATOR_HOST || '';
console.log(`Project: ${values.project}${emulator ? ` (Firestore emulator ${emulator})` : ' (PRODUCTION Firestore)'} · ${apply ? 'APPLY — writing changes' : 'dry run — no writes'}`);

admin.initializeApp({ projectId: values.project });
const db = admin.firestore();
const { FieldValue, Timestamp } = admin.firestore;

const MAX_BATCH = 400;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

/** ISO-8601 string → Date, or null when it isn't one. */
function parseIso(value) {
  const text = String(value).trim();
  if (!ISO_DATE.test(text)) return null;
  const ms = Date.parse(text);
  return Number.isFinite(ms) ? new Date(ms) : null;
}

const counts = { users: 0, notifications: 0, alerts: 0, unparseable: 0, failed: 0 };
const unparseable = [];
let pending = []; // [{ ref, field, ts }]

async function flush() {
  if (!pending.length) return;
  const chunk = pending;
  pending = [];
  if (!apply) return;
  const batch = db.batch();
  for (const w of chunk) batch.update(w.ref, { [w.field]: w.ts });
  try {
    await batch.commit();
  } catch (err) {
    // One doc deleted meanwhile fails the whole batch: retry one by one.
    console.warn(`batch of ${chunk.length} failed (${err.message}); retrying individually`);
    for (const w of chunk) {
      try {
        await w.ref.update({ [w.field]: w.ts });
      } catch (e) {
        counts.failed += 1;
        console.warn(`  ${w.ref.path}: ${e.message}`);
      }
    }
  }
}

async function queueStringField(userRef, collection, field) {
  const snap = await userRef.collection(collection).where(field, '>=', '').get();
  let fixed = 0;
  for (const doc of snap.docs) {
    const value = doc.get(field);
    if (typeof value !== 'string') continue;
    const date = parseIso(value);
    if (!date) {
      counts.unparseable += 1;
      unparseable.push(`${doc.ref.path}.${field} = ${JSON.stringify(value).slice(0, 60)}`);
      continue;
    }
    pending.push({ ref: doc.ref, field, ts: Timestamp.fromDate(date) });
    fixed += 1;
    if (pending.length >= MAX_BATCH) await flush();
  }
  return fixed;
}

const userRefs = await db.collection('users').listDocuments();
console.log(`Scanning ${userRefs.length} user path(s)…`);
for (const userRef of userRefs) {
  counts.users += 1;
  const n = await queueStringField(userRef, 'notifications', 'createdAt');
  const a = await queueStringField(userRef, 'alerts', 'lastNotifiedAt');
  counts.notifications += n;
  counts.alerts += a;
  if (n || a) console.log(`users/${userRef.id}: ${n} notification createdAt, ${a} alert lastNotifiedAt`);
  if (counts.users % 200 === 0) console.log(`… ${counts.users}/${userRefs.length} users scanned`);
}
await flush();

if (unparseable.length) {
  console.log(`\nLeft unchanged (not an ISO date):`);
  for (const line of unparseable.slice(0, 50)) console.log(`  ${line}`);
  if (unparseable.length > 50) console.log(`  …and ${unparseable.length - 50} more`);
}

if (apply) {
  await db.collection('audit_log').add({
    actorId: 'script:fix-notification-createdAt',
    actorTitle: null,
    action: 'notifications.fix_createdAt',
    target: null,
    details: { ...counts },
    at: FieldValue.serverTimestamp(),
  });
}

const verb = apply ? 'Converted' : 'Would convert';
console.log(`\n${verb} ${counts.notifications} notification createdAt and ${counts.alerts} alert lastNotifiedAt string(s) across ${counts.users} user path(s); ${counts.unparseable} unparseable${apply ? `, ${counts.failed} failed` : ''}.${apply ? '' : ' Re-run with --apply to write.'}`);
process.exit(counts.failed ? 1 : 0);
