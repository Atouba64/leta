/**
 * Mobile-app backend against the Firestore + Auth + Storage emulators: deleteMyAccount (and its
 * housekeeping), registerDevice / unregisterDevice, the push fan-out (FCM mocked), notification fields,
 * contact details after a hire, structured error codes and support-reply notifications.
 * Handlers are called directly with a fake callable `request` (auth + data).
 */
const { describe, test, before, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const fnDir = path.join(__dirname, '..', '..', 'functions');
const admin = require(path.join(fnDir, 'node_modules', 'firebase-admin'));
const { Timestamp, FieldValue } = require(path.join(fnDir, 'node_modules', 'firebase-admin', 'lib', 'firestore'));
const handlers = require(path.join(fnDir, 'lib', 'platform', 'handlers'));
const accountDeletion = require(path.join(fnDir, 'lib', 'platform', 'accountDeletion'));
const devices = require(path.join(fnDir, 'lib', 'platform', 'devices'));
const push = require(path.join(fnDir, 'lib', 'platform', 'push'));
const logic = require(path.join(fnDir, 'lib', 'platform', 'logic'));
const { loadCore } = require(path.join(fnDir, 'lib', 'core'));

const PROJECT = 'demo-leta';
const BUCKET = 'demo-leta.appspot.com';
let ctx;
let db;
let core;

const req = (uid, token, data) => ({ auth: uid ? { uid, token: { uid, ...token } } : undefined, data });
const recent = (extra = {}) => ({ auth_time: Math.floor(Date.now() / 1000) - 10, ...extra });
const stale = (extra = {}) => ({ auth_time: Math.floor(Date.now() / 1000) - 3600, ...extra });
const founder = () => ({ role: 'staff', staffTitle: 'founder', perms: core.permsForTitle('founder') });
const code = (re, message) => (err) => {
  assert.match(String(err.code), re);
  if (message) assert.match(String(err.message), message);
  return true;
};
const DAY = 864e5;
const exists = async (p) => (await db.doc(p).get()).exists;
const data = async (p) => (await db.doc(p).get()).data();

async function clearFirestore() {
  const res = await fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' });
  assert.ok(res.ok, 'clear firestore');
}
async function clearAuth() {
  const res = await fetch(`http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/emulator/v1/projects/${PROJECT}/accounts`, { method: 'DELETE' });
  assert.ok(res.ok, 'clear auth');
}
async function clearStorage() {
  const [files] = await admin.storage().bucket(BUCKET).getFiles();
  await Promise.all(files.map((f) => f.delete({ ignoreNotFound: true })));
}
const upload = (name) => admin.storage().bucket(BUCKET).file(name).save('x', { resumable: false, contentType: 'application/octet-stream' });
const listFiles = async (prefix) => (await admin.storage().bucket(BUCKET).getFiles({ prefix }))[0].map((f) => f.name).sort();

/** Fake Stripe for deletions: records cancellations and customer updates. */
function makeStripe(subsByCustomer = {}, { failList = false } = {}) {
  const calls = { cancelled: [], customers: [] };
  return {
    calls,
    subscriptions: {
      list: async ({ customer }) => {
        if (failList) throw new Error('Stripe is down');
        return { data: subsByCustomer[customer] || [] };
      },
      cancel: async (id, opts) => {
        calls.cancelled.push({ id, opts });
        return { id, status: 'canceled' };
      },
      retrieve: async (id) => {
        throw Object.assign(new Error(`No such subscription: '${id}'`), { code: 'resource_missing' });
      },
    },
    customers: {
      update: async (id, body) => {
        calls.customers.push({ id, body });
        return { id };
      },
    },
  };
}

before(async () => {
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST && process.env.FIREBASE_AUTH_EMULATOR_HOST && process.env.FIREBASE_STORAGE_EMULATOR_HOST, 'run via firebase emulators:exec (firestore, auth, storage)');
  if (!admin.apps.length) admin.initializeApp({ projectId: PROJECT, storageBucket: BUCKET });
  db = admin.firestore();
  core = await loadCore();
  ctx = { db, admin, core, stripe: makeStripe(), bucket: () => admin.storage().bucket(BUCKET) };
});

beforeEach(async () => {
  await clearFirestore();
  await clearAuth();
  await clearStorage();
  delete process.env.AUTO_APPROVE_CLIENT_JOBS;
  await db.doc('users/client1').set({ role: 'customer', displayName: 'Pat Client', companyName: 'Hill City Retail', phone: '434-555-0101', email: 'spoofed@evil.test' });
  await db.doc('users/tech1').set({ role: 'field_tech', displayName: 'Tia Tech', skills: ['cabling'], phone: '434-555-0199', city: 'Lynchburg', email: 'spoofed@evil.test' });
  await db.doc('staff/founder1').set({ uid: 'founder1', title: 'founder', active: true });
  await admin.auth().createUser({ uid: 'tech1', email: 'tech1@example.com', password: 'secret-pass-1' });
  await admin.auth().createUser({ uid: 'client1', email: 'Client1@Example.com', password: 'secret-pass-2' });
});

const draft = (title, extra = {}) => ({ title, description: 'Pull and terminate 12 Cat6 drops.', locationText: 'Lynchburg, VA', payText: '$45/hr', ...extra });
const del = (uid, token = {}, input = { confirm: 'DELETE', source: 'android' }) => accountDeletion.deleteMyAccount(ctx, req(uid, recent(token), input));

/* ------------------------------------------------------------------ */
/* deleteMyAccount                                                     */
/* ------------------------------------------------------------------ */

describe('deleteMyAccount', () => {
  test('technician: data deleted, hired applications anonymised, billing/compliance kept, Auth + Storage gone', async () => {
    const future = new Date(Date.now() + 10 * DAY).toISOString();
    // Profile and every subcollection.
    for (const [sub, id] of [['savedJobs', 'j1'], ['tracker', 't1'], ['launchpad', 's1'], ['alerts', 'a1'], ['notifications', 'n1'], ['devices', 'dev_0123456789abcdef']]) {
      await db.doc(`users/tech1/${sub}/${id}`).set({ x: 1 });
    }
    await db.doc('entitlements/tech1').set({ plan: 'pro', status: 'active', stripeCustomerId: 'cus_t1', subscriptionId: 'sub_t1', subscriptions: { sub_t1: { plan: 'pro' } } });
    ctx.stripe = makeStripe({ cus_t1: [{ id: 'sub_t1', status: 'active' }, { id: 'sub_old', status: 'canceled' }] });
    // Jobs + applications.
    await db.doc('jobs/jobA').set({ status: 'open', title: 'A', clientId: 'client1', applicantCount: 2 });
    await db.doc('jobs/jobB').set({ status: 'filled', title: 'B', clientId: 'client1', applicantCount: 1 });
    await db.doc('applications/jobA__tech1').set({ jobId: 'jobA', techId: 'tech1', clientId: 'client1', status: 'submitted', techName: 'Tia Tech' });
    await db.doc('applications/jobB__tech1').set({
      jobId: 'jobB', techId: 'tech1', clientId: 'client1', status: 'hired', techName: 'Tia Tech', techSkills: ['cabling'], techCity: 'Lynchburg',
      techCertifications: ['CompTIA A+'], note: 'Call me', rate: 45, availability: 'Weekdays',
      contact: { tech: { name: 'Tia Tech', email: 'tech1@example.com', phone: '1' }, client: { name: 'Hill City Retail', email: 'client1@example.com', phone: '2' } },
    });
    // Support, staff notes, onboarding form, mailing list.
    await db.doc('support_tickets/s1').set({ requesterId: 'tech1', category: 'job', subject: 'Help', requesterEmail: 'tech1@example.com' });
    await db.doc('support_tickets/s1/messages/m1').set({ senderId: 'tech1', senderRole: 'requester', body: 'hi' });
    await db.doc('support_tickets/s2').set({ requesterId: 'tech1', category: 'billing', subject: 'Refund', requesterEmail: 'tech1@example.com' });
    await db.doc('support_tickets/other').set({ requesterId: 'client1', category: 'job', subject: 'Other' });
    await db.doc('staff_notes/tech1').set({ accountNotes: 'chatty', vettingNotes: 'ok', flags: ['chargeback'] });
    await db.doc('technician_applications/ta1').set({ email: 'tech1@example.com' });
    await db.doc('technician_applications/ta2').set({ email: 'someone@example.com' });
    await db.doc('mailing_list/tech1@example.com').set({ email: 'tech1@example.com' });
    // Legacy on-demand app.
    await db.doc('tickets/tk1').set({ assignedTechId: 'tech1', customerId: 'cust9', status: 'assigned', payout: 50 });
    await db.doc('tickets/tk2').set({ assignedTechId: 'tech1', customerId: 'cust9', status: 'completed' });
    await db.doc('offers/o1').set({ techId: 'tech1', ticketId: 'tk3', status: 'pending' });
    await db.doc('offers/o2').set({ techId: 'tech1', ticketId: 'tk4', status: 'accepted' });
    await db.doc('live_sessions/ls1').set({ fieldTechId: 'tech1', status: 'ended', ticketId: 'tk2' });
    await db.doc('live_sessions/ls1/signals/x').set({ sdp: 'v=0 c=IN IP4 203.0.113.9' });
    await db.doc('escalations/e1').set({ fieldTechId: 'tech1', status: 'waiting' });
    // Storage.
    await upload('users/tech1/public/avatar.png');
    await upload('users/tech1/vetting/coi.pdf');
    await upload('users/tech10/public/avatar.png');
    void future;

    const res = await del('tech1', { role: 'field_tech' }, { confirm: 'DELETE', source: 'android', reason: 'Moving on' });
    assert.equal(res.status, 'deleted');
    assert.ok(!Number.isNaN(Date.parse(res.deletedAt)));
    const retained = res.retained.join('\n');
    assert.match(retained, /7 years/);
    assert.match(retained, /subscription was cancelled immediately, without a prorated refund/);
    assert.match(retained, /Former Leta technician/);
    assert.match(retained, /billing or compliance support ticket is kept for 2 years/);
    assert.match(retained, /Fraud-prevention flags/);

    // Profile, subcollections and entitlements.
    assert.equal(await exists('users/tech1'), false);
    assert.deepEqual((await db.doc('users/tech1').listCollections()).map((c) => c.id), []);
    assert.equal(await exists('entitlements/tech1'), false);
    // Stripe: live subscription cancelled without proration; customer kept and marked.
    assert.deepEqual(ctx.stripe.calls.cancelled, [{ id: 'sub_t1', opts: { prorate: false, invoice_now: false } }]);
    assert.equal(ctx.stripe.calls.customers[0].id, 'cus_t1');
    assert.equal(ctx.stripe.calls.customers[0].body.metadata.deleted, 'true');
    // Applications.
    assert.equal(await exists('applications/jobA__tech1'), false);
    assert.equal((await data('jobs/jobA')).applicantCount, 1);
    const hired = await data('applications/jobB__tech1');
    assert.equal(hired.techName, 'Former Leta technician');
    assert.deepEqual([hired.techSkills, hired.techCity, hired.techCertifications, hired.note, hired.rate, hired.availability], [[], null, [], '', null, '']);
    assert.equal(hired.contact.tech, undefined);
    assert.equal(hired.contact.client.email, 'client1@example.com');
    // Support.
    assert.equal(await exists('support_tickets/s1'), false);
    assert.equal(await exists('support_tickets/s1/messages/m1'), false);
    const billing = await data('support_tickets/s2');
    assert.equal(billing.requesterEmail, null);
    assert.equal(billing.requesterDeleted, true);
    assert.equal(await exists('support_tickets/other'), true);
    // Staff notes keep flags only; onboarding form + mailing list gone.
    const notes = await data('staff_notes/tech1');
    assert.deepEqual(notes.flags, ['chargeback']);
    assert.equal(notes.accountNotes, undefined);
    assert.equal(notes.vettingNotes, undefined);
    assert.equal(await exists('technician_applications/ta1'), false);
    assert.equal(await exists('technician_applications/ta2'), true);
    assert.equal(await exists('mailing_list/tech1@example.com'), false);
    // Legacy.
    const tk1 = await data('tickets/tk1');
    assert.deepEqual([tk1.status, tk1.assignedTechId, tk1.payout], ['pending', null, null]);
    const events = await db.collection('tickets/tk1/events').get();
    assert.equal(events.docs[0].data().type, 'tech_unassigned');
    assert.equal((await data('tickets/tk2')).assignedTechId, 'tech1', 'finished work keeps the uid for payout records');
    assert.equal((await data('offers/o1')).status, 'declined');
    assert.equal((await data('offers/o2')).status, 'accepted');
    assert.equal(await exists('live_sessions/ls1/signals/x'), false);
    assert.equal((await data('escalations/e1')).status, 'closed');
    // Storage + Auth.
    assert.deepEqual(await listFiles('users/'), ['users/tech10/public/avatar.png']);
    await assert.rejects(admin.auth().getUser('tech1'), (err) => err.code === 'auth/user-not-found');
    // Tombstone + audit.
    const t = await data('account_deletions/tech1');
    assert.equal(t.status, 'completed');
    assert.equal(t.source, 'android');
    assert.equal(t.role, 'field_tech');
    assert.equal(t.reason, 'Moving on');
    assert.equal(t.email, undefined, 'the email is dropped once the deletion completes');
    assert.deepEqual(t.billing.subscriptionIds, ['sub_t1']);
    assert.equal(t.billing.stripeCustomerId, 'cus_t1');
    assert.deepEqual(t.retained.supportTicketIds, ['s2']);
    assert.equal(t.counts.applicationsAnonymised, 1);
    assert.ok(t.sweepAfter.toMillis() > Date.now() + 3600e3);
    assert.ok(t.purgeAt.toMillis() > Date.now() + 365 * DAY);
    for (const step of ['authDisabled', 'stripe', 'data', 'profile', 'storage', 'authDeleted']) assert.equal(t.steps[step], 'done', step);
    const auditLog = (await db.collection('audit_log').where('action', '==', 'account.delete').get()).docs.map((d) => d.data());
    assert.equal(auditLog.length, 1);
    assert.equal(auditLog[0].target, 'tech1');

    // Idempotent: a retry with the still-valid token returns the same result and changes nothing.
    const again = await accountDeletion.deleteMyAccount(ctx, req('tech1', stale({ role: 'field_tech' }), { confirm: 'DELETE', source: 'android' }));
    assert.deepEqual(again, res);
    assert.equal(ctx.stripe.calls.cancelled.length, 1);
    assert.equal((await db.collection('audit_log').where('action', '==', 'account.delete').get()).size, 1);
  });

  test('client: draft/review/rejected jobs deleted, open jobs closed (boost parked), names and contact removed, tickets scrubbed', async () => {
    const featuredUntil = new Date(Date.now() + 4 * DAY).toISOString();
    await db.doc('jobs/d1').set({ status: 'draft', clientId: 'client1', poster: { name: 'Hill City Retail' } });
    await db.doc('jobs/p1').set({ status: 'pending_review', clientId: 'client1' });
    await db.doc('jobs/r1').set({ status: 'rejected', clientId: 'client1' });
    await db.doc('jobs/o1').set({ status: 'open', clientId: 'client1', featured: true, featuredUntil, poster: { name: 'Hill City Retail', logo: null } });
    await db.doc('jobs/c1').set({ status: 'closed', clientId: 'client1', poster: { name: 'Hill City Retail' } });
    await db.doc('jobs/other').set({ status: 'open', clientId: 'client2', poster: { name: 'Other Co' } });
    await db.doc('applications/c1__tech1').set({
      jobId: 'c1', techId: 'tech1', clientId: 'client1', status: 'hired', techName: 'Tia Tech',
      contact: { tech: { name: 'Tia Tech', email: 'tech1@example.com', phone: null }, client: { name: 'Hill City Retail', email: 'client1@example.com', phone: null } },
    });
    // Legacy customer tickets.
    await db.doc('tickets/tk5').set({ customerId: 'client1', status: 'pending', assignedTechId: null, title: 'POS down — 1 Main St, Lynchburg, VA 24501', issueType: 'POS down', description: 'Back door code 1234', address: { formatted: '1 Main St, Lynchburg, VA 24501', lat: 1, lng: 2 } });
    await db.doc('offers/o5').set({ ticketId: 'tk5', techId: 'tech9', status: 'pending' });
    await db.doc('tickets/tk6').set({ customerId: 'client1', status: 'completed', assignedTechId: 'tech1', description: 'Gate code', poc: 'Pat 434-555', notes: 'n', review: { stars: 5, text: 'great' }, address: { formatted: '9 Elm St, Macon, GA 31201' } });
    await db.doc('tickets/tk7').set({ customerId: 'client1', status: 'assigned', assignedTechId: 'tech1', description: 'x' });
    await db.doc('support_tickets/cmp').set({ requesterId: 'client1', category: 'compliance', requesterEmail: 'client1@example.com' });
    await db.doc('mailing_list/client1@example.com').set({ email: 'client1@example.com' });

    await del('client1', { role: 'customer' }, { confirm: 'DELETE', source: 'web' });

    for (const id of ['d1', 'p1', 'r1']) assert.equal(await exists(`jobs/${id}`), false, id);
    const o1 = await data('jobs/o1');
    assert.deepEqual([o1.status, o1.closedReason, o1.poster.name, o1.featured, o1.featuredUntil], ['closed', 'account_deleted', null, false, null]);
    assert.ok(o1.boostPendingDays > 3.9 && o1.boostPendingDays <= 4);
    assert.equal((await data('jobs/c1')).poster.name, null);
    assert.equal((await data('jobs/c1')).status, 'closed');
    assert.equal((await data('jobs/other')).poster.name, 'Other Co');
    const app = await data('applications/c1__tech1');
    assert.equal(app.contact.client, undefined);
    assert.equal(app.contact.tech.email, 'tech1@example.com');
    assert.equal(app.techName, 'Tia Tech');

    const tk5 = await data('tickets/tk5');
    assert.deepEqual([tk5.status, tk5.cancelReason, tk5.description, tk5.title], ['cancelled', 'account_deleted', null, 'POS down']);
    assert.deepEqual(tk5.address, { city: 'Lynchburg', state: 'VA', zip: '24501' });
    assert.equal((await data('offers/o5')).status, 'expired');
    const tk6 = await data('tickets/tk6');
    assert.deepEqual([tk6.status, tk6.description, tk6.poc, tk6.notes, tk6.review], ['completed', null, null, null, null]);
    assert.deepEqual(tk6.address, { city: 'Macon', state: 'GA', zip: '31201' });
    assert.equal((await data('tickets/tk7')).status, 'cancelled');
    const techNotes = (await db.collection('users/tech1/notifications').get()).docs.map((d) => d.data());
    assert.equal(techNotes.length, 1);
    assert.equal(techNotes[0].type, 'ticket.cancelled');
    assert.equal(techNotes[0].category, 'tickets');
    assert.equal((await data('support_tickets/cmp')).requesterEmail, null);
    assert.equal(await exists('mailing_list/client1@example.com'), false, 'matched case-insensitively on the Auth email');
    const t = await data('account_deletions/client1');
    assert.equal(t.source, 'web');
    assert.equal(t.counts.jobsDeleted, 3);
    assert.equal(t.counts.jobsClosed, 1);
    assert.equal(t.steps.stripe, undefined, 'no Stripe customer → no Stripe step');
  });

  test('guards: sign-in, DELETE confirmation, recent login, staff, active on-demand work', async () => {
    const input = { confirm: 'DELETE', source: 'ios' };
    await assert.rejects(accountDeletion.deleteMyAccount(ctx, req(null, {}, input)), code(/unauthenticated/));
    await assert.rejects(del('tech1', {}, { confirm: 'delete', source: 'ios' }), code(/invalid-argument/, /Type DELETE/));
    await assert.rejects(del('tech1', {}, { confirm: 'DELETE', source: 'desktop' }), code(/invalid-argument/));
    await assert.rejects(del('tech1', {}, { confirm: 'DELETE', source: 'ios', reason: 'x'.repeat(501) }), code(/invalid-argument/));
    await assert.rejects(
      accountDeletion.deleteMyAccount(ctx, req('tech1', stale(), input)),
      (err) => err.code === 'failed-precondition' && err.details?.reason === 'requires-recent-login',
    );
    await assert.rejects(accountDeletion.deleteMyAccount(ctx, req('tech1', {}, input)), (err) => err.details?.reason === 'requires-recent-login', 'no auth_time');

    await assert.rejects(del('founder1', founder(), input), code(/permission-denied/, /Staff accounts/));
    await assert.rejects(del('tech1', { role: 'staff_inactive' }, input), code(/permission-denied/));
    await db.doc('staff/tech1').set({ uid: 'tech1', active: false });
    await assert.rejects(del('tech1', {}, input), code(/permission-denied/), 'a staff record (even inactive) is enough');
    await db.doc('staff/tech1').delete();

    await db.doc('tickets/tkA').set({ assignedTechId: 'tech1', status: 'on_site' });
    await db.doc('live_sessions/lsB').set({ remoteTechId: 'tech1', status: 'active', ticketId: 'tkB' });
    await assert.rejects(del('tech1', {}, input), (err) => err.code === 'failed-precondition' && err.details?.reason === 'active-work' && err.details.ticketIds.join() === 'tkA,tkB');
    await db.doc('tickets/tkC').set({ customerId: 'client1', status: 'in_progress' });
    await assert.rejects(del('client1', {}, input), (err) => err.details?.reason === 'active-work' && err.details.ticketIds.join() === 'tkC');

    // Nothing was touched.
    assert.equal(await exists('users/tech1'), true);
    assert.equal(await exists('account_deletions/tech1'), false);
    assert.equal((await admin.auth().getUser('tech1')).disabled, false);
  });

  test('a failed run disables sign-in, records the failure, and housekeeping finishes it', async () => {
    await db.doc('entitlements/tech1').set({ plan: 'pro', status: 'active', stripeCustomerId: 'cus_t1' });
    ctx.stripe = makeStripe({ cus_t1: [{ id: 'sub_t1', status: 'past_due' }] }, { failList: true });
    await assert.rejects(del('tech1'), code(/internal/, /retried automatically/));
    let t = await data('account_deletions/tech1');
    assert.equal(t.status, 'failed');
    assert.match(t.lastError, /Stripe is down/);
    assert.equal(t.email, 'tech1@example.com');
    assert.equal(t.attempts, 1);
    assert.equal((await admin.auth().getUser('tech1')).disabled, true);
    assert.equal(await exists('users/tech1'), true);

    ctx.stripe = makeStripe({ cus_t1: [{ id: 'sub_t1', status: 'past_due' }] });
    const out = await accountDeletion.deletionMaintenance(ctx);
    assert.equal(out.retried, 1);
    t = await data('account_deletions/tech1');
    assert.equal(t.status, 'completed');
    assert.equal(t.attempts, 2);
    assert.deepEqual(ctx.stripe.calls.cancelled.map((c) => c.id), ['sub_t1']);
    assert.equal(await exists('users/tech1'), false);
    await assert.rejects(admin.auth().getUser('tech1'), (err) => err.code === 'auth/user-not-found');
    assert.equal(t.source, 'android', 'the original request details survive the retry');
  });

  test('housekeeping: retries stale "started" runs (not fresh ones), gives up after 5 attempts, sweeps late writes, purges expired retention', async () => {
    const ts = (ms) => Timestamp.fromMillis(Date.now() + ms);
    await db.doc('users/u1').set({ role: 'field_tech' });
    await db.doc('account_deletions/u1').set({ uid: 'u1', status: 'started', requestedAt: ts(-2 * 3600e3), attempts: 1, steps: {} });
    await db.doc('users/u2').set({ role: 'field_tech' });
    await db.doc('account_deletions/u2').set({ uid: 'u2', status: 'started', requestedAt: ts(-60e3), attempts: 1, steps: {} });
    await db.doc('users/u3').set({ role: 'field_tech' });
    await db.doc('account_deletions/u3').set({ uid: 'u3', status: 'failed', requestedAt: ts(-DAY), attempts: 5, steps: {} });
    // Sweep: written by a still-valid ID token after the deletion completed.
    await db.doc('account_deletions/u4').set({ uid: 'u4', status: 'completed', sweepAfter: ts(-60e3), purgeAt: ts(7 * 365 * DAY) });
    await db.doc('users/u4/savedJobs/j1').set({ x: 1 });
    await upload('users/u4/public/avatar.png');
    await db.doc('account_deletions/u5').set({ uid: 'u5', status: 'completed', sweepAfter: ts(3600e3) });
    await db.doc('users/u5/savedJobs/j1').set({ x: 1 });
    // Purge: support retention over, flags still running, record not yet due.
    await db.doc('support_tickets/s7').set({ requesterId: 'u7', category: 'billing' });
    await db.doc('support_tickets/s7/messages/m').set({ body: 'refund' });
    await db.doc('staff_notes/u7').set({ flags: ['fraud'] });
    await db.doc('account_deletions/u7').set({
      uid: 'u7', status: 'completed', retained: { supportTicketIds: ['s7'], staffFlags: true },
      retainUntil: { support: ts(-1000), staffFlags: ts(30 * DAY), record: ts(365 * DAY) }, purgeAt: ts(-1000),
    });
    await db.doc('account_deletions/u8').set({ uid: 'u8', status: 'completed', retainUntil: { support: null, staffFlags: null, record: ts(-1000) }, purgeAt: ts(-1000) });

    const out = await accountDeletion.deletionMaintenance(ctx);
    assert.deepEqual(out, { retried: 1, retryFailed: 0, gaveUp: 1, swept: 1, stragglers: 1, purged: 2 });
    assert.equal((await data('account_deletions/u1')).status, 'completed');
    assert.equal(await exists('users/u1'), false);
    assert.equal((await data('account_deletions/u2')).status, 'started', 'a run under an hour old may still be going');
    assert.equal(await exists('users/u2'), true);
    assert.equal(await exists('users/u3'), true, 'gave up: needs scripts/staff/delete-account.mjs');
    assert.equal(await exists('users/u4/savedJobs/j1'), false);
    assert.deepEqual(await listFiles('users/u4/'), []);
    const u4 = await data('account_deletions/u4');
    assert.equal(u4.sweepAfter, undefined);
    assert.equal(u4.sweepFound, true);
    assert.equal(await exists('users/u5/savedJobs/j1'), true, 'not due yet');
    assert.equal(await exists('support_tickets/s7'), false);
    assert.equal(await exists('support_tickets/s7/messages/m'), false);
    assert.equal(await exists('staff_notes/u7'), true);
    const u7 = await data('account_deletions/u7');
    assert.equal(u7.retainUntil.support, null);
    assert.equal(u7.purgeAt.toMillis(), u7.retainUntil.staffFlags.toMillis());
    assert.equal(await exists('account_deletions/u8'), false, 'the 7-year record itself expires');
  });
});

/* ------------------------------------------------------------------ */
/* Devices + push                                                      */
/* ------------------------------------------------------------------ */

const device = (deviceId, token, extra = {}) => ({ deviceId, provider: 'fcm', token, platform: 'android', appVersion: '1.0.0', appBuild: 1000001, osVersion: '15', deviceModel: 'Pixel 8', locale: 'en-US', timezone: 'America/New_York', ...extra });
const DEV_A = 'devA_0123456789abcdef';
const DEV_B = 'devB_0123456789abcdef';

describe('registerDevice / unregisterDevice', () => {
  test('validates input and requires sign-in', async () => {
    await assert.rejects(devices.registerDevice(ctx, req(null, {}, device(DEV_A, 'tok'))), code(/unauthenticated/));
    await assert.rejects(devices.registerDevice(ctx, req('tech1', {}, device('short', 'tok'))), code(/invalid-argument/, /deviceId/));
    await assert.rejects(devices.registerDevice(ctx, req('tech1', {}, device(DEV_A, 'tok', { provider: 'apns' }))), code(/invalid-argument/));
    await assert.rejects(devices.registerDevice(ctx, req('tech1', {}, device(DEV_A, 'tok', { platform: 'web' }))), code(/invalid-argument/));
    await assert.rejects(devices.registerDevice(ctx, req('tech1', {}, device(DEV_A, 'tok', { appBuild: '1' }))), code(/invalid-argument/));
    await assert.rejects(devices.registerDevice(ctx, req('tech1', {}, device(DEV_A, 'x'.repeat(4097)))), code(/invalid-argument/));
    await assert.rejects(devices.unregisterDevice(ctx, req('tech1', {}, { deviceId: '../x' })), code(/invalid-argument/));
  });

  test('upserts, keeps createdAt, sets a 270-day expiry; a token lives under one user and one deviceId', async () => {
    assert.deepEqual(await devices.registerDevice(ctx, req('tech1', {}, device(DEV_A, 'tok-1'))), { deviceId: DEV_A });
    const first = await data(`users/tech1/devices/${DEV_A}`);
    assert.equal(first.enabled, true);
    assert.equal(first.token, 'tok-1');
    assert.equal(first.deviceModel, 'Pixel 8');
    assert.ok(Math.abs(first.expireAt.toMillis() - first.lastSeenAt.toMillis() - 270 * DAY) < 1000);
    await devices.registerDevice(ctx, req('tech1', {}, device(DEV_A, 'tok-2', { appBuild: 1000002 })));
    const second = await data(`users/tech1/devices/${DEV_A}`);
    assert.equal(second.token, 'tok-2');
    assert.equal(second.appBuild, 1000002);
    assert.equal(second.createdAt.toMillis(), first.createdAt.toMillis());

    // Same token, new deviceId (reinstall) → the old doc goes.
    await devices.registerDevice(ctx, req('tech1', {}, device(DEV_B, 'tok-2')));
    assert.deepEqual((await db.collection('users/tech1/devices').get()).docs.map((d) => d.id), [DEV_B]);
    // Another account signs in on the phone → tech1 no longer gets pushes there.
    await devices.registerDevice(ctx, req('client1', {}, device(DEV_B, 'tok-2')));
    assert.equal((await db.collection('users/tech1/devices').get()).size, 0);
    assert.equal(await exists(`users/client1/devices/${DEV_B}`), true);

    assert.deepEqual(await devices.unregisterDevice(ctx, req('client1', {}, { deviceId: DEV_B })), { removed: true });
    assert.deepEqual(await devices.unregisterDevice(ctx, req('client1', {}, { deviceId: DEV_B })), { removed: false });
  });

  test('at most 10 devices per user: the least recently seen go', async () => {
    for (let i = 0; i < 10; i += 1) {
      await db.doc(`users/tech1/devices/old_${String(i).padStart(16, '0')}`).set({ token: `old-${i}`, enabled: true, lastSeenAt: Timestamp.fromMillis(Date.now() - (i + 1) * DAY) });
    }
    await devices.registerDevice(ctx, req('tech1', {}, device(DEV_A, 'tok-new')));
    const ids = (await db.collection('users/tech1/devices').get()).docs.map((d) => d.id);
    assert.equal(ids.length, 10);
    assert.ok(ids.includes(DEV_A));
    assert.ok(!ids.includes(`old_${String(9).padStart(16, '0')}`), 'the oldest device was removed');
  });
});

/** Fake firebase-admin Messaging: answers per token from `outcomes` (token → error code), records messages. */
function fakeMessaging(outcomes = {}, { throws = null } = {}) {
  const sent = [];
  return {
    sent,
    messaging: () => ({
      sendEach: async (messages) => {
        if (throws) throw Object.assign(new Error(throws), { code: throws });
        sent.push(...messages);
        const responses = messages.map((m) => (outcomes[m.token] ? { success: false, error: { code: outcomes[m.token], message: 'Requested entity was not found.' } } : { success: true, messageId: `projects/x/messages/${m.token}` }));
        return { responses, successCount: responses.filter((r) => r.success).length, failureCount: responses.filter((r) => !r.success).length };
      },
    }),
  };
}

describe('push fan-out (onNotificationCreated)', () => {
  async function addNotification(uid, n) {
    const ref = await db.collection(`users/${uid}/notifications`).add({ read: false, createdAt: FieldValue.serverTimestamp(), ...n });
    return { ref, input: { uid, notificationId: ref.id, data: (await ref.get()).data() } };
  }

  test('sends to every enabled device with channel/route data, prunes dead tokens, and only once', async () => {
    await db.doc(`users/tech1/devices/${DEV_A}`).set({ token: 'tok-live', enabled: true });
    await db.doc(`users/tech1/devices/${DEV_B}`).set({ token: 'tok-dead', enabled: true });
    await db.doc('users/tech1/devices/devC_0123456789abcdef').set({ token: 'tok-off', enabled: false });
    const fm = fakeMessaging({ 'tok-dead': 'messaging/registration-token-not-registered' });
    const { ref, input } = await addNotification('tech1', { type: 'application.hired', title: 'You got the job', body: 'Next steps', category: 'applications', route: '/work/applications/j1__tech1', url: '/app/tech/#applications', jobId: 'j1', applicationId: 'j1__tech1' });

    const res = await push.pushNotification({ db, messaging: fm.messaging }, input);
    assert.deepEqual(res, { status: 'sent', success: 1, failure: 1, pruned: 1 });
    assert.deepEqual(fm.sent.map((m) => m.token).sort(), ['tok-dead', 'tok-live']);
    const m = fm.sent[0];
    assert.deepEqual(m.notification, { title: 'You got the job', body: 'Next steps' });
    assert.equal(m.data.route, '/work/applications/j1__tech1');
    assert.equal(m.data.category, 'applications');
    assert.equal(m.data.applicationId, 'j1__tech1');
    assert.deepEqual(JSON.parse(m.data.body).route, '/work/applications/j1__tech1');
    assert.equal(m.android.notification.channelId, 'applications');
    assert.equal(m.android.notification.tag, ref.id);
    assert.equal(m.apns.payload.aps['thread-id'], 'applications');
    assert.ok(Object.values(m.data).every((v) => typeof v === 'string'));
    assert.equal(await exists(`users/tech1/devices/${DEV_B}`), false);
    assert.equal(await exists(`users/tech1/devices/${DEV_A}`), true);
    const state = (await ref.get()).data().pushState;
    assert.deepEqual([state.status, state.success, state.failure, state.devices], ['sent', 1, 1, 2]);

    assert.deepEqual(await push.pushNotification({ db, messaging: fm.messaging }, input), { status: 'skipped', reason: 'already-claimed' });
    assert.equal(fm.sent.length, 2);
  });

  test('job alerts collapse per alert; prefs, push:false, stale and deleted users are skipped', async () => {
    await db.doc(`users/tech1/devices/${DEV_A}`).set({ token: 'tok-1', enabled: true });
    const fm = fakeMessaging();
    const alert = await addNotification('tech1', { type: 'job_alert', title: '3 new jobs', category: 'job_alerts', route: '/jobs?alert=a1', alertId: 'a1', createdAt: new Date() });
    await push.pushNotification({ db, messaging: fm.messaging }, alert.input);
    assert.equal(fm.sent[0].android.collapseKey, 'job_alert:a1');
    assert.equal(fm.sent[0].android.notification.tag, 'job_alert:a1');
    assert.equal(fm.sent[0].apns.headers['apns-collapse-id'], 'job_alert:a1');

    // Legacy ISO-string createdAt still counts as recent.
    const legacy = await addNotification('tech1', { type: 'job.approved', title: 'Approved', createdAt: new Date().toISOString() });
    assert.equal((await push.pushNotification({ db, messaging: fm.messaging }, legacy.input)).status, 'sent');
    assert.equal(fm.sent[1].data.category, 'my_jobs', 'category derived from the type for older docs');

    await db.doc('users/tech1').update({ notificationPrefs: { job_alerts: false } });
    const off = await addNotification('tech1', { type: 'job_alert', title: 'More jobs', category: 'job_alerts', alertId: 'a1' });
    assert.deepEqual(await push.pushNotification({ db, messaging: fm.messaging }, off.input), { status: 'skipped', reason: 'pref-off' });
    const quiet = await addNotification('tech1', { type: 'account.x', title: 'x', push: false });
    assert.deepEqual(await push.pushNotification({ db, messaging: fm.messaging }, quiet.input), { status: 'skipped', reason: 'push-disabled' });
    const old = await addNotification('tech1', { type: 'account.x', title: 'x', createdAt: Timestamp.fromMillis(Date.now() - 2 * DAY) });
    assert.deepEqual(await push.pushNotification({ db, messaging: fm.messaging }, old.input), { status: 'skipped', reason: 'stale' });
    const ghost = await addNotification('nobody', { type: 'account.x', title: 'x' });
    assert.deepEqual(await push.pushNotification({ db, messaging: fm.messaging }, ghost.input), { status: 'skipped', reason: 'no-user' });
    assert.equal(fm.sent.length, 2);
  });

  test('no devices → recorded as sent to 0; an FCM outage is recorded as failed', async () => {
    const fm = fakeMessaging();
    const none = await addNotification('client1', { type: 'job.approved', title: 'Approved', category: 'my_jobs' });
    assert.deepEqual(await push.pushNotification({ db, messaging: fm.messaging }, none.input), { status: 'sent', success: 0, failure: 0, pruned: 0 });
    assert.equal((await none.ref.get()).data().pushState.devices, 0);

    await db.doc(`users/client1/devices/${DEV_A}`).set({ token: 'tok-1', enabled: true });
    const down = fakeMessaging({}, { throws: 'messaging/third-party-auth-error' });
    const n = await addNotification('client1', { type: 'job.approved', title: 'Approved again', category: 'my_jobs' });
    assert.equal((await push.pushNotification({ db, messaging: down.messaging }, n.input)).status, 'failed');
    const state = (await n.ref.get()).data().pushState;
    assert.equal(state.status, 'failed');
    assert.equal(state.error, 'messaging/third-party-auth-error');
    assert.equal(await exists(`users/client1/devices/${DEV_A}`), true, 'a project-level error never prunes tokens');
  });
});

/* ------------------------------------------------------------------ */
/* Notifications, contact after hire, structured errors, support      */
/* ------------------------------------------------------------------ */

describe('notifications and hiring', () => {
  async function openJob() {
    const posted = await handlers.clientSaveJobs(ctx, req('client1', { role: 'customer' }, { jobs: [draft('Cat6 drops at clinic')], publish: true }));
    const jobId = posted.saved[0].id;
    await handlers.staffModerateJob(ctx, req('founder1', founder(), { id: jobId, action: 'approve' }));
    return jobId;
  }
  const notes = async (uid) => (await db.collection(`users/${uid}/notifications`).get()).docs.map((d) => d.data()).sort((a, b) => a.type.localeCompare(b.type));

  test('every producer sets category, route and ids; hiring shares Auth-email contact cards; leaving hired removes them', async () => {
    const jobId = await openJob();
    const [approved] = await notes('client1');
    assert.deepEqual([approved.type, approved.category, approved.route, approved.jobId, approved.read], ['job.approved', 'my_jobs', `/client/${encodeURIComponent(jobId)}`, jobId, false]);
    assert.equal(approved.push, undefined, 'push defaults on');
    assert.ok(approved.createdAt instanceof Timestamp);

    const { applicationId } = await handlers.applyToJob(ctx, req('tech1', { role: 'field_tech' }, { jobId, note: 'Local' }));
    const appNote = (await notes('client1')).find((n) => n.type === 'application.new');
    assert.deepEqual([appNote.category, appNote.route, appNote.applicationId, appNote.url], ['applications', `/applicants/${encodeURIComponent(applicationId)}`, applicationId, '/app/client/#applicants']);

    await handlers.updateApplication(ctx, req('client1', { role: 'customer' }, { applicationId, status: 'hired' }));
    const hired = await data(`applications/${applicationId}`);
    assert.deepEqual(hired.contact, {
      tech: { name: 'Tia Tech', email: 'tech1@example.com', phone: '434-555-0199' },
      client: { name: 'Hill City Retail', email: 'client1@example.com', phone: '434-555-0101' },
    });
    const techNote = (await notes('tech1')).find((n) => n.type === 'application.hired');
    assert.deepEqual([techNote.category, techNote.route, techNote.applicationId], ['applications', `/work/applications/${encodeURIComponent(applicationId)}`, applicationId]);

    await handlers.updateApplication(ctx, req('founder1', founder(), { applicationId, status: 'shortlisted' }));
    assert.equal((await data(`applications/${applicationId}`)).contact, undefined);
  });

  test('withdraw then re-apply: one application, applicantCount unchanged, client notified each time', async () => {
    const jobId = await openJob();
    const { applicationId } = await handlers.applyToJob(ctx, req('tech1', { role: 'field_tech' }, { jobId }));
    await handlers.updateApplication(ctx, req('tech1', { role: 'field_tech' }, { applicationId, status: 'withdrawn' }));
    const withdrawn = (await notes('client1')).find((n) => n.type === 'application.withdrawn');
    assert.deepEqual([withdrawn.category, withdrawn.applicationId], ['applications', applicationId]);
    assert.deepEqual(await handlers.applyToJob(ctx, req('tech1', { role: 'field_tech' }, { jobId, note: 'Back in' })), { applicationId });
    const app = await data(`applications/${applicationId}`);
    assert.equal(app.status, 'submitted');
    assert.equal(app.note, 'Back in');
    assert.equal((await data(`jobs/${jobId}`)).applicantCount, 1);
    assert.equal((await notes('client1')).filter((n) => n.type === 'application.new').length, 2);
  });

  test('suspended accounts cannot update applications', async () => {
    const jobId = await openJob();
    const { applicationId } = await handlers.applyToJob(ctx, req('tech1', { role: 'field_tech' }, { jobId }));
    await db.doc('users/client1').update({ accountStatus: 'suspended' });
    await assert.rejects(handlers.updateApplication(ctx, req('client1', { role: 'customer' }, { applicationId, status: 'hired' })), code(/permission-denied/, /suspended/));
    assert.equal((await data(`applications/${applicationId}`)).status, 'submitted');
  });

  test('structured error codes keep the web messages', async () => {
    await db.doc('jobs/leta-client__live').set({ status: 'filled', clientId: 'client1', title: 'Filled job' });
    const r = await handlers.clientSaveJobs(ctx, req('client1', { role: 'customer' }, {
      jobs: [draft('First active job'), draft('Second active job'), { title: '' }, { ...draft('Dup row title'), id: 'leta-client__dup' }, { ...draft('Dup row title'), id: 'leta-client__dup' }, { ...draft('Filled one'), id: 'leta-client__live' }],
      publish: true,
    }));
    const byCode = Object.fromEntries(r.errors.map((e) => [e.code, e]));
    assert.deepEqual(Object.keys(byCode).sort(), ['active_limit', 'duplicate', 'not_editable', 'validation']);
    assert.equal(byCode.validation.index, 2);
    assert.equal(byCode.duplicate.index, 4);
    assert.equal(byCode.not_editable.index, 5);
    assert.match(byCode.active_limit.message, /active job/);
    assert.equal(typeof byCode.active_limit.limit, 'number');
    for (const e of r.errors) assert.equal(typeof e.message, 'string');

    const draftId = r.saved.find((s) => s.status === 'draft').id;
    await assert.rejects(
      handlers.clientJobAction(ctx, req('client1', { role: 'customer' }, { id: draftId, action: 'publish' })),
      (err) => err.code === 'resource-exhausted' && err.details?.code === 'active_limit' && Number.isFinite(err.details.limit) && /active job/.test(err.message),
    );
  });

  test('a staff reply on a support ticket notifies the requester once; requester messages do not', async () => {
    await db.doc('support_tickets/st1').set({ requesterId: 'client1', requesterRole: 'customer', subject: 'Invoice question', category: 'billing', jobId: 'j9' });
    const event = (messageId, msg) => ({ params: { ticketId: 'st1', messageId }, data: { data: () => msg } });
    assert.equal(await handlers.onSupportMessageCreated({ db }, event('m1', { senderId: 'client1', senderRole: 'requester', body: 'Hello?' })), 'ignored');
    assert.equal(await handlers.onSupportMessageCreated({ db }, event('m2', { senderId: 'founder1', senderRole: 'staff', body: 'We refunded it.' })), 'notified');
    assert.equal(await handlers.onSupportMessageCreated({ db }, event('m2', { senderId: 'founder1', senderRole: 'staff', body: 'We refunded it.' })), 'notified');
    const list = await notes('client1');
    assert.equal(list.length, 1);
    const n = list[0];
    assert.deepEqual([n.type, n.category, n.route, n.supportTicketId, n.jobId, n.body, n.url], ['support.reply', 'support', '/account/support/st1', 'st1', 'j9', 'We refunded it.', '/app/client/#support/st1']);
    assert.match(n.title, /Invoice question/);
    assert.equal(await handlers.onSupportMessageCreated({ db }, { params: { ticketId: 'missing', messageId: 'm' }, data: { data: () => ({ senderRole: 'staff', senderId: 'founder1' }) } }), 'no-requester');
  });

  test('notify() defaults: category from type, null ids, optional push:false', async () => {
    await handlers.notify(db, 'tech1', { type: 'offer.new', title: 'x'.repeat(300), body: 'y'.repeat(700), push: false });
    const [n] = await notes('tech1');
    assert.equal(n.category, 'offers');
    assert.equal(n.title.length, 160);
    assert.equal(n.body.length, 600);
    assert.deepEqual([n.route, n.url, n.jobId, n.applicationId, n.supportTicketId, n.push], [null, null, null, null, null, false]);
    assert.equal(logic.notificationCategory('application.new'), 'applications');
  });
});
