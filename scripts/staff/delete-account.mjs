#!/usr/bin/env node
/**
 * Delete a Leta account on request (e.g. an email from someone who can't sign in any more). Runs the
 * same code as the deleteMyAccount callable (functions/lib/platform/accountDeletion.js): same order,
 * same retention (website/delete-account.html), same account_deletions/{uid} tombstone and audit entry.
 *
 * Dry run by default: prints what the account holds and what would happen. Refuses staff accounts
 * (close them in Staff & titles first) and accounts with on-demand work in progress.
 *
 * Usage (needs Google credentials with Firebase Admin access — e.g. `gcloud auth application-default login`
 * or GOOGLE_APPLICATION_CREDENTIALS):
 *   node scripts/staff/delete-account.mjs --email someone@example.com             # dry run
 *   node scripts/staff/delete-account.mjs --uid <uid> --apply --by founder          # delete
 *   node scripts/staff/delete-account.mjs --uid <uid> --project demo-leta --apply   # against the emulators
 *
 * Stripe: set STRIPE_SECRET_KEY in the environment (never pass it as a flag) so live subscriptions are
 * cancelled. Without it, an account with a Stripe customer is refused unless --skip-stripe is given —
 * then cancel the subscription in the Stripe dashboard yourself.
 * Other flags: --reason TEXT (stored on the tombstone), --bucket NAME (default <project>.firebasestorage.app).
 * Verify the requester controls the account's email before running with --apply.
 */
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(join(root, 'functions', 'package.json'));

function fail(message) {
  console.error(`delete-account: ${message}`);
  process.exit(1);
}

let values;
try {
  ({ values } = parseArgs({
    options: {
      project: { type: 'string', default: process.env.GCLOUD_PROJECT || 'leta-e7d8d' },
      uid: { type: 'string' },
      email: { type: 'string' },
      apply: { type: 'boolean', default: false },
      by: { type: 'string', default: 'delete-account-script' },
      reason: { type: 'string' },
      bucket: { type: 'string' },
      'skip-stripe': { type: 'boolean', default: false },
    },
    strict: true,
    allowPositionals: false,
  }));
} catch (err) {
  fail(err.message);
}
if (Boolean(values.uid) === Boolean(values.email)) fail('pass exactly one of --uid or --email');
if (values.uid && !/^[A-Za-z0-9_-]{1,128}$/.test(values.uid)) fail('--uid is not a valid Firebase uid');
const by = String(values.by || '').trim();
if (!/^[\w .:@-]{1,80}$/.test(by)) fail('--by must be 1-80 letters, digits, spaces or . _ : @ -');
if (values.reason && values.reason.length > 500) fail('--reason must be 500 characters or fewer');

const admin = require('firebase-admin');
const bucketName = values.bucket || (process.env.FIREBASE_STORAGE_EMULATOR_HOST ? `${values.project}.appspot.com` : `${values.project}.firebasestorage.app`);
admin.initializeApp({ projectId: values.project, storageBucket: bucketName });
const accountDeletion = require(join(root, 'functions', 'lib', 'platform', 'accountDeletion.js'));
const { loadCore } = require(join(root, 'functions', 'lib', 'core.js'));

const stripeSecret = process.env.STRIPE_SECRET_KEY;
const ctx = {
  db: admin.firestore(),
  admin,
  core: await loadCore(),
  stripe: stripeSecret ? require('stripe')(stripeSecret) : null,
  bucket: () => admin.storage().bucket(bucketName),
};
const emulator = process.env.FIRESTORE_EMULATOR_HOST ? ` (emulator ${process.env.FIRESTORE_EMULATOR_HOST})` : '';
console.log(`Project: ${values.project}${emulator}${values.apply ? '' : ' — dry run'}`);

let uid = values.uid;
if (values.email) {
  try {
    uid = (await admin.auth().getUserByEmail(values.email.trim())).uid;
  } catch (err) {
    if (err?.code === 'auth/user-not-found') fail('no Firebase Auth user has that email (if the Auth user is already gone, pass --uid)');
    throw err;
  }
}

const tombstone = await ctx.db.doc(`account_deletions/${uid}`).get();
if (tombstone.exists && tombstone.get('status') === 'completed') {
  console.log(`Account ${uid} was already deleted (${tombstone.get('completedAt')?.toDate?.().toISOString() || 'date unknown'}). Nothing to do.`);
  process.exit(0);
}

const inv = await accountDeletion.inventory(ctx, uid);
console.log(JSON.stringify({ ...inv, email: inv.email ? '(Auth email on file)' : null }, null, 2));
if (tombstone.exists) console.log(`A previous deletion is recorded as '${tombstone.get('status')}' (${tombstone.get('attempts') || 0} attempt(s)); --apply resumes it.`);

const problems = [];
if (inv.isStaff) problems.push('this is a staff account: a founder closes it in Staff & titles (staffUpdate) first');
if (inv.activeTicketIds.length) problems.push(`on-demand work in progress (tickets ${inv.activeTicketIds.join(', ')}): finish or cancel it first`);
if (inv.entitlements?.stripeCustomer && !ctx.stripe && !values['skip-stripe']) {
  problems.push('the account has a Stripe customer but STRIPE_SECRET_KEY is not set (or pass --skip-stripe and cancel in the Stripe dashboard)');
}
if (problems.length) fail(`refusing:\n  - ${problems.join('\n  - ')}`);

if (!values.apply) {
  console.log('\nDry run only. Re-run with --apply to delete this account (no undo).');
  process.exit(0);
}

const result = await accountDeletion.runAccountDeletion(ctx, uid, {
  source: 'staff',
  reason: values.reason || null,
  actorId: `script:${by}`,
  actorTitle: null,
});
console.log(`\nDeleted ${uid} at ${result.deletedAt}. Kept:`);
for (const line of result.retained) console.log(`  - ${line}`);
console.log('The requester can be told their account is deleted; quote the lines above for what is kept.');
process.exit(0);
