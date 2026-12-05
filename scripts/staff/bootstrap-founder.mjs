#!/usr/bin/env node
/**
 * One-time bootstrap: make the first Leta founder account for the staff console (/staff/).
 * Everyone else is invited from the console (Staff & titles → Invite), which calls `staffInvite`.
 *
 * Usage (needs Google credentials with Firebase Admin access to the project):
 *   gcloud auth application-default login          # once, with the founder's Google account
 *   node scripts/staff/bootstrap-founder.mjs --email you@leta.repair --name "Your Name" [--project leta-e7d8d] [--force]
 *
 * It refuses to run if an active founder already exists (use --force to add another).
 * Staff accounts are separate from customer/technician accounts: use a work email that has
 * no Leta client or technician profile.
 */
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(join(root, 'functions', 'package.json'));
const admin = require('firebase-admin');
const { permsForTitle } = await import(pathToFileURL(join(root, 'packages', 'core', 'src', 'rbac.js')).href);

const { values } = parseArgs({
  options: {
    email: { type: 'string' },
    name: { type: 'string' },
    project: { type: 'string', default: process.env.GCLOUD_PROJECT || 'leta-e7d8d' },
    force: { type: 'boolean', default: false },
  },
});

if (!values.email || !values.name) {
  console.error('Usage: node scripts/staff/bootstrap-founder.mjs --email you@leta.repair --name "Your Name" [--project id] [--force]');
  process.exit(1);
}

admin.initializeApp({ projectId: values.project });
const db = admin.firestore();
const auth = admin.auth();
const email = values.email.trim().toLowerCase();

const founders = await db.collection('staff').where('title', '==', 'founder').where('active', '==', true).get();
if (!founders.empty && !values.force) {
  console.error(`An active founder already exists (${founders.docs.map((d) => d.get('email')).join(', ')}). Invite staff from the console, or pass --force.`);
  process.exit(1);
}

let user;
try {
  user = await auth.getUserByEmail(email);
  const profile = await db.doc(`users/${user.uid}`).get();
  const role = profile.exists ? profile.get('role') : null;
  if (role && !['staff', 'admin', 'employee', 'support'].includes(role)) {
    console.error(`${email} is a Leta ${role} account. Staff accounts must be separate — use a different work email.`);
    process.exit(1);
  }
  console.log(`Found existing account ${user.uid}`);
  const staffDoc = await db.doc(`staff/${user.uid}`).get();
  if (!staffDoc.exists) {
    // Leta didn't create this login (sign-up is open), so someone else may know its password or own a
    // linked Google/phone sign-in. Take it over before granting founder claims — same as staffInvite's
    // resetForeignCredentials(): random password, other providers + second factors removed, signed out.
    const providers = [...new Set((user.providerData || []).map((p) => p.providerId).filter((p) => p && p !== 'password'))];
    await auth.updateUser(user.uid, {
      password: randomBytes(32).toString('base64url'),
      emailVerified: false,
      displayName: values.name,
      ...(providers.length ? { providersToUnlink: providers } : {}),
      ...(user.multiFactor?.enrolledFactors?.length ? { multiFactor: { enrolledFactors: null } } : {}),
    });
    await auth.revokeRefreshTokens(user.uid);
    console.log('Existing login secured: password reset, other sign-in methods removed, signed out everywhere.');
  }
} catch (err) {
  if (err.code !== 'auth/user-not-found') throw err;
  user = await auth.createUser({ email, displayName: values.name });
  console.log(`Created account ${user.uid}`);
}

await auth.setCustomUserClaims(user.uid, { role: 'staff', staffTitle: 'founder', perms: permsForTitle('founder') });
await auth.revokeRefreshTokens(user.uid);
const now = admin.firestore.FieldValue.serverTimestamp();
const batch = db.batch();
batch.set(db.doc(`staff/${user.uid}`), { uid: user.uid, email, name: values.name, title: 'founder', active: true, invitedBy: 'bootstrap', createdAt: now, updatedAt: now }, { merge: true });
batch.set(db.doc(`users/${user.uid}`), { role: 'staff', email, displayName: values.name, updatedAt: now }, { merge: true });
batch.set(db.collection('audit_log').doc(), { actorId: 'bootstrap-script', actorTitle: null, action: 'staff.bootstrap', target: user.uid, details: { email }, at: now });
await batch.commit();

const link = await auth.generatePasswordResetLink(email);
console.log(`\n✔ ${email} is now a Leta founder.`);
console.log('Set a password with this one-time link, then sign in at https://leta.repair/staff/ :');
console.log(link);
process.exit(0);
