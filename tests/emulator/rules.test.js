/**
 * Firestore security rules tests. Run: npm test (from tests/emulator) — starts the emulators.
 */
const { describe, test, before, after, beforeEach } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { initializeTestEnvironment, assertFails, assertSucceeds } = require('@firebase/rules-unit-testing');
const { doc, getDoc, setDoc, updateDoc, deleteDoc, addDoc, collection, query, where, getDocs } = require('firebase/firestore');

let env;

const founderClaims = { role: 'staff', staffTitle: 'founder', perms: ['dashboard.view', 'jobs.moderate', 'jobs.publish', 'sources.manage', 'applications.manage', 'techs.vet', 'clients.manage', 'support.handle', 'dispatch.manage', 'billing.view', 'billing.manage', 'staff.manage', 'audit.read', 'compliance.review'] };
const financeClaims = { role: 'staff', staffTitle: 'finance', perms: ['dashboard.view', 'billing.view', 'billing.manage'] };

const db = (uid, claims) => (uid ? env.authenticatedContext(uid, claims).firestore() : env.unauthenticatedContext().firestore());

async function seed(fn) {
  await env.withSecurityRulesDisabled(async (ctx) => fn(ctx.firestore()));
}

before(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-leta',
    firestore: { rules: fs.readFileSync(path.join(__dirname, '..', '..', 'firestore.rules'), 'utf8') },
  });
});
after(() => env.cleanup());
beforeEach(async () => {
  await env.clearFirestore();
  await seed(async (f) => {
    await setDoc(doc(f, 'staff/founder1'), { uid: 'founder1', title: 'founder', active: true });
    await setDoc(doc(f, 'staff/finance1'), { uid: 'finance1', title: 'finance', active: true });
    await setDoc(doc(f, 'staff/gone1'), { uid: 'gone1', title: 'founder', active: false });
    await setDoc(doc(f, 'users/tech1'), { role: 'field_tech', displayName: 'Tia Tech' });
    await setDoc(doc(f, 'users/client1'), { role: 'customer', displayName: 'Hill City Retail' });
    await setDoc(doc(f, 'users/legacyadmin'), { role: 'admin' });
    await setDoc(doc(f, 'jobs/open1'), { status: 'open', visibility: 'public', title: 'Open job', clientId: 'client1' });
    await setDoc(doc(f, 'jobs/pending1'), { status: 'pending_review', visibility: 'public', title: 'Pending', clientId: 'client1' });
    await setDoc(doc(f, 'applications/open1__tech1'), { jobId: 'open1', techId: 'tech1', clientId: 'client1', status: 'submitted' });
    await setDoc(doc(f, 'entitlements/tech1'), { plan: 'pro', status: 'active' });
    await setDoc(doc(f, 'support_tickets/t1'), { requesterId: 'client1', subject: 'Help', body: 'Hi', category: 'job', status: 'open', priority: 'normal' });
    await setDoc(doc(f, 'users/tech1/notifications/n1'), { title: 'Hello', read: false });
    await setDoc(doc(f, 'technician_applications/a1'), { email: 'x@y.z', status: 'pending' });
  });
});

describe('users', () => {
  test('self-serve signup roles only', async () => {
    await assertSucceeds(setDoc(doc(db('new1'), 'users/new1'), { role: 'field_tech', email: 'a@b.co' }));
    await assertSucceeds(setDoc(doc(db('new2'), 'users/new2'), { role: 'partner_dispatcher', tenantId: 'partner_new2' }));
    await assertFails(setDoc(doc(db('new3'), 'users/new3'), { role: 'admin' }));
    await assertFails(setDoc(doc(db('new4'), 'users/new4'), { role: 'staff' }));
    await assertFails(setDoc(doc(db('new5'), 'users/new5'), { role: 'customer', perms: ['staff.manage'] }));
    await assertFails(setDoc(doc(db('new6'), 'users/new6'), { role: 'partner_dispatcher', tenantId: 'partner_victim' }));
    await assertFails(setDoc(doc(db('new7'), 'users/new7'), { role: 'field_tech', verified: true }));
    await assertFails(setDoc(doc(db('new8'), 'users/someoneelse'), { role: 'customer' }));
  });

  test('owners edit their profile but never protected fields', async () => {
    await assertSucceeds(updateDoc(doc(db('tech1'), 'users/tech1'), { displayName: 'Tia T.', skills: ['cabling'] }));
    await assertFails(updateDoc(doc(db('tech1'), 'users/tech1'), { role: 'customer' }));
    await assertFails(updateDoc(doc(db('tech1'), 'users/tech1'), { verified: true }));
    await assertFails(updateDoc(doc(db('tech1'), 'users/tech1'), { plan: 'pro' }));
  });

  test('profiles are private to the owner and permitted, active staff', async () => {
    await assertSucceeds(getDoc(doc(db('tech1'), 'users/tech1')));
    await assertFails(getDoc(doc(db('client1'), 'users/tech1')));
    await assertSucceeds(getDoc(doc(db('founder1', founderClaims), 'users/tech1')));
    await assertFails(getDoc(doc(db('finance1', financeClaims), 'users/tech1')), 'finance lacks clients.manage/techs.vet');
    await assertFails(getDoc(doc(db('gone1', founderClaims), 'users/tech1')), 'deactivated staff');
    await assertFails(getDoc(doc(db('forged', founderClaims), 'users/tech1')), 'staff claims without a staff record');
  });

  test('legacy admin role grants nothing', async () => {
    await assertFails(getDoc(doc(db('legacyadmin', { role: 'admin' }), 'technician_applications/a1')));
    await assertFails(getDoc(doc(db('legacyadmin', { role: 'admin' }), 'users/tech1')));
  });

  test('notifications: owner can only mark read', async () => {
    await assertSucceeds(updateDoc(doc(db('tech1'), 'users/tech1/notifications/n1'), { read: true }));
    await assertFails(updateDoc(doc(db('tech1'), 'users/tech1/notifications/n1'), { title: 'spoof' }));
    await assertFails(addDoc(collection(db('tech1'), 'users/tech1/notifications'), { title: 'spoof' }));
    await assertFails(getDoc(doc(db('client1'), 'users/tech1/notifications/n1')));
  });

  test('tracker, saved jobs, launchpad and alerts are owner-only', async () => {
    await assertSucceeds(setDoc(doc(db('tech1'), 'users/tech1/tracker/x'), { title: 'FN ticket', status: 'applied' }));
    await assertSucceeds(setDoc(doc(db('tech1'), 'users/tech1/launchpad/field-nation'), { stepsDone: [0, 1] }));
    await assertSucceeds(setDoc(doc(db('tech1'), 'users/tech1/alerts/a'), { name: 'VA cabling', query: { skills: ['cabling'] }, active: true }));
    await assertFails(setDoc(doc(db('client1'), 'users/tech1/tracker/x'), { title: 'nope' }));
  });
});

describe('jobs board', () => {
  test('public sees open jobs only, and only through a matching query', async () => {
    await assertSucceeds(getDoc(doc(db(), 'jobs/open1')));
    await assertFails(getDoc(doc(db(), 'jobs/pending1')));
    await assertSucceeds(getDocs(query(collection(db(), 'jobs'), where('status', '==', 'open'), where('visibility', '==', 'public'))));
    await assertFails(getDocs(collection(db(), 'jobs')));
  });

  test('clients see their own jobs in any status; nobody writes jobs directly', async () => {
    await assertSucceeds(getDoc(doc(db('client1'), 'jobs/pending1')));
    await assertSucceeds(getDocs(query(collection(db('client1'), 'jobs'), where('clientId', '==', 'client1'))));
    await assertFails(getDoc(doc(db('tech1'), 'jobs/pending1')));
    await assertFails(setDoc(doc(db('client1'), 'jobs/new'), { status: 'open', visibility: 'public', clientId: 'client1' }));
    await assertFails(updateDoc(doc(db('client1'), 'jobs/pending1'), { status: 'open' }));
    await assertFails(setDoc(doc(db('founder1', founderClaims), 'jobs/x'), { status: 'open' }), 'staff use callables too');
  });

  test('moderators can review the pending queue', async () => {
    await assertSucceeds(getDocs(query(collection(db('founder1', founderClaims), 'jobs'), where('status', '==', 'pending_review'))));
    await assertFails(getDocs(query(collection(db('finance1', financeClaims), 'jobs'), where('status', '==', 'pending_review'))));
  });
});

describe('applications & entitlements', () => {
  test('parties to an application can read it; nobody writes directly', async () => {
    await assertSucceeds(getDoc(doc(db('tech1'), 'applications/open1__tech1')));
    await assertSucceeds(getDoc(doc(db('client1'), 'applications/open1__tech1')));
    await assertFails(getDoc(doc(db('other'), 'applications/open1__tech1')));
    await assertSucceeds(getDocs(query(collection(db('tech1'), 'applications'), where('techId', '==', 'tech1'))));
    await assertFails(updateDoc(doc(db('client1'), 'applications/open1__tech1'), { status: 'hired' }));
  });

  test('entitlements are read-only to owners and billing staff', async () => {
    await assertSucceeds(getDoc(doc(db('tech1'), 'entitlements/tech1')));
    await assertSucceeds(getDoc(doc(db('finance1', financeClaims), 'entitlements/tech1')));
    await assertFails(getDoc(doc(db('client1'), 'entitlements/tech1')));
    await assertFails(setDoc(doc(db('tech1'), 'entitlements/tech1'), { plan: 'business', status: 'active' }));
  });
});

describe('support', () => {
  const ticket = { requesterId: 'client1', requesterRole: 'customer', subject: 'Invoice', body: 'Question', category: 'billing', status: 'open', priority: 'normal' };

  test('requesters open tickets for themselves with limited fields', async () => {
    await assertSucceeds(addDoc(collection(db('client1'), 'support_tickets'), ticket));
    await assertFails(addDoc(collection(db('client1'), 'support_tickets'), { ...ticket, priority: 'high' }));
    await assertFails(addDoc(collection(db('client1'), 'support_tickets'), { ...ticket, requesterId: 'tech1' }));
    await assertFails(addDoc(collection(db('client1'), 'support_tickets'), { ...ticket, assigneeId: 'founder1' }));
  });

  test('requesters can resolve/reopen; staff triage', async () => {
    await assertSucceeds(updateDoc(doc(db('client1'), 'support_tickets/t1'), { status: 'resolved' }));
    await assertFails(updateDoc(doc(db('client1'), 'support_tickets/t1'), { priority: 'high' }));
    await assertSucceeds(updateDoc(doc(db('founder1', founderClaims), 'support_tickets/t1'), { assigneeId: 'founder1', status: 'pending' }));
    await assertFails(updateDoc(doc(db('finance1', financeClaims), 'support_tickets/t1'), { status: 'pending' }));
  });

  test('message threads', async () => {
    await assertSucceeds(addDoc(collection(db('client1'), 'support_tickets/t1/messages'), { senderId: 'client1', senderRole: 'requester', body: 'More info' }));
    await assertFails(addDoc(collection(db('client1'), 'support_tickets/t1/messages'), { senderId: 'client1', senderRole: 'staff', body: 'spoof' }));
    await assertFails(addDoc(collection(db('tech1'), 'support_tickets/t1/messages'), { senderId: 'tech1', senderRole: 'requester', body: 'not mine' }));
    await assertSucceeds(addDoc(collection(db('founder1', founderClaims), 'support_tickets/t1/messages'), { senderId: 'founder1', senderRole: 'staff', body: 'On it' }));
  });
});

describe('staff & operations', () => {
  test('staff directory is visible to active staff only and never client-writable', async () => {
    await assertSucceeds(getDoc(doc(db('finance1', financeClaims), 'staff/founder1')));
    await assertFails(getDoc(doc(db('tech1'), 'staff/founder1')));
    await assertFails(setDoc(doc(db('founder1', founderClaims), 'staff/new'), { title: 'founder', active: true }));
  });

  test('aggregator config needs sources.manage', async () => {
    await assertSucceeds(setDoc(doc(db('founder1', founderClaims), 'config/aggregator'), { greenhouseBoards: ['acme'] }));
    await assertFails(setDoc(doc(db('finance1', financeClaims), 'config/aggregator'), { greenhouseBoards: [] }));
  });

  test('technician vetting', async () => {
    await assertSucceeds(updateDoc(doc(db('founder1', founderClaims), 'technician_applications/a1'), { review: { status: 'approved' }, status: 'approved' }));
    await assertFails(updateDoc(doc(db('founder1', founderClaims), 'technician_applications/a1'), { email: 'changed@x.y' }));
    await assertSucceeds(updateDoc(doc(db('founder1', founderClaims), 'users/tech1'), { verified: true }));
  });

  test('public stats are world-readable', async () => {
    await seed((f) => setDoc(doc(f, 'stats/public'), { openJobs: 3 }));
    await assertSucceeds(getDoc(doc(db(), 'stats/public')));
    await assertFails(setDoc(doc(db('founder1', founderClaims), 'stats/public'), { openJobs: 9999 }));
  });

  test('audit log is read-only and permission-gated', async () => {
    await seed((f) => setDoc(doc(f, 'audit_log/e1'), { action: 'x' }));
    await assertSucceeds(getDoc(doc(db('founder1', founderClaims), 'audit_log/e1')));
    await assertFails(getDoc(doc(db('finance1', financeClaims), 'audit_log/e1')));
    await assertFails(deleteDoc(doc(db('founder1', founderClaims), 'audit_log/e1')));
  });
});
