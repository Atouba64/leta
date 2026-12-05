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
const code = (re) => (err) => { assert.match(String(err.code), re); return true; };

async function clearFirestore() {
  const res = await fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' });
  assert.ok(res.ok, 'clear firestore');
}
async function clearAuth() {
  const res = await fetch(`http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/emulator/v1/projects/${PROJECT}/accounts`, { method: 'DELETE' });
  assert.ok(res.ok, 'clear auth');
}

const fakeStripe = {
  subscriptions: { retrieve: async (id) => ({ id, status: 'active', current_period_end: 4102444800, customer: 'cus_1', metadata: { uid: 'tech1', planId: 'tech_pro_monthly' } }) },
};

before(async () => {
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST && process.env.FIREBASE_AUTH_EMULATOR_HOST, 'run via firebase emulators:exec');
  if (!admin.apps.length) admin.initializeApp({ projectId: PROJECT });
  db = admin.firestore();
  core = await loadCore();
  ctx = { db, admin, core, stripe: fakeStripe };
});

beforeEach(async () => {
  await clearFirestore();
  await clearAuth();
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
    const { applicationId } = await handlers.applyToJob(ctx, req('tech1', { role: 'field_tech' }, { jobId, note: 'Certified, local', rate: 45 }));
    await assert.rejects(handlers.applyToJob(ctx, req('tech1', { role: 'field_tech' }, { jobId })), code(/already-exists/));
    assert.equal((await db.doc(`jobs/${jobId}`).get()).data().applicantCount, 1);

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
});

describe('billing & claims', () => {
  test('subscription webhook grants Pro, is idempotent', async () => {
    const event = { id: 'evt_1', type: 'checkout.session.completed', data: { object: { mode: 'subscription', subscription: 'sub_1', metadata: { uid: 'tech1', planId: 'tech_pro_monthly' } } } };
    assert.equal(await handlers.handleStripeEvent(ctx, event), 'subscription');
    assert.equal(await handlers.handleStripeEvent(ctx, event), 'duplicate');
    const ent = (await db.doc('entitlements/tech1').get()).data();
    assert.equal(ent.plan, 'pro');
    assert.ok(core.hasFeature(ent, 'tracker.unlimited'));
    const cancelled = { id: 'evt_2', type: 'customer.subscription.deleted', data: { object: { id: 'sub_1', status: 'canceled', current_period_end: 4102444800, metadata: { uid: 'tech1', planId: 'tech_pro_monthly' } } } };
    await handlers.handleStripeEvent(ctx, cancelled);
    assert.equal((await db.doc('entitlements/tech1').get()).data().plan, 'free');
  });

  test('boost purchase features the job', async () => {
    const posted = await handlers.clientSaveJobs(ctx, req('client1', { role: 'customer' }, { jobs: [draft('Boost me please')], publish: true }));
    const jobId = posted.saved[0].id;
    const event = { id: 'evt_3', type: 'checkout.session.completed', data: { object: { id: 'cs_1', mode: 'payment', payment_status: 'paid', metadata: { uid: 'client1', planId: 'client_boost', jobId } } } };
    assert.equal(await handlers.handleStripeEvent(ctx, event), 'purchase');
    const job = (await db.doc(`jobs/${jobId}`).get()).data();
    assert.equal(job.featured, true);
    assert.ok(new Date(job.featuredUntil) > new Date());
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
