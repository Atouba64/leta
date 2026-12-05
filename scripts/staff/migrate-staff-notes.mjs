#!/usr/bin/env node
/**
 * One-time migration: move staff-only notes off documents their subject can read.
 *
 *   users/{uid}.accountNotes, users/{uid}.flags   → staff_notes/{uid}.accountNotes / .flags
 *   users/{uid}.vetting.notes                      → staff_notes/{uid}.vettingNotes
 *   support_tickets/{id}.internalNotes             → support_tickets/{id}/internal/notes.text
 *
 * The source fields are deleted after the copy. Existing staff-only values win: if staff_notes or
 * internal/notes already has text, the legacy value is appended under a "[migrated]" marker instead
 * of overwriting it.
 *
 * Usage (needs Google credentials with Firebase Admin access — e.g. `gcloud auth application-default login`
 * or GOOGLE_APPLICATION_CREDENTIALS):
 *   node scripts/staff/migrate-staff-notes.mjs                 # dry run: report only
 *   node scripts/staff/migrate-staff-notes.mjs --apply         # write
 *   node scripts/staff/migrate-staff-notes.mjs --project demo-leta --apply   # against the emulator project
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

admin.initializeApp({ projectId: values.project });
const db = admin.firestore();
const { FieldValue } = admin.firestore;
const apply = values.apply;
const now = FieldValue.serverTimestamp();

const merge = (existing, legacy, max) => {
  const a = String(existing || '').trim();
  const b = String(legacy || '').trim();
  if (!b || a.includes(b)) return a.slice(0, max);
  return (a ? `${a}\n\n[migrated] ${b}` : b).slice(0, max);
};

let users = 0;
let tickets = 0;

// users/{uid}: any doc carrying a legacy staff-only field. Firestore can't query "field exists" across
// three fields at once, so page through all users (fine at Leta's size; ~1 read per user).
let last = null;
for (;;) {
  let q = db.collection('users').orderBy(admin.firestore.FieldPath.documentId()).limit(300);
  if (last) q = q.startAfter(last);
  const page = await q.get();
  if (page.empty) break;
  for (const doc of page.docs) {
    const d = doc.data();
    const hasNotes = d.accountNotes !== undefined;
    const hasFlags = d.flags !== undefined;
    const hasVetting = d.vetting && typeof d.vetting === 'object' && d.vetting.notes !== undefined;
    if (!hasNotes && !hasFlags && !hasVetting) continue;
    users += 1;
    const ref = db.doc(`staff_notes/${doc.id}`);
    const existing = (await ref.get()).data() || {};
    const next = { updatedAt: now, updatedBy: 'migration' };
    if (hasNotes) next.accountNotes = merge(existing.accountNotes, d.accountNotes, 4000);
    if (hasFlags) next.flags = [...new Set([...(existing.flags || []), ...(Array.isArray(d.flags) ? d.flags : [])])].slice(0, 20);
    if (hasVetting) next.vettingNotes = merge(existing.vettingNotes, d.vetting.notes, 2000);
    console.log(`users/${doc.id}: ${[hasNotes && 'accountNotes', hasFlags && 'flags', hasVetting && 'vetting.notes'].filter(Boolean).join(', ')}`);
    if (apply) {
      const batch = db.batch();
      batch.set(ref, next, { merge: true });
      const strip = { updatedAt: now };
      if (hasNotes) strip.accountNotes = FieldValue.delete();
      if (hasFlags) strip.flags = FieldValue.delete();
      if (hasVetting) strip['vetting.notes'] = FieldValue.delete();
      batch.update(doc.ref, strip);
      await batch.commit();
    }
  }
  last = page.docs[page.docs.length - 1];
}

// support_tickets/{id}.internalNotes
let lastTicket = null;
for (;;) {
  let q = db.collection('support_tickets').orderBy(admin.firestore.FieldPath.documentId()).limit(300);
  if (lastTicket) q = q.startAfter(lastTicket);
  const page = await q.get();
  if (page.empty) break;
  for (const doc of page.docs) {
    const legacy = doc.get('internalNotes');
    if (legacy === undefined) continue;
    tickets += 1;
    const ref = doc.ref.collection('internal').doc('notes');
    const existing = (await ref.get()).data() || {};
    console.log(`support_tickets/${doc.id}: internalNotes`);
    if (apply) {
      const batch = db.batch();
      batch.set(ref, { text: merge(existing.text, legacy, 4000), updatedAt: now, updatedBy: 'migration' }, { merge: true });
      batch.update(doc.ref, { internalNotes: FieldValue.delete(), updatedAt: now });
      await batch.commit();
    }
  }
  lastTicket = page.docs[page.docs.length - 1];
}

if (apply) {
  await db.collection('audit_log').add({ actorId: 'migration-script', actorTitle: null, action: 'staff.migrate_notes', target: null, details: { users, tickets }, at: now });
}
console.log(`\n${apply ? 'Migrated' : 'Would migrate'} ${users} user doc(s) and ${tickets} support ticket(s).${apply ? '' : ' Re-run with --apply to write.'}`);
process.exit(0);
