/**
 * Firestore security rules tests. Run: npm test (from tests/emulator) — starts the emulators.
 */
const { describe, test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { initializeTestEnvironment, assertFails, assertSucceeds } = require('@firebase/rules-unit-testing');
const { doc, getDoc, setDoc, updateDoc, deleteDoc, addDoc, collection, query, where, getDocs, serverTimestamp, deleteField } = require('firebase/firestore');

let env;

const founderClaims = { role: 'staff', staffTitle: 'founder', perms: ['dashboard.view', 'jobs.moderate', 'jobs.publish', 'sources.manage', 'applications.manage', 'techs.vet', 'clients.manage', 'support.handle', 'dispatch.manage', 'billing.view', 'billing.manage', 'staff.manage', 'audit.read', 'compliance.review'] };
const financeClaims = { role: 'staff', staffTitle: 'finance', perms: ['dashboard.view', 'billing.view', 'billing.manage'] };
const clientsClaims = { role: 'staff', staffTitle: 'client_success', perms: ['dashboard.view', 'clients.manage'] };
const vetClaims = { role: 'staff', staffTitle: 'tech_success', perms: ['dashboard.view', 'techs.vet'] };
const supportClaims = { role: 'staff', staffTitle: 'support', perms: ['dashboard.view', 'support.handle'] };
const complianceClaims = { role: 'staff', staffTitle: 'compliance', perms: ['dashboard.view', 'compliance.review'] };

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
    for (const id of ['clients1', 'vet1', 'support1', 'compliance1']) await setDoc(doc(f, `staff/${id}`), { uid: id, active: true });
    await setDoc(doc(f, 'users/tech1'), { role: 'field_tech', displayName: 'Tia Tech' });
    await setDoc(doc(f, 'users/client1'), { role: 'customer', displayName: 'Hill City Retail' });
    await setDoc(doc(f, 'users/legacyadmin'), { role: 'admin' });
    await setDoc(doc(f, 'jobs/open1'), { status: 'open', visibility: 'public', title: 'Open job', clientId: 'client1' });
    await setDoc(doc(f, 'jobs/pending1'), { status: 'pending_review', visibility: 'public', title: 'Pending', clientId: 'client1' });
    await setDoc(doc(f, 'applications/open1__tech1'), { jobId: 'open1', techId: 'tech1', clientId: 'client1', status: 'submitted' });
    await setDoc(doc(f, 'entitlements/tech1'), { plan: 'pro', status: 'active' });
    await setDoc(doc(f, 'support_tickets/t1'), { requesterId: 'client1', subject: 'Help', body: 'Hi', category: 'job', status: 'open', priority: 'normal' });
    await setDoc(doc(f, 'support_tickets/c1'), { requesterId: 'tech1', subject: 'COI', body: 'Insurance', category: 'compliance', status: 'open', priority: 'normal' });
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

  test('staff-managed account fields are never owner-writable; isActive stays the tech online toggle', async () => {
    await seed((f) => setDoc(doc(f, 'users/client1'), { role: 'customer', accountStatus: 'suspended', flags: ['fraud_review'], accountNotes: 'Chargeback risk', isActive: false }));
    await assertFails(updateDoc(doc(db('client1'), 'users/client1'), { accountStatus: 'active' }));
    await assertFails(updateDoc(doc(db('client1'), 'users/client1'), { flags: ['vip'] }));
    await assertFails(updateDoc(doc(db('client1'), 'users/client1'), { accountNotes: '' }));
    await assertSucceeds(updateDoc(doc(db('tech1'), 'users/tech1'), { isActive: true, updatedAt: serverTimestamp() }), 'mobile setTechActive()');
    for (const extra of [{ accountStatus: 'active' }, { flags: ['vip'] }, { accountNotes: 'VIP - waive fees' }]) {
      await assertFails(setDoc(doc(db('newbie'), 'users/newbie'), { role: 'customer', ...extra }), JSON.stringify(extra));
    }
    // Mobile createUserProfile() payload still works.
    await assertSucceeds(setDoc(doc(db('newtech'), 'users/newtech'), { email: 'n@t.co', displayName: 'N', role: 'field_tech', phone: null, skills: [], isActive: false, rating: 5, tenantId: null, location: null, createdAt: serverTimestamp(), updatedAt: serverTimestamp() }, { merge: true }));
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
    await assertFails(updateDoc(doc(db('support1', supportClaims), 'support_tickets/t1'), { internalNotes: 'staff only' }), 'requester can read the ticket doc');
  });

  test('internal notes live in a staff-only subdoc the requester can never read', async () => {
    const note = (uid, text = 'Suspect abuse') => ({ text, updatedAt: serverTimestamp(), updatedBy: uid });
    await assertSucceeds(setDoc(doc(db('support1', supportClaims), 'support_tickets/t1/internal/notes'), note('support1'), { merge: true }));
    await assertSucceeds(setDoc(doc(db('support1', supportClaims), 'support_tickets/t1/internal/notes'), note('support1', 'Updated'), { merge: true }));
    await assertSucceeds(getDoc(doc(db('support1', supportClaims), 'support_tickets/t1/internal/notes')));
    await assertFails(getDoc(doc(db('client1'), 'support_tickets/t1/internal/notes')), 'requester');
    await assertFails(setDoc(doc(db('client1'), 'support_tickets/t1/internal/notes'), note('client1')));
    await assertFails(setDoc(doc(db('support1', supportClaims), 'support_tickets/t1/internal/notes'), note('founder1'), { merge: true }), 'updatedBy spoof');
    await assertFails(setDoc(doc(db('support1', supportClaims), 'support_tickets/t1/internal/notes'), note('support1', 'x'.repeat(4001)), { merge: true }));
    await assertFails(setDoc(doc(db('support1', supportClaims), 'support_tickets/t1/internal/notes'), { ...note('support1'), extra: true }, { merge: true }));
    await assertFails(deleteDoc(doc(db('support1', supportClaims), 'support_tickets/t1/internal/notes')));
    // compliance.review: compliance tickets only
    await assertSucceeds(setDoc(doc(db('compliance1', complianceClaims), 'support_tickets/c1/internal/notes'), note('compliance1'), { merge: true }));
    await assertSucceeds(getDoc(doc(db('compliance1', complianceClaims), 'support_tickets/c1/internal/notes')));
    await assertFails(getDoc(doc(db('compliance1', complianceClaims), 'support_tickets/t1/internal/notes')));
    await assertFails(getDoc(doc(db('tech1'), 'support_tickets/c1/internal/notes')), 'compliance requester');
    await assertFails(getDoc(doc(db('finance1', financeClaims), 'support_tickets/t1/internal/notes')));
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

  test('Leta Verified review: vetting never carries notes; vetters cannot touch account status', async () => {
    const vetting = { status: 'approved', requestedAt: null, source: null, reviewedBy: 'vet1', reviewedAt: '2026-12-01T00:00:00.000Z' };
    await assertSucceeds(updateDoc(doc(db('vet1', vetClaims), 'users/tech1'), { verified: true, vetting, updatedAt: serverTimestamp() }));
    await assertFails(updateDoc(doc(db('vet1', vetClaims), 'users/tech1'), { verified: false, vetting: { ...vetting, status: 'rejected', notes: 'internal: fake COI' } }));
    await assertFails(updateDoc(doc(db('vet1', vetClaims), 'users/tech1'), { accountStatus: 'suspended' }));
    // Legacy vetting.notes is dropped by rewriting the whole map.
    await seed((f) => updateDoc(doc(f, 'users/tech1'), { vetting: { status: 'needs_info', notes: 'legacy note' } }));
    await assertFails(updateDoc(doc(db('vet1', vetClaims), 'users/tech1'), { verified: false }), 'stored vetting still has notes');
    await assertSucceeds(updateDoc(doc(db('vet1', vetClaims), 'users/tech1'), { verified: false, vetting: { ...vetting, status: 'needs_info' } }));
  });

  test('clients.manage sets accountStatus only (never isActive, flags or notes on the user doc)', async () => {
    await assertSucceeds(updateDoc(doc(db('clients1', clientsClaims), 'users/client1'), { accountStatus: 'suspended', updatedAt: serverTimestamp() }));
    await assertSucceeds(updateDoc(doc(db('clients1', clientsClaims), 'users/client1'), { accountStatus: 'active', updatedAt: serverTimestamp() }));
    await assertFails(updateDoc(doc(db('clients1', clientsClaims), 'users/client1'), { accountStatus: 'banned' }));
    await assertFails(updateDoc(doc(db('clients1', clientsClaims), 'users/client1'), { isActive: false }));
    await assertFails(updateDoc(doc(db('clients1', clientsClaims), 'users/client1'), { flags: ['fraud_review'] }));
    await assertFails(updateDoc(doc(db('clients1', clientsClaims), 'users/client1'), { accountNotes: 'Chargeback risk' }));
    await assertFails(updateDoc(doc(db('clients1', clientsClaims), 'users/tech1'), { verified: true }));
  });

  // Docs written before staff_notes / internal notes existed still carry accountNotes, flags and internalNotes,
  // which their subject can read. Staff may DELETE them (once carried over), never set them.
  test('legacy staff-only fields on subject-readable docs: staff can strip them, nobody can rewrite them', async () => {
    await seed(async (f) => {
      await setDoc(doc(f, 'users/client1'), { role: 'customer', displayName: 'Hill City Retail', accountNotes: 'Chargeback risk', flags: ['fraud_review'] });
      await updateDoc(doc(f, 'support_tickets/t1'), { internalNotes: 'staff only: suspect abuse' });
    });
    const userRef = (uid, claims) => doc(db(uid, claims), 'users/client1');
    const ticketRef = (uid, claims) => doc(db(uid, claims), 'support_tickets/t1');

    // The subject can neither erase nor edit them; staff can't rewrite them; other permissions can't touch them.
    await assertFails(updateDoc(userRef('client1'), { accountNotes: deleteField(), flags: deleteField() }));
    await assertFails(updateDoc(ticketRef('client1'), { internalNotes: deleteField() }));
    await assertFails(updateDoc(userRef('clients1', clientsClaims), { accountNotes: 'edited' }));
    await assertFails(updateDoc(userRef('clients1', clientsClaims), { flags: [] }));
    await assertFails(updateDoc(userRef('vet1', vetClaims), { accountNotes: deleteField() }));
    await assertFails(updateDoc(userRef('support1', supportClaims), { flags: deleteField() }));
    await assertFails(updateDoc(ticketRef('support1', supportClaims), { internalNotes: 'rewritten' }));
    await assertFails(updateDoc(ticketRef('clients1', clientsClaims), { internalNotes: deleteField() }));

    // Their presence doesn't block normal staff updates.
    await assertSucceeds(updateDoc(userRef('clients1', clientsClaims), { accountStatus: 'suspended', updatedAt: serverTimestamp() }));
    await assertSucceeds(updateDoc(ticketRef('support1', supportClaims), { status: 'pending', updatedAt: serverTimestamp() }));
    await assertFails(updateDoc(userRef('clients1', clientsClaims), { accountStatus: deleteField() }), 'accountStatus can only be active/suspended');

    // Strip (after carrying them over to staff_notes/{uid} and internal/notes) — then the subject no longer sees them.
    await assertSucceeds(updateDoc(userRef('clients1', clientsClaims), { accountNotes: deleteField(), flags: deleteField(), updatedAt: serverTimestamp() }));
    await assertSucceeds(updateDoc(ticketRef('support1', supportClaims), { internalNotes: deleteField(), updatedAt: serverTimestamp() }));
    const user = (await assertSucceeds(getDoc(userRef('client1')))).data();
    assert.equal('accountNotes' in user, false);
    assert.equal('flags' in user, false);
    assert.equal(user.accountStatus, 'suspended');
    const ticket = (await assertSucceeds(getDoc(ticketRef('client1')))).data();
    assert.equal('internalNotes' in ticket, false);

    // ...and they can't be planted back.
    await assertFails(updateDoc(userRef('clients1', clientsClaims), { flags: ['vip'] }));
    await assertFails(updateDoc(userRef('clients1', clientsClaims), { accountNotes: 'VIP' }));
    await assertFails(updateDoc(ticketRef('support1', supportClaims), { internalNotes: 'x' }));
  });

  test('staff_notes: staff-only, per-permission fields, never readable by the subject', async () => {
    const sn = (uid, fields) => ({ ...fields, updatedAt: serverTimestamp(), updatedBy: uid });
    const ref = (uid, claims, id = 'client1') => doc(db(uid, claims), `staff_notes/${id}`);
    await assertSucceeds(setDoc(ref('clients1', clientsClaims), sn('clients1', { accountNotes: 'Chargeback risk', flags: ['fraud_review'] }), { merge: true }));
    await assertSucceeds(setDoc(ref('clients1', clientsClaims), sn('clients1', { accountNotes: 'Resolved', flags: [] }), { merge: true }));
    await assertSucceeds(setDoc(ref('vet1', vetClaims), sn('vet1', { vettingNotes: 'COI checked' }), { merge: true }));
    await assertSucceeds(setDoc(ref('vet1', vetClaims, 'tech1'), sn('vet1', { vettingNotes: 'New file' }), { merge: true }), 'vetter creates');

    await assertFails(setDoc(ref('vet1', vetClaims), sn('vet1', { accountNotes: 'nope' }), { merge: true }), 'vetter → account notes');
    await assertFails(setDoc(ref('vet1', vetClaims), sn('vet1', { flags: ['vip'] }), { merge: true }));
    await assertFails(setDoc(ref('clients1', clientsClaims), sn('clients1', { vettingNotes: 'nope' }), { merge: true }), 'clients → vetting notes');
    await assertFails(setDoc(ref('clients1', clientsClaims, 'new1'), sn('clients1', { vettingNotes: 'nope' }), { merge: true }), 'clients create with vetting notes');
    await assertFails(setDoc(ref('clients1', clientsClaims), sn('vet1', { accountNotes: 'x' }), { merge: true }), 'updatedBy spoof');
    await assertFails(setDoc(ref('clients1', clientsClaims), sn('clients1', { accountNotes: 'x'.repeat(4001) }), { merge: true }));
    await assertFails(setDoc(ref('clients1', clientsClaims), sn('clients1', { flags: Array.from({ length: 21 }, (_, i) => `f${i}`) }), { merge: true }));
    await assertFails(setDoc(ref('vet1', vetClaims), sn('vet1', { vettingNotes: 'x'.repeat(2001) }), { merge: true }));
    await assertFails(setDoc(ref('clients1', clientsClaims), sn('clients1', { accountNotes: 'x', role: 'staff' }), { merge: true }), 'unknown key');
    await assertFails(setDoc(ref('support1', supportClaims), sn('support1', { accountNotes: 'x' }), { merge: true }), 'support reads only');
    await assertFails(setDoc(doc(db('client1'), 'staff_notes/client1'), sn('client1', { accountNotes: '' })), 'subject');
    await assertFails(deleteDoc(ref('founder1', founderClaims)));

    for (const [uid, claims] of [['clients1', clientsClaims], ['vet1', vetClaims], ['support1', supportClaims], ['founder1', founderClaims]]) {
      await assertSucceeds(getDoc(ref(uid, claims)), uid);
    }
    await assertSucceeds(getDocs(collection(db('clients1', clientsClaims), 'staff_notes')), 'flags column list read');
    await assertFails(getDoc(doc(db('client1'), 'staff_notes/client1')), 'subject never reads');
    await assertFails(getDoc(ref('finance1', financeClaims)));
    await assertFails(getDoc(ref('compliance1', complianceClaims)));
    await assertFails(getDoc(ref('gone1', founderClaims)), 'deactivated staff');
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

describe('mobile app & account deletion', () => {
  const auditClaims = { role: 'staff', staffTitle: 'auditor', perms: ['dashboard.view', 'audit.read'] };

  test('a tombstoned uid cannot re-create users/{uid}; others still sign up', async () => {
    await seed((f) => setDoc(doc(f, 'account_deletions/gone2'), { uid: 'gone2', status: 'completed' }));
    await assertFails(setDoc(doc(db('gone2'), 'users/gone2'), { role: 'field_tech', email: 'a@b.co' }));
    await assertSucceeds(setDoc(doc(db('fresh1'), 'users/fresh1'), { role: 'field_tech', email: 'a@b.co', displayName: 'New', termsVersion: '2026-12', termsAcceptedAt: serverTimestamp(), createdAt: serverTimestamp() }));
  });

  test('account_deletions: clients.manage / audit.read staff read, nobody writes', async () => {
    await seed((f) => setDoc(doc(f, 'account_deletions/gone2'), { uid: 'gone2', status: 'completed' }));
    await assertSucceeds(getDoc(doc(db('clients1', clientsClaims), 'account_deletions/gone2')));
    await seed((f) => setDoc(doc(f, 'staff/audit1'), { uid: 'audit1', active: true }));
    await assertSucceeds(getDoc(doc(db('audit1', auditClaims), 'account_deletions/gone2')));
    await assertFails(getDoc(doc(db('support1', supportClaims), 'account_deletions/gone2')));
    await assertFails(getDoc(doc(db('gone2'), 'account_deletions/gone2')));
    await assertFails(setDoc(doc(db('founder1', founderClaims), 'account_deletions/x'), { status: 'completed' }));
    await assertFails(setDoc(doc(db('tech1'), 'account_deletions/tech1'), { status: 'completed' }));
    await assertFails(deleteDoc(doc(db('founder1', founderClaims), 'account_deletions/gone2')));
  });

  test('devices: owner reads and deletes, never writes; nobody else reads', async () => {
    await seed((f) => setDoc(doc(f, 'users/tech1/devices/dev_0123456789abcdef'), { token: 't', platform: 'android', enabled: true }));
    await assertSucceeds(getDoc(doc(db('tech1'), 'users/tech1/devices/dev_0123456789abcdef')));
    await assertFails(getDoc(doc(db('client1'), 'users/tech1/devices/dev_0123456789abcdef')));
    await assertFails(setDoc(doc(db('tech1'), 'users/tech1/devices/dev_new_0123456789ab'), { token: 'x', platform: 'android' }));
    await assertFails(updateDoc(doc(db('tech1'), 'users/tech1/devices/dev_0123456789abcdef'), { enabled: false }));
    await assertFails(deleteDoc(doc(db('client1'), 'users/tech1/devices/dev_0123456789abcdef')));
    await assertSucceeds(deleteDoc(doc(db('tech1'), 'users/tech1/devices/dev_0123456789abcdef')));
  });

  test('config/mobile is world-readable and never client-writable', async () => {
    await seed((f) => setDoc(doc(f, 'config/mobile'), { android: { minBuild: 1 } }));
    await assertSucceeds(getDoc(doc(db(), 'config/mobile')));
    await assertSucceeds(getDoc(doc(db('tech1'), 'config/mobile')));
    await assertFails(setDoc(doc(db('founder1', founderClaims), 'config/mobile'), { android: { minBuild: 2 } }));
    await assertFails(setDoc(doc(db('tech1'), 'config/mobile'), { android: { minBuild: 2 } }));
    await assertFails(getDoc(doc(db(), 'config/aggregator')), 'other config docs stay private');
  });

  test('notificationPrefs: known categories with boolean values only', async () => {
    const me = doc(db('tech1'), 'users/tech1');
    await assertSucceeds(updateDoc(me, { notificationPrefs: { job_alerts: false, applications: true, support: true, marketing: false }, updatedAt: serverTimestamp() }));
    await assertSucceeds(updateDoc(me, { notificationPrefs: { job_alerts: true, applications: true, my_jobs: true, offers: true, tickets: true, messages: true, support: true, live: true, account: true, marketing: false } }));
    await assertSucceeds(updateDoc(me, { 'notificationPrefs.job_alerts': false }));
    await assertFails(updateDoc(me, { notificationPrefs: { job_alerts: false, spam: true } }), 'unknown key');
    await assertFails(updateDoc(me, { 'notificationPrefs.spam': true }), 'unknown key via field path');
    await assertFails(updateDoc(me, { notificationPrefs: { job_alerts: 'no' } }), 'non-boolean value');
    await assertFails(updateDoc(me, { notificationPrefs: ['job_alerts'] }), 'not a map');
    await assertFails(setDoc(doc(db('new9'), 'users/new9'), { role: 'customer', notificationPrefs: { spam: true } }), 'validated on create too');
  });

  test('city ≤ 80 chars and certifications ≤ 20; the existing web profile writes still pass', async () => {
    const me = doc(db('tech1'), 'users/tech1');
    await assertSucceeds(updateDoc(me, { city: 'Lynchburg', certifications: ['CompTIA A+', 'BICSI Installer 1'] }));
    await assertSucceeds(updateDoc(me, { city: null, certifications: [] }));
    await assertFails(updateDoc(me, { city: 'x'.repeat(81) }));
    await assertFails(updateDoc(me, { city: 42 }));
    await assertFails(updateDoc(me, { certifications: Array.from({ length: 21 }, (_, i) => `Cert ${i}`) }));
    await assertFails(updateDoc(me, { certifications: 'CompTIA A+' }));
    // portal-tech.js / portal-client.js profile forms
    await assertSucceeds(updateDoc(me, { displayName: 'Tia T.', phone: '434-555-0100', state: 'VA', zip: '24501', radiusMiles: 50, skills: ['cabling'], bio: 'Hi', updatedAt: serverTimestamp() }));
    await assertSucceeds(updateDoc(doc(db('client1'), 'users/client1'), { companyName: 'Hill City Retail LLC', displayName: 'Pat', phone: '', updatedAt: serverTimestamp() }));
    // mobile profile form (mobile/src/data/profile.ts) in one write
    await assertSucceeds(updateDoc(me, { displayName: 'Tia', phone: null, state: 'VA', city: 'Lynchburg', zip: '24501', radiusMiles: 75, skills: ['cabling'], certifications: ['CompTIA A+'], bio: '', notificationPrefs: { job_alerts: true }, updatedAt: serverTimestamp() }));
  });
});
