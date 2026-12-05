/**
 * Ops scripts for the mobile app, run as child processes against the emulators:
 *   scripts/mobile/set-mobile-config.mjs      (config/mobile, public-read forced-update/flags doc)
 *   scripts/mobile/seed-reviewer-accounts.mjs (Play reviewer accounts + demo data)
 *   scripts/staff/delete-account.mjs          (account deletion requested by email)
 * Run: npm test (from tests/emulator) — starts the emulators.
 */
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PROJECT = 'demo-leta';
const root = path.join(__dirname, '..', '..');
const fnDir = path.join(root, 'functions');
const admin = require(path.join(fnDir, 'node_modules', 'firebase-admin'));

let db;
let auth;
let tmp;

function run(script, args = []) {
  const res = spawnSync(process.execPath, [path.join(root, 'scripts', 'mobile', script), '--project', PROJECT, ...args], {
    env: { ...process.env, GCLOUD_PROJECT: PROJECT },
    encoding: 'utf8',
    timeout: 60_000,
  });
  return { code: res.status, out: `${res.stdout}\n${res.stderr}`, stdout: res.stdout, stderr: res.stderr };
}

async function clearFirestore() {
  const res = await fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' });
  assert.ok(res.ok, 'clear firestore');
}
async function clearAuth() {
  const res = await fetch(`http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/emulator/v1/projects/${PROJECT}/accounts`, { method: 'DELETE' });
  assert.ok(res.ok, 'clear auth');
}
async function signIn(email, password) {
  const res = await fetch(`http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-key`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password, returnSecureToken: true }),
  });
  return res.ok;
}
const count = async (q) => (await q.count().get()).data().count;

before(async () => {
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST && process.env.FIREBASE_AUTH_EMULATOR_HOST, 'run via firebase emulators:exec');
  if (!admin.apps.length) admin.initializeApp({ projectId: PROJECT });
  db = admin.firestore();
  auth = admin.auth();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'leta-scripts-test-'));
  await clearFirestore();
  await clearAuth();
});
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe('set-mobile-config', () => {
  test('pure helpers: defaults, validation, merge and diff', async () => {
    const lib = await import(path.join(root, 'scripts', 'mobile', 'lib', 'mobile-config.mjs'));
    const fresh = lib.applyMobileConfigChanges(null, {});
    assert.deepEqual(fresh.errors, []);
    assert.equal(fresh.after.android.minBuild, 1000001);
    assert.equal(fresh.after.android.storeUrl, 'https://play.google.com/store/apps/details?id=repair.leta.app');
    assert.deepEqual(fresh.after.features, { pushNotifications: false, alertDeliveryAllPlans: false, contactAfterHire: false });

    const stored = { ...fresh.after, junk: 1, features: { ...fresh.after.features, notAFlag: true } };
    const r = lib.applyMobileConfigChanges(stored, { androidLatestBuild: 1000005, features: { pushNotifications: true } });
    assert.deepEqual(r.errors, []);
    assert.deepEqual(r.changed, ['android.latestBuild', 'features.pushNotifications']);
    assert.equal(r.after.junk, undefined, 'unknown top-level keys are dropped');
    assert.equal(r.after.features.notAFlag, undefined, 'unknown flags are dropped');

    assert.match(lib.applyMobileConfigChanges(null, { androidLatestBuild: 5 }).errors.join(), /latestBuild/);
    assert.match(lib.applyMobileConfigChanges(null, { iosStoreUrl: 'http://example.com' }).errors.join(), /https/);
    assert.match(lib.applyMobileConfigChanges(null, { maintenance: 'x'.repeat(281) }).errors.join(), /maintenance\.message/);
    assert.throws(() => lib.parseFeatureFlags(['bogus=true']), /Unknown feature/);
    assert.throws(() => lib.parseFeatureFlags(['pushNotifications=yes']), /name=true\|false/);
    assert.throws(() => lib.parseBuild('-1', '--android-min-build'), /non-negative integer/);
    assert.throws(() => lib.parseBuild('1.5', '--android-min-build'), /non-negative integer/);
  });

  test('dry run writes nothing; --apply writes the validated doc and an audit entry', async () => {
    const dry = run('set-mobile-config.mjs');
    assert.equal(dry.code, 0, dry.out);
    assert.match(dry.stdout, /Dry run/);
    assert.equal((await db.doc('config/mobile').get()).exists, false);

    const r = run('set-mobile-config.mjs', ['--apply', '--by', 'founder']);
    assert.equal(r.code, 0, r.out);
    const doc = (await db.doc('config/mobile').get()).data();
    assert.ok(doc.updatedAt instanceof admin.firestore.Timestamp);
    delete doc.updatedAt;
    assert.deepEqual(doc, {
      android: { minBuild: 1000001, latestBuild: 1000001, storeUrl: 'https://play.google.com/store/apps/details?id=repair.leta.app' },
      ios: { minBuild: 0, latestBuild: 0, storeUrl: null },
      maintenance: { active: false, message: null },
      features: { pushNotifications: false, alertDeliveryAllPlans: false, contactAfterHire: false },
      supportUrl: 'https://leta.repair/app-legal/help.html',
      deleteAccountUrl: 'https://leta.repair/delete-account.html',
      updatedBy: 'founder',
    });
    const audit = await db.collection('audit_log').where('action', '==', 'config.mobile.update').get();
    assert.equal(audit.size, 1);
    assert.equal(audit.docs[0].get('actorId'), 'script:set-mobile-config');
    assert.equal(audit.docs[0].get('target'), 'config/mobile');
    assert.equal(audit.docs[0].get('details').by, 'founder');
  });

  test('flags change only what they name; stray keys are dropped; no-op re-apply writes nothing', async () => {
    await db.doc('config/mobile').set({ junk: 'x' }, { merge: true });
    const r = run('set-mobile-config.mjs', ['--apply', '--android-min-build', '1000002', '--android-latest-build', '1000003',
      '--feature', 'pushNotifications=true', '--feature', 'contactAfterHire=true', '--maintenance', 'Back at 5 pm ET']);
    assert.equal(r.code, 0, r.out);
    let doc = (await db.doc('config/mobile').get()).data();
    assert.deepEqual(doc.android, { minBuild: 1000002, latestBuild: 1000003, storeUrl: 'https://play.google.com/store/apps/details?id=repair.leta.app' });
    assert.deepEqual(doc.features, { pushNotifications: true, alertDeliveryAllPlans: false, contactAfterHire: true });
    assert.deepEqual(doc.maintenance, { active: true, message: 'Back at 5 pm ET' });
    assert.equal(doc.junk, undefined);
    assert.equal(doc.updatedBy, 'set-mobile-config');
    const last = (await db.collection('audit_log').orderBy('at', 'desc').limit(1).get()).docs[0].get('details');
    assert.deepEqual(last.changed.sort(), ['android.latestBuild', 'android.minBuild', 'features.contactAfterHire', 'features.pushNotifications', 'maintenance.active', 'maintenance.message'].sort());

    const off = run('set-mobile-config.mjs', ['--apply', '--maintenance', 'off']);
    assert.equal(off.code, 0, off.out);
    doc = (await db.doc('config/mobile').get()).data();
    assert.deepEqual(doc.maintenance, { active: false, message: null });
    assert.equal(doc.features.pushNotifications, true, 'earlier flags are preserved');

    const audits = await count(db.collection('audit_log'));
    const same = run('set-mobile-config.mjs', ['--apply']);
    assert.equal(same.code, 0, same.out);
    assert.match(same.stdout, /Nothing to change/);
    assert.equal(await count(db.collection('audit_log')), audits);
  });

  test('invalid input exits non-zero and leaves the doc alone', async () => {
    const before = (await db.doc('config/mobile').get()).data();
    for (const args of [
      ['--android-latest-build', '5'],
      ['--android-min-build', 'abc'],
      ['--feature', 'bogus=true'],
      ['--feature', 'pushNotifications=maybe'],
      ['--ios-store-url', 'http://apps.apple.com/app/leta'],
      ['--maintenance', 'x'.repeat(300)],
      ['--by', 'someone@example.com; rm -rf /'],
      ['--unknown-flag', '1'],
    ]) {
      const r = run('set-mobile-config.mjs', ['--apply', ...args]);
      assert.notEqual(r.code, 0, `${args.join(' ')} should fail:\n${r.out}`);
      assert.match(r.stderr, /set-mobile-config:/, args.join(' '));
    }
    assert.deepEqual((await db.doc('config/mobile').get()).data(), before);
  });
});

describe('seed-reviewer-accounts', () => {
  const EMAILS = ['reviewer-tech@leta.repair', 'reviewer-client@leta.repair', 'reviewer-delete@leta.repair'];
  const out = () => path.join(tmp, 'secrets', 'reviewer-accounts.txt');
  const readPasswords = () => Object.fromEntries(fs.readFileSync(out(), 'utf8').split('\n').filter((l) => l && !l.startsWith('#')).map((l) => l.split('\t')));
  const uidOf = async (email) => (await auth.getUserByEmail(email)).uid;

  async function snapshotCounts() {
    const tech = await uidOf(EMAILS[0]);
    const client = await uidOf(EMAILS[1]);
    const sub = (uid, name) => count(db.collection(`users/${uid}/${name}`));
    return {
      tracker: await sub(tech, 'tracker'),
      alerts: await sub(tech, 'alerts'),
      launchpad: await sub(tech, 'launchpad'),
      techNotifications: await sub(tech, 'notifications'),
      clientJobs: await count(db.collection('jobs').where('clientId', '==', client)),
      applications: await count(db.collection('applications')),
    };
  }

  test('dry run creates nothing; refuses an output file inside the repo', async () => {
    const dry = run('seed-reviewer-accounts.mjs', ['--out', out()]);
    assert.equal(dry.code, 0, dry.out);
    assert.match(dry.stdout, /Dry run/);
    assert.equal((await auth.listUsers()).users.length, 0);
    assert.equal(fs.existsSync(out()), false);
    const inRepo = run('seed-reviewer-accounts.mjs', ['--apply', '--out', path.join(root, 'reviewers.txt')]);
    assert.notEqual(inRepo.code, 0);
    assert.match(inRepo.stderr, /inside the repository/);
    assert.equal((await auth.listUsers()).users.length, 0);
  });

  test('--apply creates the three accounts and demo data; passwords only go to a 0600 file', async () => {
    const r = run('seed-reviewer-accounts.mjs', ['--apply', '--out', out()]);
    assert.equal(r.code, 0, r.out);

    // Password file: 0600, one line per account, never echoed.
    assert.equal(fs.statSync(out()).mode & 0o777, 0o600);
    const pw = readPasswords();
    assert.deepEqual(Object.keys(pw).sort(), [...EMAILS].sort());
    for (const [email, password] of Object.entries(pw)) {
      assert.ok(password.length >= 20, email);
      assert.ok(!r.out.includes(password), `password for ${email} leaked to the console`);
      assert.ok(await signIn(email, password), `${email} can sign in`);
    }

    // Auth + profiles.
    for (const email of EMAILS) {
      const user = await auth.getUserByEmail(email);
      assert.equal(user.emailVerified, true, email);
      assert.equal(user.disabled, false, email);
      const profile = (await db.doc(`users/${user.uid}`).get()).data();
      assert.equal(profile.email, email);
      assert.equal(profile.termsVersion, '2026-12');
      for (const k of ['perms', 'staffTitle', 'plan', 'verified', 'entitlements', 'vetting', 'stripeCustomerId', 'accountStatus', 'flags', 'accountNotes', 'tenantId']) {
        assert.equal(profile[k], undefined, `${email}: no protected field ${k}`);
      }
      assert.equal(user.customClaims.role, profile.role);
    }
    const techUid = await uidOf(EMAILS[0]);
    const clientUid = await uidOf(EMAILS[1]);
    const tech = (await db.doc(`users/${techUid}`).get()).data();
    assert.equal(tech.role, 'field_tech');
    assert.deepEqual([tech.state, tech.zip, tech.city], ['VA', '24501', 'Lynchburg']);
    assert.deepEqual(tech.skills, ['networking', 'pos']);
    assert.equal((await db.doc(`users/${clientUid}`).get()).get('companyName'), 'Demo Facilities Co.');
    assert.equal((await db.doc(`users/${await uidOf(EMAILS[2])}`).get()).get('role'), 'field_tech');

    // Technician demo data.
    const tracker = (await db.collection(`users/${techUid}/tracker`).get()).docs.map((d) => d.data());
    assert.equal(tracker.length, 3);
    assert.equal(tracker.filter((t) => /^\d{4}-\d{2}-\d{2}$/.test(t.followUpAt || '')).length, 1);
    const alerts = (await db.collection(`users/${techUid}/alerts`).get()).docs.map((d) => d.data());
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].active, true);
    assert.equal(alerts[0].channel, 'in_app');
    assert.ok(alerts[0].name.length <= 120);
    assert.equal((await db.collection(`users/${techUid}/launchpad`).get()).size, 2);
    const notes = (await db.collection(`users/${techUid}/notifications`).get()).docs.map((d) => d.data());
    assert.equal(notes.length, 1);
    assert.ok(notes[0].createdAt instanceof admin.firestore.Timestamp, 'notification createdAt is a Timestamp');
    assert.equal(notes[0].category, 'account');

    // Client demo jobs + the sample applicant.
    const open = (await db.doc('jobs/leta-client__reviewer-demo-open').get()).data();
    assert.equal(open.title, 'DEMO – Network install, Lynchburg VA');
    assert.equal(open.status, 'open');
    assert.equal(open.visibility, 'public');
    assert.equal(open.applyMode, 'leta');
    assert.equal(open.sourceId, 'leta-client');
    assert.equal(open.clientId, clientUid);
    assert.equal(open.applicantCount, 1);
    assert.ok(Date.parse(open.expiresAt) > Date.now() + 30 * 864e5);
    const draft = (await db.doc('jobs/leta-client__reviewer-demo-draft').get()).data();
    assert.equal(draft.status, 'draft');
    assert.equal(draft.clientId, clientUid);
    const app = (await db.doc('applications/leta-client__reviewer-demo-open__leta-demo-applicant').get()).data();
    assert.equal(app.status, 'submitted');
    assert.equal(app.clientId, clientUid);
    assert.equal(app.techId, 'leta-demo-applicant');
    assert.equal(app.rate, 55);
    assert.equal(app.history.length, 1);
    assert.equal((await db.doc('users/leta-demo-applicant').get()).get('role'), 'field_tech');
  });

  test('re-running resets demo data idempotently and keeps passwords; --rotate-passwords changes them', async () => {
    const techUid = await uidOf(EMAILS[0]);
    const clientUid = await uidOf(EMAILS[1]);
    const counts = await snapshotCounts();
    const fileBefore = fs.readFileSync(out(), 'utf8');

    // What a reviewer does during review: adds tracker items, applies, posts a job, registers a device.
    await db.collection(`users/${techUid}/tracker`).add({ title: 'Reviewer added', status: 'interested' });
    await db.doc(`applications/leta-client__reviewer-demo-open__${techUid}`).set({ jobId: 'leta-client__reviewer-demo-open', techId: techUid, clientId: clientUid, status: 'submitted' });
    await db.doc('jobs/leta-client__reviewer-posted').set({ clientId: clientUid, status: 'pending_review', title: 'Posted in review' });
    await db.doc(`users/${techUid}/devices/dev_0123456789abcdef`).set({ token: 't', enabled: true });
    await db.doc(`users/${techUid}`).update({ displayName: 'Changed by reviewer' });
    await db.doc('users/someone-else').set({ role: 'field_tech', displayName: 'Not a reviewer' });
    await db.doc('users/someone-else/tracker/x').set({ title: 'keep me' });

    const r = run('seed-reviewer-accounts.mjs', ['--apply', '--out', out()]);
    assert.equal(r.code, 0, r.out);
    assert.match(r.stdout, /Passwords unchanged/);
    assert.equal(fs.readFileSync(out(), 'utf8'), fileBefore, 'password file untouched');
    assert.deepEqual(await snapshotCounts(), counts);
    assert.equal(await uidOf(EMAILS[0]), techUid, 'existing accounts are reused');
    assert.equal((await db.doc('jobs/leta-client__reviewer-posted').get()).exists, false);
    assert.equal((await db.doc(`users/${techUid}`).get()).get('displayName'), 'Riley Reviewer (demo)');
    assert.equal((await db.doc(`users/${techUid}/devices/dev_0123456789abcdef`).get()).exists, true, 'devices are left alone');
    assert.equal((await db.doc('users/someone-else/tracker/x').get()).exists, true, 'other users untouched');
    for (const [email, password] of Object.entries(readPasswords())) assert.ok(await signIn(email, password), email);

    const oldPw = readPasswords();
    const rot = run('seed-reviewer-accounts.mjs', ['--apply', '--rotate-passwords', '--out', out()]);
    assert.equal(rot.code, 0, rot.out);
    const newPw = readPasswords();
    for (const email of EMAILS) {
      assert.notEqual(newPw[email], oldPw[email]);
      assert.ok(!rot.out.includes(newPw[email]));
      assert.ok(await signIn(email, newPw[email]));
      assert.equal(await signIn(email, oldPw[email]), false);
    }
    assert.equal(fs.statSync(out()).mode & 0o777, 0o600);
  });

  test('a deleted reviewer-delete account is recreated with a new uid; staff or wrong-role emails are refused', async () => {
    const oldUid = await uidOf(EMAILS[2]);
    await auth.deleteUser(oldUid);
    await db.doc(`users/${oldUid}`).delete();
    await db.doc(`account_deletions/${oldUid}`).set({ status: 'completed' });
    const r = run('seed-reviewer-accounts.mjs', ['--apply', '--out', out()]);
    assert.equal(r.code, 0, r.out);
    const newUid = await uidOf(EMAILS[2]);
    assert.notEqual(newUid, oldUid);
    assert.ok(await signIn(EMAILS[2], readPasswords()[EMAILS[2]]), 'new password written for the recreated account');

    // A reviewer email that has become a staff account is never touched.
    const clientUid = await uidOf(EMAILS[1]);
    await auth.setCustomUserClaims(clientUid, { role: 'staff', staffTitle: 'founder', perms: [] });
    const refused = run('seed-reviewer-accounts.mjs', ['--apply', '--out', out()]);
    assert.notEqual(refused.code, 0);
    assert.match(refused.stderr, /staff account/);
    await auth.setCustomUserClaims(clientUid, { role: 'customer', tenantId: null });

    await db.doc(`users/${clientUid}`).update({ role: 'field_tech' });
    const wrongRole = run('seed-reviewer-accounts.mjs', ['--apply', '--out', out()]);
    assert.notEqual(wrongRole.code, 0);
    assert.match(wrongRole.stderr, /expected "customer"/);
  });
});

describe('staff delete-account', () => {
  function runStaff(args, env = {}) {
    const res = spawnSync(process.execPath, [path.join(root, 'scripts', 'staff', 'delete-account.mjs'), '--project', PROJECT, ...args], {
      env: { ...process.env, GCLOUD_PROJECT: PROJECT, STRIPE_SECRET_KEY: '', ...env },
      encoding: 'utf8',
      timeout: 60_000,
    });
    return { code: res.status, out: `${res.stdout}\n${res.stderr}`, stdout: res.stdout, stderr: res.stderr };
  }

  test('dry run by default; --apply deletes through the shared module; refuses staff and unconfigured Stripe', async () => {
    await auth.createUser({ uid: 'emailreq1', email: 'emailreq1@example.com', password: 'secret-pass-9' });
    await db.doc('users/emailreq1').set({ role: 'field_tech', displayName: 'By Email' });
    await db.doc('users/emailreq1/savedJobs/j1').set({ x: 1 });

    const usage = runStaff([]);
    assert.notEqual(usage.code, 0);
    assert.match(usage.stderr, /exactly one of --uid or --email/);

    const dry = runStaff(['--email', 'emailreq1@example.com']);
    assert.equal(dry.code, 0, dry.out);
    assert.match(dry.stdout, /Dry run only/);
    assert.doesNotMatch(dry.stdout, /emailreq1@example\.com/, 'the email is not echoed');
    assert.equal((await db.doc('users/emailreq1').get()).exists, true);
    assert.equal((await db.doc('account_deletions/emailreq1').get()).exists, false);

    const applied = runStaff(['--email', 'emailreq1@example.com', '--apply', '--by', 'founder', '--reason', 'Asked by email']);
    assert.equal(applied.code, 0, applied.out);
    assert.match(applied.stdout, /Deleted emailreq1/);
    assert.equal((await db.doc('users/emailreq1').get()).exists, false);
    await assert.rejects(auth.getUser('emailreq1'), (err) => err.code === 'auth/user-not-found');
    const t = (await db.doc('account_deletions/emailreq1').get()).data();
    assert.deepEqual([t.status, t.source, t.reason, t.requestedBy], ['completed', 'staff', 'Asked by email', 'script:founder']);
    assert.match(runStaff(['--uid', 'emailreq1']).stdout, /already deleted/);

    await auth.createUser({ uid: 'staffreq1', email: 'staffreq1@example.com' });
    await auth.setCustomUserClaims('staffreq1', { role: 'staff', staffTitle: 'support', perms: [] });
    const staff = runStaff(['--uid', 'staffreq1', '--apply']);
    assert.notEqual(staff.code, 0);
    assert.match(staff.stderr, /staff account/);
    assert.equal((await auth.getUser('staffreq1')).disabled, false);

    await auth.createUser({ uid: 'payreq1', email: 'payreq1@example.com' });
    await db.doc('entitlements/payreq1').set({ plan: 'pro', status: 'active', stripeCustomerId: 'cus_x' });
    const pay = runStaff(['--uid', 'payreq1', '--apply']);
    assert.notEqual(pay.code, 0);
    assert.match(pay.stderr, /STRIPE_SECRET_KEY/);
    assert.equal((await db.doc('entitlements/payreq1').get()).exists, true);
  });
});
