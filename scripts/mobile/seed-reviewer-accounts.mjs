#!/usr/bin/env node
/**
 * Create (or reset) the Google Play / App Store reviewer accounts and their demo data
 * (docs/mobile/STORE-LISTING.md §5, "App access"):
 *
 *   reviewer-tech@leta.repair    field_tech: VA profile, 3 tracker items (1 follow-up), 1 saved search,
 *                                 Launchpad progress on 2 platforms, 1 notification
 *   reviewer-client@leta.repair  customer "Demo Facilities Co.": the open job "DEMO – Network install,
 *                                 Lynchburg VA" (Apply in Leta) with one sample applicant, plus a draft
 *   reviewer-delete@leta.repair  field_tech with a minimal profile, for the account-deletion test
 *                                 (recreated with a new uid after a reviewer deletes it)
 *
 * Re-running resets the demo data: the reviewers' tracker, alerts, launchpad, notifications and
 * savedJobs, every job the reviewer client owns and every application by / to the reviewers are
 * deleted and re-seeded. Registered push devices are left alone. Nothing outside the reviewer
 * accounts and the sample applicant (users/leta-demo-applicant, no Auth account) is touched.
 *
 * Passwords: random, set only when an account is created or with --rotate-passwords. They are never
 * printed — they go to a local file (mode 0600, default ~/.leta/reviewer-accounts.txt, never inside
 * the repo) for the founder to copy into Play Console's App access form and the password manager.
 *
 * Usage (needs Google credentials with Firebase Admin access — e.g. `gcloud auth application-default login`):
 *   node scripts/mobile/seed-reviewer-accounts.mjs                       # dry run: report only
 *   node scripts/mobile/seed-reviewer-accounts.mjs --apply               # create / reset
 *   node scripts/mobile/seed-reviewer-accounts.mjs --apply --rotate-passwords [--out ~/secure/reviewers.txt]
 *   node scripts/mobile/seed-reviewer-accounts.mjs --project demo-leta --apply   # against the emulators
 */
import { randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(join(root, 'functions', 'package.json'));

function fail(message) {
  console.error(`seed-reviewer-accounts: ${message}`);
  process.exit(1);
}

let values;
try {
  ({ values } = parseArgs({
    options: {
      project: { type: 'string', default: process.env.GCLOUD_PROJECT || 'leta-e7d8d' },
      apply: { type: 'boolean', default: false },
      'rotate-passwords': { type: 'boolean', default: false },
      out: { type: 'string', default: join(homedir(), '.leta', 'reviewer-accounts.txt') },
    },
    strict: true,
    allowPositionals: false,
  }));
} catch (err) {
  fail(err.message);
}

const outPath = resolve(values.out.replace(/^~(?=$|\/)/, homedir()));
const insideRepo = (() => {
  const rel = relative(root, outPath);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
})();
if (insideRepo) fail(`--out ${outPath} is inside the repository; passwords must never be written where they could be committed.`);

const admin = require('firebase-admin');
const { loadCore } = require(join(root, 'functions', 'lib', 'core.js'));
const logic = require(join(root, 'functions', 'lib', 'platform', 'logic.js'));
const core = await loadCore();

admin.initializeApp({ projectId: values.project });
const db = admin.firestore();
const auth = admin.auth();
const { FieldValue, Timestamp } = admin.firestore;
const apply = values.apply;
const emulator = process.env.FIRESTORE_EMULATOR_HOST ? ` (emulator ${process.env.FIRESTORE_EMULATOR_HOST})` : '';
console.log(`Project: ${values.project}${emulator}${apply ? '' : ' — dry run'}`);

/* ------------------------------------------------------------------ */
/* Demo data                                                           */
/* ------------------------------------------------------------------ */

const TERMS_VERSION = '2026-12';
const DEMO_APPLICANT_UID = 'leta-demo-applicant';
const OPEN_JOB_ID = 'leta-client__reviewer-demo-open';
const DRAFT_JOB_ID = 'leta-client__reviewer-demo-draft';
const SUBCOLLECTIONS = ['tracker', 'alerts', 'launchpad', 'notifications', 'savedJobs']; // never 'devices'

const ACCOUNTS = [
  {
    key: 'tech',
    email: 'reviewer-tech@leta.repair',
    role: 'field_tech',
    displayName: 'Riley Reviewer (demo)',
    profile: {
      phone: null,
      state: 'VA',
      city: 'Lynchburg',
      zip: '24501',
      radiusMiles: 50,
      skills: ['networking', 'pos'],
      certifications: ['CompTIA A+'],
      bio: 'Demo technician account for app review.',
      notificationPrefs: {},
    },
  },
  {
    key: 'client',
    email: 'reviewer-client@leta.repair',
    role: 'customer',
    displayName: 'Casey Reviewer (demo)',
    profile: { companyName: 'Demo Facilities Co.', phone: null, state: 'VA', city: 'Lynchburg', zip: '24501', notificationPrefs: {} },
  },
  {
    key: 'delete',
    email: 'reviewer-delete@leta.repair',
    role: 'field_tech',
    displayName: 'Dana Delete (demo)',
    profile: {},
  },
];

const ymd = (daysFromNow) => {
  const d = new Date(Date.now() + daysFromNow * 864e5);
  return d.toISOString().slice(0, 10);
};

// Real registry ids, so the app can resolve names, Launchpad guides and the calculator's fee presets.
for (const id of ['field-nation', 'workmarket', 'indeed']) if (!core.getSource(id)) fail(`core registry has no source "${id}"`);
for (const id of ['networking', 'pos', 'cabling']) if (!core.SKILLS.some((s) => s.id === id)) fail(`core SKILLS has no "${id}"`);
const launchpadIds = new Set(core.launchpadSources({ audience: 'technician' }).map((s) => s.id));
for (const id of ['field-nation', 'workmarket']) if (!launchpadIds.has(id)) fail(`"${id}" is not a technician Launchpad source`);
const sourceName = (id) => core.getSource(id).name;

function trackerItems() {
  return [
    {
      title: 'POS terminal swap — Roanoke, VA',
      sourceId: 'field-nation',
      sourceName: sourceName('field-nation'),
      status: 'applied',
      notes: 'Sent a counter-offer at $55/hr. Follow up if no reply.',
      followUpAt: ymd(3),
    },
    { title: 'Wi-Fi access point refresh — Lynchburg, VA', sourceId: 'workmarket', sourceName: sourceName('workmarket'), status: 'interested', notes: '' },
    { title: 'Network technician (contract)', sourceId: 'indeed', sourceName: sourceName('indeed'), status: 'interviewing', notes: 'Phone screen done.' },
  ];
}

function savedSearch() {
  return {
    name: 'Networking jobs in Virginia',
    query: { q: 'network', skills: ['networking'], kinds: [], categories: [], groups: [], states: ['VA'], remote: false, minHourly: null, sourceIds: [], applyModes: [] },
    active: true,
    channel: 'in_app',
  };
}

function demoJob(clientUid, { id, title, status, description, skills, startInDays, estHours }) {
  const draft = {
    title,
    summary: description.split('. ')[0],
    description,
    kind: 'gig',
    workType: 'onsite',
    skills,
    location: { city: 'Lynchburg', state: 'VA', zip: '24501', remote: false },
    pay: { min: 45, max: 55, period: 'hour', currency: 'USD' },
    schedule: { startDate: ymd(startInDays), endDate: null, estHours, durationLabel: '1 day' },
    expiresAt: ymd(60),
    requirements: ['Own hand tools and a cable tester', 'Background check within 12 months'],
    poster: { name: 'Demo Facilities Co.', type: 'client' },
  };
  // Same path as clientSaveJobs: re-normalized by the backend rules, then status + content hash.
  const job = { ...logic.clientDraftToJob(core, draft, { uid: clientUid, posterName: 'Demo Facilities Co.' }), id, status };
  job.contentHash = core.contentHash(job);
  const nowIso = new Date().toISOString();
  return {
    ...job,
    postedAt: status === 'open' ? nowIso : job.postedAt,
    featured: false,
    featuredUntil: null,
    applicantCount: 0,
    submittedAt: null,
    ...(status === 'open' ? { moderation: { by: 'script:seed-reviewer-accounts', at: nowIso, action: 'approve', reason: 'Reviewer demo data' } } : {}),
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  };
}

const APPLICANT = {
  displayName: 'Jordan Demo (sample technician)',
  skills: ['networking', 'cabling'],
  certifications: ['CompTIA Network+', 'BICSI Installer 1'],
};

/* ------------------------------------------------------------------ */
/* Plan: look up the accounts and refuse anything that isn't ours      */
/* ------------------------------------------------------------------ */

const problems = [];
for (const acct of ACCOUNTS) {
  try {
    acct.user = await auth.getUserByEmail(acct.email);
  } catch (err) {
    if (err.code !== 'auth/user-not-found') throw err;
    acct.user = null;
  }
  if (!acct.user) continue;
  const claimsRole = acct.user.customClaims?.role;
  if (claimsRole === 'staff' || claimsRole === 'staff_inactive') {
    problems.push(`${acct.email} is a Leta staff account (${claimsRole}); refusing to turn it into a reviewer account.`);
  }
  const profile = await db.doc(`users/${acct.user.uid}`).get();
  const role = profile.exists ? profile.get('role') : undefined;
  if (role !== undefined && role !== acct.role) problems.push(`${acct.email} has users/${acct.user.uid}.role "${role}", expected "${acct.role}".`);
  const deletion = await db.doc(`account_deletions/${acct.user.uid}`).get();
  if (deletion.exists) {
    problems.push(`${acct.email} (uid ${acct.user.uid}) has an account deletion in progress (status ${deletion.get('status')}); let it finish, then re-run.`);
  }
}
const applicantDoc = await db.doc(`users/${DEMO_APPLICANT_UID}`).get();
if (applicantDoc.exists && applicantDoc.get('role') !== 'field_tech') problems.push(`users/${DEMO_APPLICANT_UID} exists with role "${applicantDoc.get('role')}".`);
// The demo job ids are reserved for this script. One may still belong to a previous reviewer-client
// account that a reviewer deleted (its users doc is gone); anything else is someone else's job.
const clientAcct = ACCOUNTS.find((a) => a.key === 'client');
for (const id of [OPEN_JOB_ID, DRAFT_JOB_ID]) {
  const job = await db.doc(`jobs/${id}`).get();
  if (!job.exists) continue;
  const owner = job.get('clientId');
  if (owner && owner === clientAcct.user?.uid) continue;
  if (owner && !(await db.doc(`users/${owner}`).get()).exists) continue;
  problems.push(`jobs/${id} belongs to ${owner || 'nobody'}, not the reviewer client; not touching it.`);
}
if (problems.length) fail(`refusing to continue:\n  - ${problems.join('\n  - ')}`);

for (const acct of ACCOUNTS) {
  const action = acct.user ? `reuse uid ${acct.user.uid}` : 'create a new Auth account';
  const password = !acct.user ? 'new password' : values['rotate-passwords'] ? 'rotate password' : 'keep password';
  console.log(`${acct.email}: ${action}; ${password}; reset profile and demo data`);
}
console.log(`users/${DEMO_APPLICANT_UID}: ${applicantDoc.exists ? 'reset' : 'create'} sample applicant profile (no Auth account)`);

if (!apply) {
  console.log('\nDry run — nothing written. Re-run with --apply to write.');
  process.exit(0);
}

/* ------------------------------------------------------------------ */
/* Apply                                                               */
/* ------------------------------------------------------------------ */

const newPassword = () => randomBytes(24).toString('base64url'); // 32 chars
const passwords = new Map(); // email → password (only the ones set in this run)

for (const acct of ACCOUNTS) {
  if (!acct.user) {
    const password = newPassword();
    acct.user = await auth.createUser({ email: acct.email, password, displayName: acct.displayName, emailVerified: true, disabled: false });
    passwords.set(acct.email, password);
  } else {
    const patch = { displayName: acct.displayName, emailVerified: true, disabled: false };
    if (values['rotate-passwords']) {
      patch.password = newPassword();
      passwords.set(acct.email, patch.password);
    }
    if (acct.user.multiFactor?.enrolledFactors?.length) patch.multiFactor = { enrolledFactors: null };
    acct.user = await auth.updateUser(acct.user.uid, patch);
  }
  // Same claims syncUserRoleClaims derives from users/{uid}.role, so the account is usable at once.
  await auth.setCustomUserClaims(acct.user.uid, { role: acct.role, tenantId: null });
  acct.uid = acct.user.uid;
}

// Write the password file before seeding, so a later failure never loses a freshly set password.
if (passwords.size) {
  await mkdir(dirname(outPath), { recursive: true, mode: 0o700 });
  let existing = [];
  try {
    existing = (await readFile(outPath, 'utf8')).split('\n').filter((l) => l && !l.startsWith('#'));
  } catch {
    /* first run */
  }
  const lines = new Map(existing.map((l) => [l.split('\t')[0], l]));
  for (const [email, password] of passwords) lines.set(email, `${email}\t${password}`);
  const order = ACCOUNTS.map((a) => a.email).filter((e) => lines.has(e));
  const body = [
    `# Leta app-review accounts (${values.project}). Secret: copy into Play Console → App access and the password manager, then delete this file.`,
    `# Updated ${new Date().toISOString()}. Format: email<TAB>password`,
    ...order.map((e) => lines.get(e)),
    '',
  ].join('\n');
  await writeFile(outPath, body, { mode: 0o600 });
}
try {
  await chmod(outPath, 0o600);
} catch {
  /* no file yet: nothing was ever written */
}

const tech = ACCOUNTS.find((a) => a.key === 'tech');
const client = ACCOUNTS.find((a) => a.key === 'client');
const reviewerUids = ACCOUNTS.map((a) => a.uid);

// 1. Profiles (full replace: resets anything a reviewer edited) and their demo subcollections.
for (const acct of ACCOUNTS) {
  const ref = db.doc(`users/${acct.uid}`);
  const before = await ref.get();
  await ref.set({
    role: acct.role,
    email: acct.email,
    displayName: acct.displayName,
    ...acct.profile,
    termsAcceptedAt: before.get('termsAcceptedAt') || FieldValue.serverTimestamp(),
    termsVersion: TERMS_VERSION,
    createdAt: before.get('createdAt') || FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  });
  for (const name of SUBCOLLECTIONS) await db.recursiveDelete(ref.collection(name));
}

// 2. Jobs the reviewer client owns and applications by or to any reviewer (incl. the sample applicant's).
const stale = new Map();
const collect = (snap) => snap.forEach((d) => stale.set(d.ref.path, d.ref));
collect(await db.collection('jobs').where('clientId', '==', client.uid).get());
for (const uid of reviewerUids) {
  collect(await db.collection('applications').where('techId', '==', uid).get());
  collect(await db.collection('applications').where('clientId', '==', uid).get());
}
collect(await db.collection('applications').where('techId', '==', DEMO_APPLICANT_UID).get());
for (const id of [OPEN_JOB_ID, DRAFT_JOB_ID]) {
  collect(await db.collection('applications').where('jobId', '==', id).get());
  const job = await db.doc(`jobs/${id}`).get(); // ownership checked above
  if (job.exists) stale.set(job.ref.path, job.ref);
}
{
  const refs = [...stale.values()];
  for (let i = 0; i < refs.length; i += 400) {
    const batch = db.batch();
    refs.slice(i, i + 400).forEach((r) => batch.delete(r));
    await batch.commit();
  }
}

// 3. Technician demo data.
const techRef = db.doc(`users/${tech.uid}`);
const now = () => Timestamp.now();
{
  const batch = db.batch();
  for (const item of trackerItems()) batch.set(techRef.collection('tracker').doc(), { ...item, createdAt: now(), updatedAt: now() });
  batch.set(techRef.collection('alerts').doc(), { ...savedSearch(), createdAt: now(), updatedAt: now() });
  for (const sourceId of ['field-nation', 'workmarket']) {
    batch.set(techRef.collection('launchpad').doc(sourceId), { sourceId, stepsDone: [0], status: 'in_progress', notes: '', updatedAt: now() });
  }
  batch.set(techRef.collection('notifications').doc(), {
    type: 'welcome',
    title: 'Welcome to Leta',
    body: 'Browse IT field jobs, save a search to get alerts, and track every job you apply to.',
    category: 'account',
    route: '/jobs',
    url: '/jobs.html',
    jobId: null,
    applicationId: null,
    supportTicketId: null,
    read: false,
    push: false,
    createdAt: now(),
  });
  await batch.commit();
}

// 4. Client demo jobs, the sample applicant and their application.
{
  const open = demoJob(client.uid, {
    id: OPEN_JOB_ID,
    title: 'DEMO – Network install, Lynchburg VA',
    status: 'open',
    description: 'Demo listing for app review. Install and patch 2 switches and 6 access points in a small office, then test every drop. No real work is offered.',
    skills: ['networking', 'cabling'],
    startInDays: 10,
    estHours: 6,
  });
  const draftJob = demoJob(client.uid, {
    id: DRAFT_JOB_ID,
    title: 'DEMO – Printer swap, Lynchburg VA',
    status: 'draft',
    description: 'Demo draft for app review. Swap 3 network printers and confirm scanning to email. No real work is offered.',
    skills: ['printers'],
    startInDays: 14,
    estHours: 3,
  });
  const appId = `${OPEN_JOB_ID}__${DEMO_APPLICANT_UID}`;
  const batch = db.batch();
  batch.set(db.doc(`users/${DEMO_APPLICANT_UID}`), {
    role: 'field_tech',
    displayName: APPLICANT.displayName,
    state: 'VA',
    city: 'Lynchburg',
    skills: APPLICANT.skills,
    certifications: APPLICANT.certifications,
    createdAt: applicantDoc.get('createdAt') || FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  });
  batch.set(db.doc(`jobs/${OPEN_JOB_ID}`), { ...open, applicantCount: 1 });
  batch.set(db.doc(`jobs/${DRAFT_JOB_ID}`), draftJob);
  batch.set(db.doc(`applications/${appId}`), {
    jobId: OPEN_JOB_ID,
    jobTitle: open.title,
    techId: DEMO_APPLICANT_UID,
    techName: APPLICANT.displayName,
    techSkills: APPLICANT.skills,
    techState: 'VA',
    techCity: 'Lynchburg',
    techCertifications: APPLICANT.certifications,
    techVerified: false,
    techPro: false,
    clientId: client.uid,
    note: 'Sample application for app review: 8 years of network installs in central Virginia, available next week.',
    rate: 55,
    availability: 'This week',
    status: 'submitted',
    history: [{ status: 'submitted', by: 'tech', at: new Date().toISOString() }],
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  });
  await batch.commit();
}

for (const acct of ACCOUNTS) console.log(`✓ ${acct.email} → uid ${acct.uid}`);
console.log(`✓ demo data reset: ${stale.size} stale job/application doc(s) removed; tracker 3, saved search 1, Launchpad 2, notification 1, jobs 2, application 1`);
if (passwords.size) {
  console.log(`✓ ${passwords.size} password(s) written to ${outPath} (mode 0600). Copy them into Play Console and your password manager, then delete the file.`);
} else {
  console.log('Passwords unchanged (pass --rotate-passwords to reset them).');
}
process.exit(0);
