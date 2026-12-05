/**
 * Cloud Functions platform handlers against the Firestore + Auth emulators.
 * Handlers are called directly with a fake callable `request` (auth + data).
 */
const { describe, test, before, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const fnDir = path.join(__dirname, '..', '..', 'functions');
const admin = require(path.join(fnDir, 'node_modules', 'firebase-admin'));
const handlers = require(path.join(fnDir, 'lib', 'platform', 'handlers'));
const { loadCore } = require(path.join(fnDir, 'lib', 'core'));

const PROJECT = 'demo-leta';
let ctx;
let db;
let core;

const req = (uid, token, data) => ({ auth: uid ? { uid, token: { uid, ...token } } : undefined, data });
const founder = () => ({ role: 'staff', staffTitle: 'founder', perms: core.permsForTitle('founder') });
const dispatcher = () => ({ role: 'staff', staffTitle: 'dispatcher', perms: core.permsForTitle('dispatcher') });
const code = (re, message) => (err) => {
  assert.match(String(err.code), re);
  if (message) assert.match(String(err.message), message);
  return true;
};
const DAY = 864e5;

async function clearFirestore() {
  const res = await fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' });
  assert.ok(res.ok, 'clear firestore');
}
async function clearAuth() {
  const res = await fetch(`http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/emulator/v1/projects/${PROJECT}/accounts`, { method: 'DELETE' });
  assert.ok(res.ok, 'clear auth');
}

/** Password sign-in against the Auth emulator's REST API; null when refused. */
async function signIn(email, password) {
  const res = await fetch(`http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-key`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password, returnSecureToken: true }),
  });
  return res.ok ? res.json() : null;
}

// Stripe price ids the functions map to plans (functions/.env STRIPE_PRICE_*).
const PRICES = { STRIPE_PRICE_TECH_PRO_MONTHLY: 'price_test_pro_m', STRIPE_PRICE_CLIENT_BUSINESS_MONTHLY: 'price_test_biz_m' };

// Fake Stripe: subscriptions.retrieve returns each subscription's *current* state, which tests change
// with stripeSub() — webhook events may carry an older snapshot.
const stripeSubs = new Map();
function stripeSub(id, { price = PRICES.STRIPE_PRICE_TECH_PRO_MONTHLY, status = 'active', metadata = { uid: 'tech1', planId: 'tech_pro_monthly' } } = {}) {
  const sub = { id, object: 'subscription', status, current_period_end: 4102444800, cancel_at_period_end: false, customer: 'cus_1', metadata, items: { data: [{ price: { id: price } }] } };
  stripeSubs.set(id, sub);
  return structuredClone(sub);
}
const fakeStripe = {
  subscriptions: {
    retrieve: async (id) => {
      if (!stripeSubs.has(id)) throw Object.assign(new Error(`No such subscription: '${id}'`), { code: 'resource_missing' });
      return structuredClone(stripeSubs.get(id));
    },
  },
};
const subEvent = (id, type, object) => ({ id, type, data: { object } });

before(async () => {
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST && process.env.FIREBASE_AUTH_EMULATOR_HOST, 'run via firebase emulators:exec');
  if (!admin.apps.length) admin.initializeApp({ projectId: PROJECT });
  db = admin.firestore();
  core = await loadCore();
  ctx = { db, admin, core, stripe: fakeStripe };
  Object.assign(process.env, PRICES);
});

beforeEach(async () => {
  await clearFirestore();
  await clearAuth();
  stripeSubs.clear();
  delete process.env.AUTO_APPROVE_CLIENT_JOBS;
  await db.doc('users/client1').set({ role: 'customer', displayName: 'Hill City Retail' });
  await db.doc('users/client2').set({ role: 'customer', displayName: 'Other Co' });
  await db.doc('users/tech1').set({ role: 'field_tech', displayName: 'Tia Tech', skills: ['cabling'] });
  await db.doc('staff/founder1').set({ uid: 'founder1', title: 'founder', active: true });
});

const draft = (title, extra = {}) => ({ title, description: 'Pull and terminate 12 Cat6 drops.', locationText: 'Lynchburg, VA', payText: '$45/hr', ...extra });

describe('client posting', () => {
  test('drafts save; publishing respects the free active-job limit', async () => {
    const r1 = await handlers.clientSaveJobs(ctx, req('client1', { role: 'customer' }, { jobs: [draft('Cat6 drops at clinic'), draft('Install 3 APs in office')], publish: true }));
    assert.equal(r1.saved.length, 2);
    assert.deepEqual(r1.saved.map((s) => s.status).sort(), ['draft', 'pending_review']);
    assert.equal(r1.errors.length, 1);
    assert.match(r1.errors[0].message, /active job/);
    const stored = (await db.doc(`jobs/${r1.saved[0].id}`).get()).data();
    assert.equal(stored.clientId, 'client1');
    assert.equal(stored.sourceId, 'leta-client');
  });

  test('Business plan lifts the limit', async () => {
    await db.doc('entitlements/client1').set({ plan: 'business', status: 'active', currentPeriodEnd: '2099-01-01T00:00:00Z' });
    const r = await handlers.clientSaveJobs(ctx, req('client1', { role: 'customer' }, { jobs: [draft('Job one here'), draft('Job two here')], publish: true }));
    assert.deepEqual(r.saved.map((s) => s.status), ['pending_review', 'pending_review']);
  });

  test("technicians can't post and a client can't overwrite another client's job", async () => {
    await assert.rejects(handlers.clientSaveJobs(ctx, req('tech1', { role: 'field_tech' }, { jobs: [draft('Some job title')] })), code(/permission-denied/));
    const a = await handlers.clientSaveJobs(ctx, req('client1', { role: 'customer' }, { jobs: [draft('Client one job')] }));
    const victimId = a.saved[0].id;
    const b = await handlers.clientSaveJobs(ctx, req('client2', { role: 'customer' }, { jobs: [{ ...draft('Hijacked title'), id: victimId }] }));
    assert.notEqual(b.saved[0].id, victimId);
    assert.equal((await db.doc(`jobs/${victimId}`).get()).data().title, 'Client one job');
  });

  test('job actions', async () => {
    const r = await handlers.clientSaveJobs(ctx, req('client1', { role: 'customer' }, { jobs: [draft('Deletable draft job')] }));
    const id = r.saved[0].id;
    await assert.rejects(handlers.clientJobAction(ctx, req('client2', { role: 'customer' }, { id, action: 'delete' })), code(/permission-denied/));
    assert.deepEqual(await handlers.clientJobAction(ctx, req('client1', { role: 'customer' }, { id, action: 'publish' })), { id, status: 'pending_review' });
    await assert.rejects(handlers.clientJobAction(ctx, req('client1', { role: 'customer' }, { id, action: 'delete' })), code(/failed-precondition/));
    assert.equal((await handlers.clientJobAction(ctx, req('client1', { role: 'customer' }, { id, action: 'close' }))).status, 'closed');
  });

  test('active staff publishers get the same unlimited treatment in save and job actions', async () => {
    await db.doc('staff/disp1').set({ uid: 'disp1', title: 'dispatcher', active: true });
    const r = await handlers.clientSaveJobs(ctx, req('disp1', dispatcher(), { jobs: [draft('Staff job number one'), draft('Staff job number two'), draft('Staff job number three')] }));
    assert.deepEqual(r.saved.map((s) => s.status), ['draft', 'draft', 'draft']);
    for (const { id } of r.saved) {
      assert.equal((await handlers.clientJobAction(ctx, req('disp1', dispatcher(), { id, action: 'publish' }))).status, 'pending_review');
    }
    const more = await handlers.clientSaveJobs(ctx, req('disp1', dispatcher(), { jobs: [draft('Staff job number four')], publish: true }));
    assert.deepEqual(more.saved.map((s) => s.status), ['pending_review']);
    assert.equal(more.errors.length, 0);
  });

  test('a deactivated staffer — stale staff token or staff_inactive token — can no longer post or manage their jobs', async () => {
    process.env.AUTO_APPROVE_CLIENT_JOBS = 'true';
    await db.doc('staff/disp1').set({ uid: 'disp1', title: 'dispatcher', active: true });
    const r = await handlers.clientSaveJobs(ctx, req('disp1', dispatcher(), { jobs: [draft('Posted while active'), draft('Second staff posting'), draft('Staff draft job')] }));
    const [closedId, liveId, draftId] = r.saved.map((s) => s.id);
    await handlers.clientJobAction(ctx, req('disp1', dispatcher(), { id: closedId, action: 'publish' }));
    await handlers.clientJobAction(ctx, req('disp1', dispatcher(), { id: closedId, action: 'close' }));
    assert.equal((await handlers.clientJobAction(ctx, req('disp1', dispatcher(), { id: liveId, action: 'publish' }))).status, 'open');

    await db.doc('staff/disp1').update({ active: false });
    const inactive = { role: 'staff_inactive' }; // the token they get on their next sign-in
    const denied = code(/permission-denied/);
    for (const token of [dispatcher(), inactive]) {
      await assert.rejects(handlers.clientSaveJobs(ctx, req('disp1', token, { jobs: [draft('Posted after deactivation')], publish: true })), denied);
      await assert.rejects(handlers.clientSaveJobs(ctx, req('disp1', token, { jobs: [{ ...draft('Staff draft job'), id: draftId }], publish: true })), denied);
      await assert.rejects(handlers.clientJobAction(ctx, req('disp1', token, { id: liveId, action: 'close' })), denied);
      await assert.rejects(handlers.clientJobAction(ctx, req('disp1', token, { id: closedId, action: 'reopen' })), denied);
      await assert.rejects(handlers.clientJobAction(ctx, req('disp1', token, { id: draftId, action: 'publish' })), denied);
      await assert.rejects(handlers.clientJobAction(ctx, req('disp1', token, { id: draftId, action: 'delete' })), denied);
    }
    const statuses = await Promise.all([closedId, liveId, draftId].map(async (id) => (await db.doc(`jobs/${id}`).get()).data().status));
    assert.deepEqual(statuses, ['closed', 'open', 'draft']);
    // Technicians never manage jobs either (even one that is theirs by id).
    await db.doc(`jobs/${draftId}`).update({ clientId: 'tech1' });
    await assert.rejects(handlers.clientJobAction(ctx, req('tech1', { role: 'field_tech' }, { id: draftId, action: 'delete' })), denied);
  });

  test('a batch naming the same job twice saves the first copy and reports the duplicate', async () => {
    const r = await handlers.clientSaveJobs(ctx, req('client1', { role: 'customer' }, { jobs: [draft('First import row', { externalId: 'WO-7' }), draft('Second import row', { externalId: 'WO-7' })], publish: true }));
    assert.deepEqual(r.saved.map((s) => [s.index, s.status]), [[0, 'pending_review']]);
    assert.deepEqual(r.errors.map((e) => e.index), [1]);
    assert.match(r.errors[0].message, /already in this batch/);
    assert.equal((await db.doc(`jobs/${r.saved[0].id}`).get()).data().title, 'First import row');
  });

  test('suspended accounts cannot post, change jobs or apply', async () => {
    const r = await handlers.clientSaveJobs(ctx, req('client1', { role: 'customer' }, { jobs: [draft('Posted before suspension')] }));
    const id = r.saved[0].id;
    await db.doc('users/client1').update({ accountStatus: 'suspended' });
    const suspended = code(/permission-denied/, /suspended/);
    await assert.rejects(handlers.clientSaveJobs(ctx, req('client1', { role: 'customer' }, { jobs: [draft('Posted while suspended')] })), suspended);
    await assert.rejects(handlers.clientJobAction(ctx, req('client1', { role: 'customer' }, { id, action: 'publish' })), suspended);
    assert.equal((await db.doc(`jobs/${id}`).get()).data().status, 'draft');

    // Reactivated accounts work again.
    await db.doc('users/client1').update({ accountStatus: 'active' });
    assert.equal((await handlers.clientJobAction(ctx, req('client1', { role: 'customer' }, { id, action: 'publish' }))).status, 'pending_review');
    await handlers.staffModerateJob(ctx, req('founder1', founder(), { id, action: 'approve' }));
    await db.doc('users/tech1').update({ accountStatus: 'suspended' });
    await assert.rejects(handlers.applyToJob(ctx, req('tech1', { role: 'field_tech' }, { jobId: id })), suspended);
    assert.equal((await db.doc(`applications/${id}__tech1`).get()).exists, false);
    await db.doc('users/tech1').update({ accountStatus: 'active' });
    assert.ok((await handlers.applyToJob(ctx, req('tech1', { role: 'field_tech' }, { jobId: id }))).applicationId);
  });

  test('a job past its closing date cannot be reopened or approved; a reopen clears closedReason', async () => {
    process.env.AUTO_APPROVE_CLIENT_JOBS = 'true';
    const r = await handlers.clientSaveJobs(ctx, req('client1', { role: 'customer' }, { jobs: [draft('Closing date job')], publish: true }));
    const id = r.saved[0].id;
    // What platformHousekeeping does once expiresAt has passed.
    await db.doc(`jobs/${id}`).update({ status: 'closed', closedReason: 'expired', expiresAt: '2026-01-01T00:00:00.000Z' });
    await assert.rejects(handlers.clientJobAction(ctx, req('client1', { role: 'customer' }, { id, action: 'reopen' })), code(/failed-precondition/, /closing date/));
    await assert.rejects(handlers.staffModerateJob(ctx, req('founder1', founder(), { id, action: 'approve' })), code(/failed-precondition/, /closing date/));
    assert.equal((await db.doc(`jobs/${id}`).get()).data().status, 'closed');

    // After the date moves into the future the reopen works and the stale reason is gone.
    await db.doc(`jobs/${id}`).update({ expiresAt: '2099-01-01T00:00:00.000Z' });
    assert.equal((await handlers.clientJobAction(ctx, req('client1', { role: 'customer' }, { id, action: 'reopen' }))).status, 'open');
    const job = (await db.doc(`jobs/${id}`).get()).data();
    assert.equal(job.closedReason, null);
    assert.ok(core.isListable(job));
  });
});

describe('moderation → apply → hire', () => {
  test('full happy path with notifications', async () => {
    const posted = await handlers.clientSaveJobs(ctx, req('client1', { role: 'customer' }, { jobs: [draft('Cat6 drops at clinic')], publish: true }));
    const jobId = posted.saved[0].id;

    await assert.rejects(handlers.staffModerateJob(ctx, req('client1', { role: 'customer' }, { id: jobId, action: 'approve' })), code(/permission-denied/));
    await assert.rejects(handlers.staffModerateJob(ctx, req('forged', founder(), { id: jobId, action: 'approve' })), code(/permission-denied/), 'claims without staff record');
    const mod = await handlers.staffModerateJob(ctx, req('founder1', founder(), { id: jobId, action: 'approve' }));
    assert.equal(mod.status, 'open');
    const clientNotes = await db.collection('users/client1/notifications').get();
    assert.equal(clientNotes.size, 1);
    assert.equal((await db.collection('audit_log').get()).size, 1);

    await assert.rejects(handlers.applyToJob(ctx, req('client2', { role: 'customer' }, { jobId })), code(/permission-denied/));
    await db.doc('users/tech1').update({ city: '  Lynchburg ', state: 'VA', certifications: ['CompTIA A+', 'CompTIA A+', ' BICSI Installer 1 ', 42, 'x'.repeat(200)] });
    const { applicationId } = await handlers.applyToJob(ctx, req('tech1', { role: 'field_tech' }, { jobId, note: 'Certified, local', rate: 45 }));
    await assert.rejects(handlers.applyToJob(ctx, req('tech1', { role: 'field_tech' }, { jobId })), code(/already-exists/));
    assert.equal((await db.doc(`jobs/${jobId}`).get()).data().applicantCount, 1);
    const submitted = (await db.doc(`applications/${applicationId}`).get()).data();
    assert.equal(submitted.techCity, 'Lynchburg');
    assert.equal(submitted.techState, 'VA');
    assert.deepEqual(submitted.techCertifications, ['CompTIA A+', 'BICSI Installer 1', 'x'.repeat(80)]);
    assert.deepEqual(submitted.techSkills, ['cabling']);
    assert.equal(submitted.techName, 'Tia Tech');

    await assert.rejects(handlers.updateApplication(ctx, req('tech1', { role: 'field_tech' }, { applicationId, status: 'hired' })), code(/failed-precondition/));
    await handlers.updateApplication(ctx, req('client1', { role: 'customer' }, { applicationId, status: 'shortlisted' }));
    await handlers.updateApplication(ctx, req('client1', { role: 'customer' }, { applicationId, status: 'hired' }));
    const app = (await db.doc(`applications/${applicationId}`).get()).data();
    assert.equal(app.status, 'hired');
    assert.equal(app.history.length, 3);
    assert.equal((await db.collection('users/tech1/notifications').get()).size, 2);
  });

  test('external jobs must be applied for on the source platform', async () => {
    const job = core.createJob({ title: 'Field tech — Roanoke', externalUrl: 'https://boards.greenhouse.io/acme/jobs/1', sourceId: 'ats-greenhouse' }, core.getSource('ats-greenhouse'));
    await db.doc(`jobs/${job.id}`).set(job);
    await assert.rejects(handlers.applyToJob(ctx, req('tech1', { role: 'field_tech' }, { jobId: job.id })), code(/failed-precondition/));
  });

  test('staff can publish Leta jobs directly', async () => {
    const { id } = await handlers.staffPublishJob(ctx, req('founder1', founder(), { job: { title: 'Leta dispatch: printer fleet tune-up', description: 'Lynchburg, VA — 10 printers', payText: '$60/hr' } }));
    const job = (await db.doc(`jobs/${id}`).get()).data();
    assert.equal(job.status, 'open');
    assert.equal(job.sourceId, 'leta');
    assert.equal(job.applyMode, 'leta');
  });
});

describe('staff accounts', () => {
  test('invite, title limits, separation from customer accounts, last-founder guard', async () => {
    const invited = await handlers.staffInvite(ctx, req('founder1', founder(), { email: 'ops@leta.repair', name: 'Olu Ops', title: 'ops_manager' }));
    assert.equal(invited.created, true);
    const user = await admin.auth().getUser(invited.uid);
    assert.equal(user.customClaims.role, 'staff');
    assert.equal(user.customClaims.staffTitle, 'ops_manager');
    assert.ok(user.customClaims.perms.includes('jobs.moderate'));
    assert.equal((await db.doc(`staff/${invited.uid}`).get()).data().active, true);

    const opsToken = { role: 'staff', staffTitle: 'ops_manager', perms: core.permsForTitle('ops_manager') };
    await assert.rejects(handlers.staffInvite(ctx, req(invited.uid, opsToken, { email: 'x@leta.repair', name: 'X', title: 'dispatcher' })), code(/permission-denied/));

    const customer = await admin.auth().createUser({ email: 'buyer@example.com' });
    await db.doc(`users/${customer.uid}`).set({ role: 'customer' });
    await assert.rejects(handlers.staffInvite(ctx, req('founder1', founder(), { email: 'buyer@example.com', name: 'B', title: 'finance' })), code(/failed-precondition/));

    await admin.auth().createUser({ uid: 'founder1', email: 'founder@leta.repair' });
    await assert.rejects(handlers.staffUpdate(ctx, req('founder1', founder(), { uid: 'founder1', active: false })), code(/failed-precondition/), 'no self-lockout');
    await db.doc('staff/founder2').set({ uid: 'founder2', title: 'founder', active: true });
    await admin.auth().createUser({ uid: 'founder2', email: 'f2@leta.repair' });
    await db.doc('staff/founder1').update({ active: true });
    // founder1 deactivating founder2 is fine while founder1 remains.
    const res = await handlers.staffUpdate(ctx, req('founder1', founder(), { uid: 'founder2', active: false }));
    assert.equal(res.active, false);
    assert.equal((await admin.auth().getUser('founder2')).customClaims.role, 'staff_inactive');
    // A second active founder may demote founder1; the demoted account can then no longer manage staff.
    await db.doc('staff/founder3').set({ uid: 'founder3', title: 'founder', active: true });
    await admin.auth().createUser({ uid: 'founder3', email: 'f3@leta.repair' });
    await handlers.staffUpdate(ctx, req('founder3', founder(), { uid: 'founder1', title: 'ops_manager' }));
    assert.equal((await admin.auth().getUser('founder1')).customClaims.staffTitle, 'ops_manager');
    await assert.rejects(handlers.staffUpdate(ctx, req('founder1', opsToken, { uid: 'founder3', active: false })), code(/permission-denied/));
    // Last-founder guard (defence in depth): with founder3 the only active founder, even a forged
    // founder token for an active staff record can't demote them.
    await db.doc('staff/rogue').set({ uid: 'rogue', title: 'ops_manager', active: true });
    await assert.rejects(handlers.staffUpdate(ctx, req('rogue', founder(), { uid: 'founder3', active: false })), code(/failed-precondition/));
  });

  test('inviting an address someone pre-registered wipes their credentials before granting staff claims', async () => {
    // Open email/password signup doesn't prove ownership of ops2@leta.repair.
    const squatter = await admin.auth().createUser({ email: 'ops2@leta.repair', password: 'attacker-pass', emailVerified: true });
    await admin.auth().updateUser(squatter.uid, { providerToLink: { providerId: 'google.com', uid: 'google-squatter', email: 'ops2@leta.repair' } });
    const session = await signIn('ops2@leta.repair', 'attacker-pass');
    assert.ok(session, 'precondition: the squatter can sign in');
    const before = await admin.auth().getUser(squatter.uid);
    assert.ok(before.providerData.some((p) => p.providerId === 'google.com'), 'precondition: google linked');
    await new Promise((resolve) => setTimeout(resolve, 1100)); // revocation has 1-second resolution

    const invited = await handlers.staffInvite(ctx, req('founder1', founder(), { email: 'ops2@leta.repair', name: 'Olu Ops', title: 'ops_manager' }));
    assert.deepEqual(invited, { uid: squatter.uid, created: false });
    const user = await admin.auth().getUser(squatter.uid);
    assert.equal(user.customClaims.staffTitle, 'ops_manager');
    assert.equal(user.emailVerified, false);
    assert.equal(user.displayName, 'Olu Ops');
    assert.deepEqual(user.providerData.map((p) => p.providerId), ['password']);
    await assert.rejects(admin.auth().verifyIdToken(session.idToken, true), code(/id-token-revoked/), 'existing sessions revoked');
    assert.equal(await signIn('ops2@leta.repair', 'attacker-pass'), null, 'the old password no longer works');
    assert.equal((await db.doc(`staff/${squatter.uid}`).get()).data().title, 'ops_manager');
  });

  test("existing staff can't be re-invited — not even yourself — so staffUpdate's guards can't be bypassed", async () => {
    await admin.auth().createUser({ uid: 'founder1', email: 'founder@leta.repair', password: 'founder-pass' });
    await admin.auth().setCustomUserClaims('founder1', founder());
    // The sole founder re-inviting their own email with a lower title would leave Leta without a founder.
    await assert.rejects(handlers.staffInvite(ctx, req('founder1', founder(), { email: 'founder@leta.repair', name: 'Me', title: 'finance' })), code(/already-exists/));
    assert.equal((await admin.auth().getUser('founder1')).customClaims.staffTitle, 'founder');
    assert.equal((await db.doc('staff/founder1').get()).data().title, 'founder');
    assert.ok(await signIn('founder@leta.repair', 'founder-pass'), 'credentials untouched');

    // A deactivated staffer isn't silently reactivated (that is staffUpdate's job).
    await admin.auth().createUser({ uid: 'disp1', email: 'd1@leta.repair' });
    await admin.auth().setCustomUserClaims('disp1', { role: 'staff_inactive' });
    await db.doc('staff/disp1').set({ uid: 'disp1', title: 'dispatcher', active: false });
    await assert.rejects(handlers.staffInvite(ctx, req('founder1', founder(), { email: 'd1@leta.repair', name: 'D', title: 'dispatcher' })), code(/already-exists/));
    assert.equal((await db.doc('staff/disp1').get()).data().active, false);
    assert.equal((await admin.auth().getUser('disp1')).customClaims.role, 'staff_inactive');
  });
});

describe('billing & claims', () => {
  test('subscription webhook grants Pro, is idempotent', async () => {
    stripeSub('sub_1');
    const event = { id: 'evt_1', type: 'checkout.session.completed', data: { object: { mode: 'subscription', subscription: 'sub_1', metadata: { uid: 'tech1', planId: 'tech_pro_monthly' } } } };
    assert.equal(await handlers.handleStripeEvent(ctx, event), 'subscription');
    assert.equal(await handlers.handleStripeEvent(ctx, event), 'duplicate');
    const ent = (await db.doc('entitlements/tech1').get()).data();
    assert.equal(ent.plan, 'pro');
    assert.ok(core.hasFeature(ent, 'tracker.unlimited'));
    const cancelledNow = stripeSub('sub_1', { status: 'canceled' });
    await handlers.handleStripeEvent(ctx, subEvent('evt_2', 'customer.subscription.deleted', cancelledNow));
    assert.equal((await db.doc('entitlements/tech1').get()).data().plan, 'free');
  });

  test('late or retried subscription events apply the current Stripe state, not their stale snapshot', async () => {
    const active = stripeSub('sub_1');
    await handlers.handleStripeEvent(ctx, subEvent('evt_a', 'customer.subscription.updated', active));
    // The renewal's past_due event is redelivered after the card retry succeeded.
    await handlers.handleStripeEvent(ctx, subEvent('evt_late', 'customer.subscription.updated', { ...active, status: 'past_due' }));
    let ent = (await db.doc('entitlements/tech1').get()).data();
    assert.equal(ent.status, 'active');
    assert.ok(core.activePlans(ent).includes('pro'));
    // A late 'created' (incomplete) snapshot can't downgrade a paying user either.
    await handlers.handleStripeEvent(ctx, subEvent('evt_created', 'customer.subscription.created', { ...active, status: 'incomplete' }));
    assert.equal((await db.doc('entitlements/tech1').get()).data().status, 'active');
    // Cancelled, then an older 'active' update arrives: it must not restore Pro.
    stripeSub('sub_1', { status: 'canceled' });
    await handlers.handleStripeEvent(ctx, subEvent('evt_old_active', 'customer.subscription.updated', active));
    ent = (await db.doc('entitlements/tech1').get()).data();
    assert.equal(ent.plan, 'free');
    assert.equal(ent.subscriptions.sub_1.status, 'canceled');
  });

  test('entitlements follow the price after a Billing Portal plan switch, never checkout metadata', async () => {
    // Checked out Business ($79), then switched to Tech Pro ($12) in the portal: metadata still says Business.
    const switched = stripeSub('sub_b', { price: PRICES.STRIPE_PRICE_TECH_PRO_MONTHLY, metadata: { uid: 'client1', planId: 'client_business_monthly' } });
    assert.equal(await handlers.handleStripeEvent(ctx, subEvent('evt_b1', 'customer.subscription.updated', switched)), 'subscription');
    let ent = (await db.doc('entitlements/client1').get()).data();
    assert.equal(ent.plan, 'pro');
    assert.equal(ent.subscriptions.sub_b.planId, 'tech_pro_monthly');
    assert.equal(core.limitFor(ent, 'clientActiveJobs'), 1);
    // Upgrades are honoured too.
    const upgraded = stripeSub('sub_b', { price: PRICES.STRIPE_PRICE_CLIENT_BUSINESS_MONTHLY, metadata: { uid: 'client1', planId: 'tech_pro_monthly' } });
    await handlers.handleStripeEvent(ctx, subEvent('evt_b2', 'customer.subscription.updated', upgraded));
    assert.equal((await db.doc('entitlements/client1').get()).data().plan, 'business');
    // A price Leta doesn't map stops granting anything — no fallback to metadata.planId.
    const unknown = stripeSub('sub_b', { price: 'price_unknown', metadata: { uid: 'client1', planId: 'client_business_monthly' } });
    assert.equal(await handlers.handleStripeEvent(ctx, subEvent('evt_b3', 'customer.subscription.updated', unknown)), 'subscription');
    ent = (await db.doc('entitlements/client1').get()).data();
    assert.equal(ent.plan, 'free');
    assert.equal(ent.subscriptions.sub_b, undefined);
    // Unknown price for a subscription Leta never recorded: ignored.
    const stranger = stripeSub('sub_x', { price: 'price_unknown', metadata: { uid: 'client2', planId: 'client_business_monthly' } });
    assert.equal(await handlers.handleStripeEvent(ctx, subEvent('evt_x', 'customer.subscription.created', stranger)), 'ignored');
    assert.equal((await db.doc('entitlements/client2').get()).exists, false);
  });

  const boostEvent = (id, jobId, { sessionId = `cs_${id}`, uid = 'client1' } = {}) => ({ id, type: 'checkout.session.completed', data: { object: { id: sessionId, mode: 'payment', payment_status: 'paid', metadata: { uid, planId: 'client_boost', jobId } } } });

  test('boost on a live job features it from payment; redelivery is a no-op', async () => {
    process.env.AUTO_APPROVE_CLIENT_JOBS = 'true';
    const posted = await handlers.clientSaveJobs(ctx, req('client1', { role: 'customer' }, { jobs: [draft('Boost me please')], publish: true }));
    const jobId = posted.saved[0].id;
    assert.equal(posted.saved[0].status, 'open');
    const paidAt = Date.now();
    assert.equal(await handlers.handleStripeEvent(ctx, boostEvent('evt_3', jobId, { sessionId: 'cs_1' })), 'purchase');
    const job = (await db.doc(`jobs/${jobId}`).get()).data();
    assert.equal(job.featured, true);
    assert.ok(Math.abs(new Date(job.featuredUntil) - (paidAt + 14 * DAY)) < 60e3);
    assert.equal(job.boostPendingDays, undefined);
    // Same checkout session under a new event id (marker write failed): recorded once.
    await handlers.handleStripeEvent(ctx, boostEvent('evt_3b', jobId, { sessionId: 'cs_1' }));
    const ent = (await db.doc('entitlements/client1').get()).data();
    assert.equal(ent.addOns.length, 1);
    assert.equal(ent.addOns[0].until, job.featuredUntil);
  });

  test('boost bought while the job is in review starts when staff approve it', async () => {
    const posted = await handlers.clientSaveJobs(ctx, req('client1', { role: 'customer' }, { jobs: [draft('Boost me after review')], publish: true }));
    const jobId = posted.saved[0].id;
    assert.equal(posted.saved[0].status, 'pending_review');
    assert.equal(await handlers.handleStripeEvent(ctx, boostEvent('evt_4', jobId)), 'purchase');
    let job = (await db.doc(`jobs/${jobId}`).get()).data();
    assert.equal(job.featured, false, 'not featured while nobody can see it');
    assert.equal(job.boostPendingDays, 14);
    let addOn = (await db.doc('entitlements/client1').get()).data().addOns[0];
    assert.equal(addOn.pending, true);
    assert.equal(addOn.until, null);

    // An edit while in review keeps the parked days.
    await handlers.clientSaveJobs(ctx, req('client1', { role: 'customer' }, { jobs: [{ ...draft('Boost me after review — edited'), id: jobId }], publish: true }));
    assert.equal((await db.doc(`jobs/${jobId}`).get()).data().boostPendingDays, 14);

    const approvedAt = Date.now();
    const mod = await handlers.staffModerateJob(ctx, req('founder1', founder(), { id: jobId, action: 'approve' }));
    assert.equal(mod.featured, true);
    job = (await db.doc(`jobs/${jobId}`).get()).data();
    assert.equal(job.status, 'open');
    assert.equal(job.featured, true);
    assert.equal(job.boostPendingDays, null);
    assert.ok(new Date(job.featuredUntil).getTime() >= approvedAt + 14 * DAY - 1000, 'the full 14 days count from approval');
    addOn = (await db.doc('entitlements/client1').get()).data().addOns[0];
    assert.equal(addOn.until, job.featuredUntil);
    assert.equal('pending' in addOn, false);
  });

  test('a parked boost survives rejection/closing and starts on publish, reopen or auto-approve', async () => {
    const posted = await handlers.clientSaveJobs(ctx, req('client1', { role: 'customer' }, { jobs: [draft('Rejected then fixed')], publish: true }));
    const jobId = posted.saved[0].id;
    await handlers.handleStripeEvent(ctx, boostEvent('evt_5', jobId));
    await handlers.staffModerateJob(ctx, req('founder1', founder(), { id: jobId, action: 'reject', reason: 'Add a pay rate' }));
    assert.equal((await db.doc(`jobs/${jobId}`).get()).data().boostPendingDays, 14);

    // Saved back to a draft: the paid days stay, and the draft can't be deleted with them.
    await handlers.clientSaveJobs(ctx, req('client1', { role: 'customer' }, { jobs: [{ ...draft('Rejected then fixed'), id: jobId }] }));
    await assert.rejects(handlers.clientJobAction(ctx, req('client1', { role: 'customer' }, { id: jobId, action: 'delete' })), code(/failed-precondition/, /boost/));

    // Auto-approve: publishing makes it open, and the boost starts right then.
    process.env.AUTO_APPROVE_CLIENT_JOBS = 'true';
    assert.equal((await handlers.clientJobAction(ctx, req('client1', { role: 'customer' }, { id: jobId, action: 'publish' }))).status, 'open');
    let job = (await db.doc(`jobs/${jobId}`).get()).data();
    assert.equal(job.featured, true);
    assert.equal(job.boostPendingDays, null);
    assert.equal((await db.doc('entitlements/client1').get()).data().addOns[0].until, job.featuredUntil);

    // Boost bought for a closed job: parked until the client reopens it.
    const other = await handlers.clientSaveJobs(ctx, req('client2', { role: 'customer' }, { jobs: [draft('Closed then reopened')], publish: true }));
    const otherId = other.saved[0].id;
    await handlers.clientJobAction(ctx, req('client2', { role: 'customer' }, { id: otherId, action: 'close' }));
    await handlers.handleStripeEvent(ctx, boostEvent('evt_6', otherId, { uid: 'client2' }));
    assert.equal((await db.doc(`jobs/${otherId}`).get()).data().featured, false);
    assert.equal((await handlers.clientJobAction(ctx, req('client2', { role: 'customer' }, { id: otherId, action: 'reopen' }))).status, 'open');
    job = (await db.doc(`jobs/${otherId}`).get()).data();
    assert.equal(job.featured, true);
    assert.equal(job.boostPendingDays, null);

    // Auto-approve through clientSaveJobs (re-save of a job in review) starts it as well.
    delete process.env.AUTO_APPROVE_CLIENT_JOBS;
    await db.doc('entitlements/client1').update({ plan: 'business', status: 'active', currentPeriodEnd: '2099-01-01T00:00:00Z' }); // a second active slot
    const third = await handlers.clientSaveJobs(ctx, req('client1', { role: 'customer' }, { jobs: [draft('Saved into review')], publish: true }));
    assert.equal(third.saved[0].status, 'pending_review');
    const thirdId = third.saved[0].id;
    await handlers.handleStripeEvent(ctx, boostEvent('evt_7', thirdId));
    process.env.AUTO_APPROVE_CLIENT_JOBS = 'true';
    const resaved = await handlers.clientSaveJobs(ctx, req('client1', { role: 'customer' }, { jobs: [{ ...draft('Saved into review'), id: thirdId }], publish: true }));
    assert.equal(resaved.saved[0].status, 'open');
    job = (await db.doc(`jobs/${thirdId}`).get()).data();
    assert.equal(job.featured, true);
    assert.equal(job.boostPendingDays, null);
    const stamped = (await db.doc('entitlements/client1').get()).data().addOns.find((a) => a.jobId === thirdId);
    assert.equal(stamped.until, job.featuredUntil);
  });

  const jobDoc = async (id) => (await db.doc(`jobs/${id}`).get()).data();
  const boostAddOns = async (uid = 'client1') => (await db.doc(`entitlements/${uid}`).get()).data().addOns.filter((a) => a.plan === 'boost');
  const near = (actual, expected, tolerance, label) => assert.ok(Math.abs(actual - expected) <= tolerance, `${label}: expected ≈${expected}, got ${actual}`);

  test('a live boost pauses while the job is back in review, rejected or a draft, and resumes in full', async () => {
    const posted = await handlers.clientSaveJobs(ctx, req('client1', { role: 'customer' }, { jobs: [draft('Live boosted job')], publish: true }));
    const jobId = posted.saved[0].id;
    await handlers.staffModerateJob(ctx, req('founder1', founder(), { id: jobId, action: 'approve' }));
    await handlers.handleStripeEvent(ctx, boostEvent('evt_live', jobId));
    assert.equal((await jobDoc(jobId)).featured, true);
    // Four of the 14 paid days have run.
    const tenDaysLeft = new Date(Date.now() + 10 * DAY).toISOString();
    await db.doc(`jobs/${jobId}`).update({ featuredUntil: tenDaysLeft });
    await db.doc('entitlements/client1').update({ addOns: (await boostAddOns()).map((a) => ({ ...a, until: tenDaysLeft })) });

    // The client edits the live job (the portal offers Edit on open jobs): it goes back into review,
    // where techs can't see it, so the clock stops with 10 days left.
    const edited = await handlers.clientSaveJobs(ctx, req('client1', { role: 'customer' }, { jobs: [{ ...draft('Live boosted job — new pay'), id: jobId }], publish: true }));
    assert.equal(edited.saved[0].status, 'pending_review');
    let job = await jobDoc(jobId);
    assert.equal(job.featured, false);
    assert.equal(job.featuredUntil, null);
    near(job.boostPendingDays, 10, 0.01, 'parked days');
    assert.equal(core.isListable(job), false);
    let [addOn] = await boostAddOns();
    assert.deepEqual([addOn.until, addOn.pending], [null, true]);

    // Approval restarts all 10 days.
    const approvedAt = Date.now();
    assert.equal((await handlers.staffModerateJob(ctx, req('founder1', founder(), { id: jobId, action: 'approve' }))).featured, true);
    job = await jobDoc(jobId);
    assert.equal(job.boostPendingDays, null);
    near(Date.parse(job.featuredUntil), approvedAt + 10 * DAY, 60e3, 'featuredUntil after approval');
    [addOn] = await boostAddOns();
    assert.equal(addOn.until, job.featuredUntil);
    assert.equal('pending' in addOn, false);

    // Staff take the live job down: paused again, and the days survive a save back to a draft.
    assert.equal((await handlers.staffModerateJob(ctx, req('founder1', founder(), { id: jobId, action: 'reject', reason: 'Fix the address' }))).featured, false);
    near((await jobDoc(jobId)).boostPendingDays, 10, 0.01, 'parked on reject');
    assert.equal((await boostAddOns())[0].pending, true);
    await handlers.clientSaveJobs(ctx, req('client1', { role: 'customer' }, { jobs: [{ ...draft('Live boosted job — fixed address'), id: jobId }] }));
    near((await jobDoc(jobId)).boostPendingDays, 10, 0.01, 'kept as a draft');
    await assert.rejects(handlers.clientJobAction(ctx, req('client1', { role: 'customer' }, { id: jobId, action: 'delete' })), code(/failed-precondition/, /boost/));

    process.env.AUTO_APPROVE_CLIENT_JOBS = 'true';
    const publishedAt = Date.now();
    assert.equal((await handlers.clientJobAction(ctx, req('client1', { role: 'customer' }, { id: jobId, action: 'publish' }))).status, 'open');
    job = await jobDoc(jobId);
    assert.equal(job.featured, true);
    near(Date.parse(job.featuredUntil), publishedAt + 10 * DAY, 60e3, 'featuredUntil after publish');
    assert.equal((await boostAddOns())[0].until, job.featuredUntil);

    // Saved to a draft straight from 'open' pauses it too.
    await handlers.clientSaveJobs(ctx, req('client1', { role: 'customer' }, { jobs: [{ ...draft('Live boosted job — on hold'), id: jobId }] }));
    job = await jobDoc(jobId);
    assert.deepEqual([job.status, job.featured], ['draft', false]);
    near(job.boostPendingDays, 10, 0.01, 'parked as a draft');
  });

  test('a second boost extends the running one; closing or expiry pauses it, reopening resumes it', async () => {
    process.env.AUTO_APPROVE_CLIENT_JOBS = 'true';
    const posted = await handlers.clientSaveJobs(ctx, req('client1', { role: 'customer' }, { jobs: [draft('Twice boosted job')], publish: true }));
    const jobId = posted.saved[0].id;
    await handlers.handleStripeEvent(ctx, boostEvent('evt_b1', jobId));
    const firstUntil = Date.parse((await jobDoc(jobId)).featuredUntil);
    await handlers.handleStripeEvent(ctx, boostEvent('evt_b2', jobId));
    let job = await jobDoc(jobId);
    assert.equal(Date.parse(job.featuredUntil), firstUntil + 14 * DAY, 'added on, not restarted');
    assert.equal((await boostAddOns()).at(-1).until, job.featuredUntil);

    // The client closes it: the 28 days left are parked; a reopen gives them all back.
    await handlers.clientJobAction(ctx, req('client1', { role: 'customer' }, { id: jobId, action: 'close' }));
    job = await jobDoc(jobId);
    assert.deepEqual([job.status, job.featured, job.featuredUntil], ['closed', false, null]);
    near(job.boostPendingDays, 28, 0.01, 'parked on close');
    assert.ok((await boostAddOns()).every((a) => a.pending === true && a.until === null));
    const reopenedAt = Date.now();
    assert.equal((await handlers.clientJobAction(ctx, req('client1', { role: 'customer' }, { id: jobId, action: 'reopen' }))).status, 'open');
    job = await jobDoc(jobId);
    near(Date.parse(job.featuredUntil), reopenedAt + 28 * DAY, 60e3, 'featuredUntil after reopen');
    assert.ok((await boostAddOns()).every((a) => a.until === job.featuredUntil && !('pending' in a)));

    // Housekeeping closing it on its closing date pauses the boost the same way.
    await db.doc(`jobs/${jobId}`).update({ expiresAt: new Date(Date.now() - DAY).toISOString() });
    assert.deepEqual(await handlers.housekeeping(ctx), { unfeatured: 0, expired: 1 });
    job = await jobDoc(jobId);
    assert.deepEqual([job.status, job.closedReason, job.featured], ['closed', 'expired', false]);
    near(job.boostPendingDays, 28, 0.01, 'parked on expiry');
    assert.ok((await boostAddOns()).every((a) => a.pending === true));
  });

  test('verified badge purchase requests vetting without writing staff-only notes', async () => {
    const event = { id: 'evt_v', type: 'checkout.session.completed', data: { object: { id: 'cs_v', mode: 'payment', payment_status: 'paid', metadata: { uid: 'tech1', planId: 'verified_badge' } } } };
    assert.equal(await handlers.handleStripeEvent(ctx, event), 'purchase');
    const vetting = (await db.doc('users/tech1').get()).data().vetting;
    assert.equal(vetting.status, 'requested');
    assert.equal('notes' in vetting, false);
  });

  test('checkout refuses when Stripe is not configured', async () => {
    await assert.rejects(handlers.createCheckoutSession({ ...ctx, stripe: null }, req('tech1', { role: 'field_tech' }, { planId: 'tech_pro_monthly' })), code(/failed-precondition/));
    await assert.rejects(handlers.createCheckoutSession(ctx, req('tech1', { role: 'field_tech' }, { planId: 'root' })), code(/invalid-argument/));
  });

  test('role claims sync from the user doc', async () => {
    await admin.auth().createUser({ uid: 'newtech' });
    const snap = (data) => ({ exists: true, data: () => data });
    const result = await handlers.syncUserRoleClaims({ admin }, { params: { userId: 'newtech' }, data: { before: { exists: false }, after: snap({ role: 'field_tech' }) } });
    assert.equal(result, 'field_tech');
    assert.equal((await admin.auth().getUser('newtech')).customClaims.role, 'field_tech');
    await admin.auth().createUser({ uid: 'sneaky' });
    await handlers.syncUserRoleClaims({ admin }, { params: { userId: 'sneaky' }, data: { before: { exists: false }, after: snap({ role: 'admin' }) } });
    assert.equal((await admin.auth().getUser('sneaky')).customClaims?.role, undefined);
  });
});

describe('housekeeping', () => {
  test('expires boosts and jobs past their date', async () => {
    await db.doc('jobs/a').set({ status: 'open', featured: true, featuredUntil: '2000-01-01T00:00:00.000Z' });
    await db.doc('jobs/b').set({ status: 'open', expiresAt: '2000-01-01T00:00:00.000Z' });
    await db.doc('jobs/c').set({ status: 'open', expiresAt: null });
    assert.deepEqual(await handlers.housekeeping(ctx), { unfeatured: 1, expired: 1 });
    assert.equal((await db.doc('jobs/b').get()).data().status, 'closed');
    assert.equal((await db.doc('jobs/c').get()).data().status, 'open');
  });
});
