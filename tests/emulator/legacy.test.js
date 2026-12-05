/**
 * Legacy mobile-app backend (app/): Firestore + Storage rules for tickets, offers, Leta Live sessions and
 * escalations, the hardened legacy callables in functions/index.js (acceptOffer, createLiveSession,
 * joinLiveSession) and the Mercury webhook. Run: npm test (from tests/emulator) — starts the emulators.
 *
 * Every allowed case below mirrors a call the mobile app really makes (app/src/services/*.js), so a
 * rules change that breaks a legitimate flow fails here too.
 */
const { describe, test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { initializeTestEnvironment, assertFails, assertSucceeds } = require('@firebase/rules-unit-testing');
const {
  doc, getDoc, setDoc, updateDoc, deleteDoc, addDoc, collection, query, where, orderBy, getDocs, serverTimestamp, Timestamp,
} = require('firebase/firestore');
const { ref, uploadString, getBytes } = require('firebase/storage');

const PROJECT = 'demo-leta';
const root = path.join(__dirname, '..', '..');
const fnDir = path.join(root, 'functions');

let env;

const opsClaims = { role: 'staff', staffTitle: 'dispatcher', perms: ['dashboard.view', 'dispatch.manage'] };
const vetterClaims = { role: 'staff', staffTitle: 'tech_success', perms: ['dashboard.view', 'techs.vet'] };
const partner1Claims = { role: 'partner_dispatcher', tenantId: 'partner_partner1' };
const partner2Claims = { role: 'partner_dispatcher', tenantId: 'partner_partner2' };

const db = (uid, claims) => (uid ? env.authenticatedContext(uid, claims).firestore() : env.unauthenticatedContext().firestore());
const storage = (uid, claims) => (uid ? env.authenticatedContext(uid, claims).storage() : env.unauthenticatedContext().storage());
const seed = (fn) => env.withSecurityRulesDisabled(async (ctx) => fn(ctx.firestore(), ctx.storage()));
const png = { contentType: 'image/png' };
const jpeg = { contentType: 'image/jpeg' };
const future = () => Timestamp.fromMillis(Date.now() + 40 * 60 * 1000);
// Admin SDK writes (callable tests) take a Date — the client SDK's Timestamp class isn't accepted there.
const futureDate = () => new Date(Date.now() + 40 * 60 * 1000);
const pastDate = () => new Date(Date.now() - 60 * 1000);

/** Exactly what app/src/services/tickets.js createTicket() writes. */
const appTicket = (customerId, extra = {}) => ({
  customerId,
  assignedTechId: null,
  remoteTechId: null,
  partnerId: null,
  status: 'pending',
  title: 'Networking — 1 Main St',
  description: '',
  issueType: 'Networking',
  address: { lat: 33.749, lng: -84.388, formatted: '1 Main St, Atlanta, GA' },
  urgency: 'scheduled',
  pricing: { estimateMin: 120, estimateMax: 280, currency: 'usd' },
  payment: { status: 'unpaid' },
  photos: [],
  signatureUrl: null,
  createdAt: serverTimestamp(),
  updatedAt: serverTimestamp(),
  ...extra,
});

/** Exactly what app/src/services/partnerTickets.js createPartnerTicket() writes. */
const partnerTicket = (partnerId, dispatcherId, extra = {}) => ({
  customerId: null,
  assignedTechId: null,
  remoteTechId: null,
  partnerId,
  partnerDispatcherId: dispatcherId,
  partnerWorkOrderId: 'BAM-CRDL-88421',
  status: 'pending',
  title: 'Cradlepoint connectivity',
  description: 'POC only',
  issueType: 'partner_dispatch',
  address: { formatted: 'Macon, GA', lat: 33.75, lng: -84.39 },
  urgency: 'scheduled',
  contactPolicy: 'poc_only',
  poc: { name: 'Brad', phone: '' },
  accessNotes: 'Ask for POC: Brad',
  skillsRequired: [],
  pricing: { estimateMin: 0, estimateMax: 0, currency: 'USD' },
  payment: { status: 'partner_billed' },
  photos: [],
  channelLocked: true,
  createdAt: serverTimestamp(),
  updatedAt: serverTimestamp(),
  ...extra,
});

before(async () => {
  env = await initializeTestEnvironment({
    projectId: PROJECT,
    firestore: { rules: fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8') },
    storage: { rules: fs.readFileSync(path.join(root, 'storage.rules'), 'utf8') },
  });
});
after(() => env.cleanup());

beforeEach(async () => {
  await env.clearFirestore();
  await env.clearStorage();
  await seed(async (f, s) => {
    const created = Timestamp.fromMillis(Date.now() - 3600 * 1000);
    await setDoc(doc(f, 'staff/ops1'), { uid: 'ops1', title: 'dispatcher', active: true });
    await setDoc(doc(f, 'staff/vetter1'), { uid: 'vetter1', title: 'tech_success', active: true });
    await setDoc(doc(f, 'users/cust1'), { role: 'customer' });
    await setDoc(doc(f, 'users/cust2'), { role: 'customer' });
    await setDoc(doc(f, 'users/tech1'), { role: 'field_tech', isActive: true });
    await setDoc(doc(f, 'users/tech2'), { role: 'field_tech', isActive: true });
    await setDoc(doc(f, 'users/rt1'), { role: 'remote_tech', verified: true });
    await setDoc(doc(f, 'users/rt2'), { role: 'remote_tech', verified: true });
    await setDoc(doc(f, 'users/rtnew'), { role: 'remote_tech' }); // self-registered, never vetted
    await setDoc(doc(f, 'users/partner1'), { role: 'partner_dispatcher', tenantId: 'partner_partner1' });
    await setDoc(doc(f, 'users/partner2'), { role: 'partner_dispatcher', tenantId: 'partner_partner2' });

    // t1: customer ticket in progress with tech1.  t2: open, unassigned.  tp: partner work order with tech1.
    await setDoc(doc(f, 'tickets/t1'), {
      customerId: 'cust1', assignedTechId: 'tech1', remoteTechId: null, partnerId: null, status: 'en_route',
      title: 'POS repair', address: { formatted: '1 Main St', lat: 33.7, lng: -84.3 },
      pricing: { estimateMin: 120, estimateMax: 280, currency: 'usd' }, payment: { status: 'unpaid' }, payout: 142,
      photos: ['https://example.test/p1.jpg'], signatureUrl: null, createdAt: created,
    });
    await setDoc(doc(f, 'tickets/t2'), {
      customerId: 'cust2', assignedTechId: null, remoteTechId: null, partnerId: null, status: 'pending',
      title: 'Rack install', address: { formatted: '2 Elm St', lat: 33.8, lng: -84.2 },
      pricing: { estimateMin: 120, estimateMax: 280, currency: 'usd' }, payment: { status: 'unpaid' },
      photos: [], signatureUrl: null, createdAt: created,
    });
    await setDoc(doc(f, 'tickets/tp'), {
      customerId: null, assignedTechId: 'tech1', remoteTechId: null, partnerId: 'partner_partner1', partnerDispatcherId: 'partner1',
      status: 'on_site', title: 'Cradlepoint', payment: { status: 'partner_billed' }, photos: [], createdAt: created,
    });
    await setDoc(doc(f, 'tickets/t1/messages/m1'), { senderId: 'cust1', senderRole: 'customer', body: 'gate code 1234', createdAt: created });
    await setDoc(doc(f, 'tickets/t1/events/ev1'), { type: 'created', actorId: 'cust1', createdAt: created });

    await setDoc(doc(f, 'offers/o1'), { techId: 'tech1', ticketId: 't2', status: 'pending', payout: 150, distanceMi: 4.2, expiresAt: future(), createdAt: created });

    await setDoc(doc(f, 'live_sessions/s1'), { ticketId: 't1', fieldTechId: 'tech1', remoteTechId: 'rt1', purpose: 'overwatch', status: 'active', roomId: 's1' });
    await setDoc(doc(f, 'live_sessions/s1/signals/sig1'), { type: 'offer', sdp: { type: 'offer', sdp: 'v=0 IP4 203.0.113.7' }, createdAt: created });
    await setDoc(doc(f, 'live_sessions/pv1'), { ticketId: 'tp', fieldTechId: 'tech1', partnerId: 'partner_partner1', partnerDispatcherId: 'partner1', purpose: 'partner_voice', status: 'waiting', roomId: 'pv1' });
    await setDoc(doc(f, 'escalations/e1'), { ticketId: 't1', sessionId: 's1', fieldTechId: 'tech1', remoteTechId: null, status: 'waiting', priority: 'normal', createdAt: created });

    await uploadString(ref(s, 'tickets/t1/proof-1.jpg'), 'jpg', 'raw', jpeg);
    await uploadString(ref(s, 'tickets/tp/proof-1.jpg'), 'jpg', 'raw', jpeg);
    await uploadString(ref(s, 'signatures/t1/signature.png'), 'png', 'raw', png);
  });
});

/* ------------------------------------------------------------------ */
/* Tickets                                                            */
/* ------------------------------------------------------------------ */

describe('tickets: no access by role alone', () => {
  for (const role of ['field_tech', 'remote_tech']) {
    test(`a freshly self-registered ${role} cannot list or read tickets, threads or events`, async () => {
      const me = db('newbie');
      await assertSucceeds(setDoc(doc(me, 'users/newbie'), { role, email: 'n@x.co' }));
      await assertFails(getDocs(collection(me, 'tickets')));
      await assertFails(getDocs(query(collection(me, 'tickets'), where('status', '==', 'pending'))));
      await assertFails(getDoc(doc(me, 'tickets/t1')));
      await assertFails(getDocs(collection(me, 'tickets/t1/messages')));
      await assertFails(getDocs(collection(me, 'tickets/t1/events')));
      await assertFails(addDoc(collection(me, 'tickets/t1/messages'), { senderId: 'newbie', senderRole: role, body: 'hi, this is your tech' }));
    });
  }

  test('parties read their own tickets through the app queries', async () => {
    await assertSucceeds(getDocs(query(collection(db('cust1'), 'tickets'), where('customerId', '==', 'cust1'), orderBy('createdAt', 'desc'))));
    await assertSucceeds(getDocs(query(collection(db('tech1'), 'tickets'), where('assignedTechId', '==', 'tech1'))));
    await assertSucceeds(getDocs(query(collection(db('partner1', partner1Claims), 'tickets'), where('partnerId', '==', 'partner_partner1'), orderBy('createdAt', 'desc'))));
    await assertSucceeds(getDoc(doc(db('cust1'), 'tickets/t1')));
    await assertSucceeds(getDoc(doc(db('tech1'), 'tickets/t1')));
    await assertSucceeds(getDocs(collection(db('ops1', opsClaims), 'tickets')), 'ops dispatch board');

    await assertFails(getDocs(collection(db('cust1'), 'tickets')));
    await assertFails(getDoc(doc(db('cust2'), 'tickets/t1')));
    await assertFails(getDoc(doc(db('tech2'), 'tickets/t1')));
    await assertFails(getDocs(query(collection(db('partner2', partner2Claims), 'tickets'), where('partnerId', '==', 'partner_partner1'))));
    await assertFails(getDoc(doc(db('vetter1', vetterClaims), 'tickets/t1')), 'staff without dispatch.manage');
    await assertFails(getDoc(doc(db('ghost', opsClaims), 'tickets/t1')), 'ops claims without an active staff record');
  });

  // Users docs written under the old unrestricted rules can carry { role: 'partner_dispatcher', tenantId: null }
  // (or no tenantId at all); role/tenantId are owner-protected now, so the account can't fix it either.
  // A null/'' tenant must never match customer tickets (partnerId null) or a ticket with partnerId ''.
  test('a partner dispatcher without a real tenant gets no ticket, thread, session or media access', async () => {
    await seed(async (f) => {
      await setDoc(doc(f, 'users/legacyp'), { role: 'partner_dispatcher', tenantId: null });
      await setDoc(doc(f, 'users/legacyq'), { role: 'partner_dispatcher' });
      await setDoc(doc(f, 'users/legacyr'), { role: 'partner_dispatcher', tenantId: '' });
      await setDoc(doc(f, 'tickets/tEmpty'), { customerId: null, assignedTechId: 'tech1', partnerId: '', status: 'on_site', title: 'Odd legacy row', createdAt: Timestamp.now() });
      await setDoc(doc(f, 'live_sessions/pvCust'), { ticketId: 't1', fieldTechId: 'tech1', partnerId: null, partnerDispatcherId: null, purpose: 'partner_voice', status: 'waiting', roomId: 'pvCust' });
    });
    for (const uid of ['legacyp', 'legacyq', 'legacyr']) {
      const me = db(uid);
      await assertFails(getDocs(query(collection(me, 'tickets'), where('partnerId', '==', null))), `${uid} list customer tickets`);
      await assertFails(getDocs(query(collection(me, 'tickets'), where('partnerId', '==', ''))), `${uid} list partnerId ''`);
      await assertFails(getDoc(doc(me, 'tickets/t1')), uid);
      await assertFails(getDoc(doc(me, 'tickets/tEmpty')), uid);
      await assertFails(updateDoc(doc(me, 'tickets/t1'), { status: 'cancelled', updatedAt: serverTimestamp() }), uid);
      await assertFails(updateDoc(doc(me, 'tickets/t1'), { address: { formatted: 'attacker' } }), uid);
      await assertFails(updateDoc(doc(me, 'tickets/tEmpty'), { status: 'cancelled' }), uid);
      await assertFails(getDocs(collection(me, 'tickets/t1/messages')), uid);
      await assertFails(addDoc(collection(me, 'tickets/t1/messages'), { senderId: uid, senderRole: 'partner_dispatcher', body: 'hi' }), uid);
      await assertFails(addDoc(collection(me, 'tickets/t1/events'), { type: 'note', actorId: uid }), uid);
      await assertFails(addDoc(collection(me, 'tickets'), partnerTicket(null, uid)), `${uid} create with partnerId null`);
      await assertFails(addDoc(collection(me, 'tickets'), partnerTicket('', uid)), `${uid} create with partnerId ''`);
      await assertFails(getDoc(doc(me, 'live_sessions/pvCust')), uid);
      await assertFails(getDocs(collection(me, 'live_sessions/pvCust/signals')), uid);
      await assertFails(addDoc(collection(me, 'live_sessions/pvCust/signals'), { type: 'answer', sdp: { sdp: 'attacker' } }), uid);
    }
    // Storage reads the partner tenant from custom claims: a missing or empty tenant claim matches nothing.
    await seed((f, s) => uploadString(ref(s, 'tickets/tEmpty/proof-1.jpg'), 'jpg', 'raw', jpeg));
    for (const claims of [{ role: 'partner_dispatcher' }, { role: 'partner_dispatcher', tenantId: '' }]) {
      await assertFails(getBytes(ref(storage('legacyp', claims), 'tickets/t1/proof-1.jpg')), JSON.stringify(claims));
      await assertFails(getBytes(ref(storage('legacyp', claims), 'tickets/tEmpty/proof-1.jpg')), JSON.stringify(claims));
      await assertFails(uploadString(ref(storage('legacyp', claims), 'tickets/tEmpty/proof-2.jpg'), 'jpg', 'raw', jpeg), JSON.stringify(claims));
    }
  });
});

describe('tickets: create', () => {
  test('customer creates the app-shaped ticket (+ created event); money/ownership fields are refused', async () => {
    const me = db('cust1');
    const t = await assertSucceeds(addDoc(collection(me, 'tickets'), appTicket('cust1')));
    await assertSucceeds(addDoc(collection(me, 'tickets', t.id, 'events'), { type: 'created', actorId: 'cust1', createdAt: serverTimestamp() }));

    await assertFails(addDoc(collection(me, 'tickets'), appTicket('cust1', { payment: { status: 'paid' } })));
    await assertFails(addDoc(collection(me, 'tickets'), appTicket('cust1', { payment: { status: 'unpaid', intentId: 'pi_x' } })));
    await assertFails(addDoc(collection(me, 'tickets'), appTicket('cust1', { partnerId: 'partner_partner1' })));
    await assertFails(addDoc(collection(me, 'tickets'), appTicket('cust1', { assignedTechId: 'tech1' })));
    await assertFails(addDoc(collection(me, 'tickets'), appTicket('cust1', { remoteTechId: 'rt1' })));
    await assertFails(addDoc(collection(me, 'tickets'), appTicket('cust1', { payout: 9999 })));
    await assertFails(addDoc(collection(me, 'tickets'), appTicket('cust1', { pricing: { totalCents: 1 } })));
    await assertFails(addDoc(collection(me, 'tickets'), appTicket('cust1', { status: 'completed' })));
    await assertFails(addDoc(collection(me, 'tickets'), appTicket('cust2')), 'for another customer');
    await assertFails(addDoc(collection(db('tech1'), 'tickets'), appTicket('tech1')), 'techs do not open tickets');
  });

  test('partner dispatcher creates own-tenant work orders (+ event and system message)', async () => {
    const me = db('partner1', partner1Claims);
    const t = await assertSucceeds(addDoc(collection(me, 'tickets'), partnerTicket('partner_partner1', 'partner1')));
    await assertSucceeds(addDoc(collection(me, 'tickets', t.id, 'events'), { type: 'partner_created', actorId: 'partner1', createdAt: serverTimestamp() }));
    await assertSucceeds(addDoc(collection(me, 'tickets', t.id, 'messages'), { senderId: 'partner1', senderRole: 'partner_dispatcher', senderLabel: 'Partner', body: 'WO created', type: 'system', createdAt: serverTimestamp() }));

    await assertFails(addDoc(collection(me, 'tickets'), partnerTicket('partner_partner2', 'partner1')), 'another tenant');
    await assertFails(addDoc(collection(me, 'tickets'), partnerTicket('partner_partner1', 'partner2')), 'dispatcher spoof');
    await assertFails(addDoc(collection(me, 'tickets'), partnerTicket('partner_partner1', 'partner1', { payment: { status: 'paid' } })));
    await assertFails(addDoc(collection(me, 'tickets'), partnerTicket('partner_partner1', 'partner1', { customerId: 'cust1' })));
  });
});

describe('tickets: updates are field-limited per party', () => {
  test('customer cannot mark paid, reprice, re-own or assign', async () => {
    const me = db('cust1');
    await assertFails(updateDoc(doc(me, 'tickets/t1'), { 'payment.status': 'paid' }));
    await assertFails(updateDoc(doc(me, 'tickets/t1'), { pricing: { totalCents: 1 } }));
    await assertFails(updateDoc(doc(me, 'tickets/t1'), { payout: 1 }));
    await assertFails(updateDoc(doc(me, 'tickets/t1'), { customerId: 'cust2' }));
    await assertFails(updateDoc(doc(me, 'tickets/t1'), { assignedTechId: 'tech2' }));
    await assertFails(updateDoc(doc(me, 'tickets/t1'), { status: 'completed' }));
    await assertSucceeds(updateDoc(doc(me, 'tickets/t1'), { description: 'Also the receipt printer', updatedAt: serverTimestamp() }));
  });

  test('customer cancels before work starts and rates a completed job once', async () => {
    await assertSucceeds(updateDoc(doc(db('cust2'), 'tickets/t2'), { status: 'cancelled', cancelReason: 'Fixed it myself', updatedAt: serverTimestamp() }));
    await seed((f) => updateDoc(doc(f, 'tickets/t1'), { status: 'completed' }));
    await assertFails(updateDoc(doc(db('cust1'), 'tickets/t1'), { status: 'cancelled' }), 'already completed');
    await assertFails(updateDoc(doc(db('cust1'), 'tickets/t1'), { rating: 9 }));
    await assertSucceeds(updateDoc(doc(db('cust1'), 'tickets/t1'), { rating: 5, review: 'Fast and tidy', ratedAt: serverTimestamp() }));
    await assertFails(updateDoc(doc(db('cust1'), 'tickets/t1'), { rating: 1 }), 'rating is write-once');
  });

  test('assigned tech progresses the job, adds photos and records the signature once', async () => {
    const me = db('tech1');
    await assertSucceeds(updateDoc(doc(me, 'tickets/t1'), { status: 'on_site', updatedAt: serverTimestamp() }));
    await assertSucceeds(updateDoc(doc(me, 'tickets/t1'), { photos: ['https://example.test/p1.jpg', 'https://example.test/p2.jpg'], updatedAt: serverTimestamp() }));
    await assertFails(updateDoc(doc(me, 'tickets/t1'), { photos: ['https://example.test/other.jpg'] }), 'photos are append-only');
    await assertFails(updateDoc(doc(me, 'tickets/t1'), { payout: 9999 }));
    await assertFails(updateDoc(doc(me, 'tickets/t1'), { 'payment.status': 'paid' }));
    await assertFails(updateDoc(doc(me, 'tickets/t1'), { customerId: 'tech1' }));
    await assertFails(updateDoc(doc(me, 'tickets/t1'), { assignedTechId: 'tech2' }));
    await assertFails(updateDoc(doc(me, 'tickets/t1'), { remoteTechId: 'tech1' }));
    await assertFails(updateDoc(doc(me, 'tickets/t1'), { status: 'cancelled' }));
    // setTicketSignature()
    await assertSucceeds(updateDoc(doc(me, 'tickets/t1'), { signatureUrl: 'https://example.test/sig.png', status: 'completed', updatedAt: serverTimestamp() }));
    await assertFails(updateDoc(doc(me, 'tickets/t1'), { signatureUrl: 'https://example.test/forged.png' }), 'signature is write-once');
    await assertFails(updateDoc(doc(me, 'tickets/t1'), { status: 'en_route' }), 'no reopening a completed job');
    await assertFails(updateDoc(doc(db('tech2'), 'tickets/t2'), { status: 'assigned' }), 'unassigned tech');
  });

  test('partner dispatcher approves close-out on own tenant only', async () => {
    const me = db('partner1', partner1Claims);
    await assertSucceeds(updateDoc(doc(me, 'tickets/tp'), { status: 'completed', partnerApprovedAt: serverTimestamp(), partnerApprovedBy: 'partner1', updatedAt: serverTimestamp() }));
    await assertFails(updateDoc(doc(me, 'tickets/tp'), { partnerApprovedBy: 'someone_else' }));
    await assertFails(updateDoc(doc(me, 'tickets/tp'), { 'payment.status': 'paid' }));
    await assertFails(updateDoc(doc(me, 'tickets/tp'), { assignedTechId: 'tech2' }));
    await assertFails(updateDoc(doc(me, 'tickets/tp'), { partnerId: 'partner_partner2' }));
    await assertFails(updateDoc(doc(db('partner2', partner2Claims), 'tickets/tp'), { status: 'cancelled' }));
  });

  test('ops staff keep full write access', async () => {
    await assertSucceeds(updateDoc(doc(db('ops1', opsClaims), 'tickets/t2'), { assignedTechId: 'tech2', status: 'assigned' }));
  });
});

describe('tickets: events and messages', () => {
  test('parties post as themselves; outsiders and spoofed senders are refused', async () => {
    await assertSucceeds(addDoc(collection(db('cust1'), 'tickets/t1/messages'), { senderId: 'cust1', senderRole: 'customer', body: 'Side door', createdAt: serverTimestamp() }));
    await assertSucceeds(addDoc(collection(db('tech1'), 'tickets/t1/messages'), { senderId: 'tech1', senderRole: 'field_tech', body: 'ETA 10', createdAt: serverTimestamp() }));
    await assertSucceeds(addDoc(collection(db('tech1'), 'tickets/t1/events'), { type: 'message_sent', actorId: 'tech1', payload: { messageType: 'text' }, createdAt: serverTimestamp() }));
    await assertSucceeds(getDocs(query(collection(db('tech1'), 'tickets/t1/messages'), orderBy('createdAt', 'asc'))));

    await assertFails(addDoc(collection(db('tech1'), 'tickets/t1/messages'), { senderId: 'cust1', senderRole: 'customer', body: 'spoof' }));
    await assertFails(addDoc(collection(db('tech1'), 'tickets/t1/events'), { type: 'created', actorId: 'cust1' }));
    await assertFails(addDoc(collection(db('tech2'), 'tickets/t1/messages'), { senderId: 'tech2', body: 'hi' }));
    await assertFails(updateDoc(doc(db('cust1'), 'tickets/t1/messages/m1'), { body: 'edited' }));
    await assertFails(deleteDoc(doc(db('cust1'), 'tickets/t1/events/ev1')));
  });
});

/* ------------------------------------------------------------------ */
/* Offers, Leta Live, escalations                                     */
/* ------------------------------------------------------------------ */

describe('offers', () => {
  test('clients cannot forge or rewrite offers; techs read and decline only their own', async () => {
    const forged = { techId: 'tech2', ticketId: 't2', status: 'pending', payout: 99999, expiresAt: future(), createdAt: serverTimestamp() };
    await assertFails(addDoc(collection(db('tech2'), 'offers'), forged), 'self-issued offer');
    await assertFails(addDoc(collection(db('cust2'), 'offers'), { ...forged, payout: 150 }), 'customer createOffersForTicket (inherently insecure, stays denied)');
    await assertFails(updateDoc(doc(db('tech1'), 'offers/o1'), { payout: 99999 }));
    await assertFails(updateDoc(doc(db('tech1'), 'offers/o1'), { ticketId: 't1' }));
    await assertFails(updateDoc(doc(db('tech1'), 'offers/o1'), { status: 'accepted' }), 'acceptance is server-side');

    await assertSucceeds(getDocs(query(collection(db('tech1'), 'offers'), where('techId', '==', 'tech1'), where('status', '==', 'pending'), orderBy('createdAt', 'desc'))));
    await assertFails(getDocs(query(collection(db('tech2'), 'offers'), where('techId', '==', 'tech1'))));
    await assertFails(getDocs(collection(db('tech2'), 'offers')));
    await assertFails(getDoc(doc(db('cust2'), 'offers/o1')));

    await assertSucceeds(updateDoc(doc(db('tech1'), 'offers/o1'), { status: 'declined', declinedAt: serverTimestamp() }));
    await assertSucceeds(addDoc(collection(db('ops1', opsClaims), 'offers'), { ...forged, payout: 150 }), 'ops dispatch');
  });
});

describe('Leta Live sessions and signaling', () => {
  test('only participants read sessions or read/append signals; clients never create sessions', async () => {
    await assertFails(getDocs(collection(db('cust2'), 'live_sessions')));
    await assertFails(getDoc(doc(db('cust2'), 'live_sessions/s1')));
    await assertFails(getDocs(collection(db('cust2'), 'live_sessions/s1/signals')));
    await assertFails(addDoc(collection(db('cust2'), 'live_sessions/s1/signals'), { type: 'answer', sdp: { sdp: 'attacker' } }));
    await assertFails(getDocs(collection(db('rtnew'), 'live_sessions/s1/signals')), 'unclaimed remote tech');
    await assertFails(setDoc(doc(db('tech1'), 'live_sessions/fake'), { fieldTechId: 'tech1', remoteTechId: 'rtnew', status: 'active' }));

    for (const uid of ['tech1', 'rt1']) {
      await assertSucceeds(getDoc(doc(db(uid), 'live_sessions/s1')));
      await assertSucceeds(getDocs(query(collection(db(uid), 'live_sessions/s1/signals'), orderBy('createdAt', 'asc'))));
      await assertSucceeds(addDoc(collection(db(uid), 'live_sessions/s1/signals'), { type: 'ice', candidate: { candidate: 'c' }, createdAt: serverTimestamp() }));
    }
    await assertSucceeds(getDocs(collection(db('partner1', partner1Claims), 'live_sessions/pv1/signals')), 'partner voice participant');
    await assertFails(getDocs(collection(db('partner2', partner2Claims), 'live_sessions/pv1/signals')));
    await assertFails(updateDoc(doc(db('tech1'), 'live_sessions/s1/signals/sig1'), { sdp: { sdp: 'tampered' } }), 'signals are append-only');
    await assertFails(deleteDoc(doc(db('rt1'), 'live_sessions/s1/signals/sig1')));
    await assertFails(updateDoc(doc(db('tech1'), 'live_sessions/s1'), { remoteTechId: 'rtnew' }));
    await assertSucceeds(updateDoc(doc(db('tech1'), 'live_sessions/s1'), { status: 'ended', endedAt: serverTimestamp() }));
  });
});

describe('escalations', () => {
  test('the waiting queue is for verified remote experts; nobody creates or claims rows client-side', async () => {
    const queue = (uid) => query(collection(db(uid), 'escalations'), where('status', '==', 'waiting'), orderBy('createdAt', 'asc'));
    await assertSucceeds(getDocs(queue('rt1')));
    await assertFails(getDocs(queue('rtnew')), 'unverified remote tech');
    await assertFails(getDocs(queue('cust1')));
    await assertFails(getDocs(collection(db('rt1'), 'escalations')), 'verified experts only see the waiting queue');
    await assertFails(addDoc(collection(db('tech1'), 'escalations'), { ticketId: 't1', status: 'waiting' }));
    await assertFails(updateDoc(doc(db('rt1'), 'escalations/e1'), { remoteTechId: 'rt1', status: 'active' }));
    await assertFails(updateDoc(doc(db('rtnew'), 'escalations/e1'), { status: 'closed', fieldTechId: 'rtnew' }));
  });
});

/* ------------------------------------------------------------------ */
/* Storage: ticket media and signatures                               */
/* ------------------------------------------------------------------ */

describe('storage: ticket media and signatures', () => {
  test('only ticket parties read ticket photos and signatures', async () => {
    await assertSucceeds(getBytes(ref(storage('cust1'), 'tickets/t1/proof-1.jpg')));
    await assertSucceeds(getBytes(ref(storage('tech1'), 'tickets/t1/proof-1.jpg')));
    await assertSucceeds(getBytes(ref(storage('cust1'), 'signatures/t1/signature.png')));
    await assertSucceeds(getBytes(ref(storage('partner1', partner1Claims), 'tickets/tp/proof-1.jpg')));
    await assertSucceeds(getBytes(ref(storage('ops1', opsClaims), 'signatures/t1/signature.png')));

    await assertFails(getBytes(ref(storage('rando'), 'tickets/t1/proof-1.jpg')));
    await assertFails(getBytes(ref(storage('rando'), 'signatures/t1/signature.png')));
    await assertFails(getBytes(ref(storage('tech2'), 'tickets/t1/proof-1.jpg')));
    await assertFails(getBytes(ref(storage('partner2', partner2Claims), 'tickets/tp/proof-1.jpg')));
    await assertFails(getBytes(ref(storage('vetter1', vetterClaims), 'tickets/t1/proof-1.jpg')), 'staff without dispatch.manage');
    await assertFails(getBytes(ref(storage(), 'tickets/t1/proof-1.jpg')));
    await assertFails(getBytes(ref(storage('rando'), 'tickets/nope/proof-1.jpg')), 'no such ticket');
  });

  test('parties upload new proof photos; nothing can be overwritten; signatures are write-once', async () => {
    // uploadTicketPhoto(): tickets/{id}/proof-<ts>.jpg
    await assertSucceeds(uploadString(ref(storage('tech1'), 'tickets/t1/proof-2.jpg'), 'jpg', 'raw', jpeg));
    await assertFails(uploadString(ref(storage('tech1'), 'tickets/t1/proof-1.jpg'), 'swapped', 'raw', jpeg), 'no overwrite');
    await assertFails(uploadString(ref(storage('rando'), 'tickets/t1/proof-3.jpg'), 'jpg', 'raw', jpeg));
    await assertFails(uploadString(ref(storage('rando'), 'tickets/whatever/big.jpg'), 'jpg', 'raw', jpeg));
    await assertFails(uploadString(ref(storage('tech1'), 'tickets/t1/run.sh'), '#!/bin/sh', 'raw', { contentType: 'text/x-sh' }));

    // uploadSignaturePng(): signatures/{id}/signature.png by the assigned tech, once.
    await assertSucceeds(uploadString(ref(storage('tech1'), 'signatures/tp/signature.png'), 'png', 'raw', png));
    await assertFails(uploadString(ref(storage('tech1'), 'signatures/tp/signature.png'), 'forged', 'raw', png), 'write-once');
    await assertFails(uploadString(ref(storage('cust1'), 'signatures/t1/signature.png'), 'forged', 'raw', png), 'write-once');
    await assertFails(uploadString(ref(storage('rando'), 'signatures/t2/signature.png'), 'forged', 'raw', png));
    await assertFails(uploadString(ref(storage('partner1', partner1Claims), 'signatures/tp/other.png'), 'png', 'raw', png), 'partners do not capture signatures');
  });
});

/* ------------------------------------------------------------------ */
/* Legacy callables (functions/index.js) against the emulator         */
/* ------------------------------------------------------------------ */

describe('legacy callables', () => {
  let fns;
  let adb;
  const call = (fn, uid, token, data) => fns[fn].run({ auth: uid ? { uid, token: { uid, ...token } } : undefined, data });
  const rejectsWith = (re) => (err) => { assert.match(String(err.code), re); return true; };

  before(() => {
    assert.ok(process.env.FIRESTORE_EMULATOR_HOST, 'run via firebase emulators:exec');
    process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || PROJECT;
    fns = require(path.join(fnDir, 'index.js'));
    adb = require(path.join(fnDir, 'node_modules', 'firebase-admin')).firestore();
  });

  test('acceptOffer: transactionally assigns the ticket and expires sibling offers', async () => {
    await adb.doc('offers/o2').set({ techId: 'tech2', ticketId: 't2', status: 'pending', payout: 120, expiresAt: futureDate() });
    const res = await call('acceptOffer', 'tech1', { role: 'field_tech' }, { offerId: 'o1' });
    assert.deepEqual(res, { ticketId: 't2', status: 'assigned' });
    const t2 = (await adb.doc('tickets/t2').get()).data();
    assert.equal(t2.assignedTechId, 'tech1');
    assert.equal(t2.status, 'assigned');
    assert.equal(t2.payout, 150);
    assert.equal((await adb.doc('offers/o1').get()).data().status, 'accepted');
    assert.equal((await adb.doc('offers/o2').get()).data().status, 'expired');
    await assert.rejects(call('acceptOffer', 'tech1', { role: 'field_tech' }, { offerId: 'o1' }), rejectsWith(/failed-precondition/), 'replay');
    await assert.rejects(call('acceptOffer', 'tech2', { role: 'field_tech' }, { offerId: 'o2' }), rejectsWith(/failed-precondition/), 'sibling expired');
  });

  test('acceptOffer: refuses foreign, expired, non-tech and already-assigned offers', async () => {
    await adb.doc('offers/oExpired').set({ techId: 'tech1', ticketId: 't2', status: 'pending', payout: 150, expiresAt: pastDate() });
    await adb.doc('offers/oNoExpiry').set({ techId: 'tech1', ticketId: 't2', status: 'pending', payout: 150 });
    await adb.doc('offers/oAssigned').set({ techId: 'tech1', ticketId: 't1', status: 'pending', payout: 150, expiresAt: futureDate() });
    await adb.doc('offers/oCustomer').set({ techId: 'cust1', ticketId: 't2', status: 'pending', payout: 99999, expiresAt: futureDate() });

    await assert.rejects(call('acceptOffer', 'tech2', { role: 'field_tech' }, { offerId: 'o1' }), rejectsWith(/permission-denied/));
    await assert.rejects(call('acceptOffer', 'tech1', { role: 'field_tech' }, { offerId: 'oExpired' }), rejectsWith(/failed-precondition/));
    await assert.rejects(call('acceptOffer', 'tech1', { role: 'field_tech' }, { offerId: 'oNoExpiry' }), rejectsWith(/failed-precondition/));
    await assert.rejects(call('acceptOffer', 'tech1', { role: 'field_tech' }, { offerId: 'oAssigned' }), rejectsWith(/failed-precondition/));
    await assert.rejects(call('acceptOffer', 'cust1', { role: 'customer' }, { offerId: 'oCustomer' }), rejectsWith(/permission-denied/));
    await assert.rejects(call('acceptOffer', 'tech1', { role: 'field_tech' }, { offerId: '../users/tech1' }), rejectsWith(/invalid-argument/));
    await assert.rejects(call('acceptOffer', null, {}, { offerId: 'o1' }), rejectsWith(/unauthenticated/));
    const t2 = (await adb.doc('tickets/t2').get()).data();
    assert.equal(t2.assignedTechId, null);
  });

  test('createLiveSession: no self-serve remote attach; assigned tech or active ops staff only', async () => {
    await assert.rejects(call('createLiveSession', 'rtnew', { role: 'remote_tech' }, { ticketId: 't2' }), rejectsWith(/permission-denied/));
    await assert.rejects(call('createLiveSession', 'rt1', { role: 'remote_tech' }, { ticketId: 't1' }), rejectsWith(/permission-denied/), 'even verified experts are attached only via join');
    await assert.rejects(call('createLiveSession', 'ghost', opsClaims, { ticketId: 't1' }), rejectsWith(/permission-denied/), 'ops claims without a staff record');
    await assert.rejects(call('createLiveSession', 'cust1', { role: 'customer' }, { ticketId: 't1' }), rejectsWith(/permission-denied/));
    assert.equal((await adb.doc('tickets/t2').get()).data().remoteTechId, null);

    const res = await call('createLiveSession', 'tech1', { role: 'field_tech' }, { ticketId: 't1' });
    const session = (await adb.doc(`live_sessions/${res.sessionId}`).get()).data();
    assert.equal(session.remoteTechId, null);
    assert.equal(session.fieldTechId, 'tech1');
    assert.equal(session.status, 'waiting');
    assert.equal(session.escalationId, res.escalationId);
    const t1 = (await adb.doc('tickets/t1').get()).data();
    assert.equal(t1.status, 'escalated');
    assert.equal(t1.remoteTechId, null);
    assert.equal(t1.activeSessionId, res.sessionId);
    assert.equal((await adb.doc(`escalations/${res.escalationId}`).get()).data().status, 'waiting');

    await assertSucceeds(call('createLiveSession', 'ops1', opsClaims, { ticketId: 'tp' }));
  });

  test('joinLiveSession: verified experts claim a waiting session once; then get ticket + signal access', async () => {
    const { sessionId, escalationId } = await call('createLiveSession', 'tech1', { role: 'field_tech' }, { ticketId: 't1' });

    await assert.rejects(call('joinLiveSession', 'rtnew', { role: 'remote_tech' }, { sessionId }), rejectsWith(/permission-denied/), 'not Leta Verified');
    await assert.rejects(call('joinLiveSession', 'tech2', { role: 'field_tech' }, { sessionId }), rejectsWith(/permission-denied/));
    await assert.rejects(call('joinLiveSession', 'rt1', { role: 'remote_tech' }, { sessionId: 'pv1' }), rejectsWith(/failed-precondition/), 'partner voice call');

    const res = await call('joinLiveSession', 'rt1', { role: 'remote_tech' }, { sessionId });
    assert.equal(res.roomId, sessionId);
    const session = (await adb.doc(`live_sessions/${sessionId}`).get()).data();
    assert.equal(session.remoteTechId, 'rt1');
    assert.equal(session.status, 'active');
    assert.equal((await adb.doc('tickets/t1').get()).data().remoteTechId, 'rt1');
    const esc = (await adb.doc(`escalations/${escalationId}`).get()).data();
    assert.equal(esc.remoteTechId, 'rt1');
    assert.equal(esc.status, 'active');

    await assertSucceeds(call('joinLiveSession', 'rt1', { role: 'remote_tech' }, { sessionId }), 're-join is idempotent');
    await assert.rejects(call('joinLiveSession', 'rt2', { role: 'remote_tech' }, { sessionId }), rejectsWith(/failed-precondition/), 'already claimed');

    // The attached expert can follow the call and the ticket, but never take it over.
    await assertSucceeds(getDocs(collection(db('rt1'), `live_sessions/${sessionId}/signals`)));
    await assertSucceeds(getDoc(doc(db('rt1'), 'tickets/t1')));
    await assertSucceeds(updateDoc(doc(db('rt1'), 'tickets/t1'), { status: 'in_progress', updatedAt: serverTimestamp() }));
    await assertFails(updateDoc(doc(db('rt1'), 'tickets/t1'), { customerId: 'rt1' }));
    await assertFails(updateDoc(doc(db('rt1'), 'tickets/t1'), { status: 'cancelled' }));
    await assertFails(getDocs(collection(db('rt2'), `live_sessions/${sessionId}/signals`)));
  });

  test('joinLiveSession: pre-escalationId sessions find their escalation by sessionId; closed tickets refuse', async () => {
    await adb.doc('live_sessions/legacyS').set({ ticketId: 't1', fieldTechId: 'tech1', remoteTechId: null, status: 'waiting', roomId: 'legacyS' });
    await adb.doc('escalations/eLegacy').set({ ticketId: 't1', sessionId: 'legacyS', fieldTechId: 'tech1', status: 'waiting', createdAt: new Date() });
    await call('joinLiveSession', 'rt1', { role: 'remote_tech' }, { sessionId: 'legacyS' });
    const esc = (await adb.doc('escalations/eLegacy').get()).data();
    assert.equal(esc.remoteTechId, 'rt1');
    assert.equal(esc.status, 'active');

    await adb.doc('live_sessions/closedS').set({ ticketId: 't2', fieldTechId: null, remoteTechId: null, status: 'waiting', roomId: 'closedS' });
    await adb.doc('tickets/t2').update({ status: 'cancelled' });
    await assert.rejects(call('joinLiveSession', 'rt2', { role: 'remote_tech' }, { sessionId: 'closedS' }), rejectsWith(/failed-precondition/));
    await assert.rejects(call('createLiveSession', 'ops1', opsClaims, { ticketId: 't2' }), rejectsWith(/failed-precondition/));
  });

  test('joinTicketChannelCall cannot be used to hijack an overwatch session', async () => {
    const { sessionId } = await call('createLiveSession', 'tech1', { role: 'field_tech' }, { ticketId: 't1' });
    await assert.rejects(call('joinTicketChannelCall', 'tech1', { role: 'field_tech' }, { sessionId }), rejectsWith(/failed-precondition/));
    await assertSucceeds(call('joinTicketChannelCall', 'partner1', partner1Claims, { sessionId: 'pv1' }));
  });

  test('joinTicketChannelCall: a partner token without a tenant cannot claim a call on a customer ticket', async () => {
    // The assigned tech on customer ticket t1 opens a partner_voice call → session.partnerId is null.
    const { sessionId } = await call('createTicketChannelCall', 'tech1', { role: 'field_tech' }, { ticketId: 't1' });
    assert.equal((await adb.doc(`live_sessions/${sessionId}`).get()).data().partnerId, null);
    for (const token of [{ role: 'partner_dispatcher' }, { role: 'partner_dispatcher', tenantId: null }, { role: 'partner_dispatcher', tenantId: '' }]) {
      await assert.rejects(call('joinTicketChannelCall', 'legacyp', token, { sessionId }), rejectsWith(/permission-denied/), JSON.stringify(token));
    }
    await assert.rejects(call('joinTicketChannelCall', 'partner2', partner2Claims, { sessionId: 'pv1' }), rejectsWith(/permission-denied/), 'other tenant');
    const session = (await adb.doc(`live_sessions/${sessionId}`).get()).data();
    assert.equal(session.partnerDispatcherId, null);
    assert.equal(session.status, 'waiting');
  });

  test('malformed ids are invalid-argument; suspended callers cannot open Live sessions or calls', async () => {
    await assert.rejects(call('createTicketChannelCall', 'tech1', { role: 'field_tech' }, { ticketId: '../users/tech1' }), rejectsWith(/invalid-argument/));
    await assert.rejects(call('joinTicketChannelCall', 'tech1', { role: 'field_tech' }, { sessionId: 'a/b' }), rejectsWith(/invalid-argument/));
    await assert.rejects(call('joinTicketChannelCall', 'tech1', { role: 'field_tech' }, {}), rejectsWith(/invalid-argument/));
    const sessions = async () => (await adb.collection('live_sessions').where('ticketId', '==', 't1').get()).size;
    const before = await sessions();
    await adb.doc('users/tech1').set({ accountStatus: 'suspended' }, { merge: true });
    await assert.rejects(call('createLiveSession', 'tech1', { role: 'field_tech' }, { ticketId: 't1' }), rejectsWith(/permission-denied/));
    await assert.rejects(call('createTicketChannelCall', 'tech1', { role: 'field_tech' }, { ticketId: 't1' }), rejectsWith(/permission-denied/));
    assert.equal(await sessions(), before, 'no session was created');
  });

  test('letaAgentChat: an empty or oversized message is invalid-argument, not internal', async () => {
    const saved = { e: process.env.LETA_AGENT_ENABLED, u: process.env.OPENCLAW_URL, t: process.env.OPENCLAW_GATEWAY_TOKEN };
    Object.assign(process.env, { LETA_AGENT_ENABLED: 'true', OPENCLAW_URL: 'http://127.0.0.1:9', OPENCLAW_GATEWAY_TOKEN: 'test-only' });
    try {
      await assert.rejects(call('letaAgentChat', null, {}, { message: '   ' }), rejectsWith(/invalid-argument/));
      await assert.rejects(call('letaAgentChat', null, {}, { message: 'x'.repeat(100000) }), rejectsWith(/invalid-argument/));
    } finally {
      for (const [k, v] of [['LETA_AGENT_ENABLED', saved.e], ['OPENCLAW_URL', saved.u], ['OPENCLAW_GATEWAY_TOKEN', saved.t]]) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });
});

/* ------------------------------------------------------------------ */
/* Mercury webhook                                                    */
/* ------------------------------------------------------------------ */

describe('Mercury webhook', () => {
  const SECRET = 'whsec_test_only';
  const hmac = (payload) => crypto.createHmac('sha256', SECRET).update(payload).digest('hex');
  let server;
  let url;
  let adb;
  let mercury;

  before(async () => {
    process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || PROJECT;
    const fns = require(path.join(fnDir, 'index.js'));
    adb = require(path.join(fnDir, 'node_modules', 'firebase-admin')).firestore();
    mercury = require(path.join(fnDir, 'lib', 'mercuryClient.js'));
    server = http.createServer((req, res) => fns.api(req, res));
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${server.address().port}/webhooks/mercury`;
  });
  after(async () => {
    delete process.env.MERCURY_WEBHOOK_SECRET;
    await new Promise((resolve) => server.close(resolve));
  });

  const post = (body, headers = {}) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body });

  test('validator fails closed and accepts only correct HMACs over the raw bytes', () => {
    const body = Buffer.from('{"id":"evt_1","type":"transaction.created"}');
    const now = Date.now();
    const t = String(Math.floor(now / 1000));
    assert.equal(mercury.validateMercuryWebhook({ 'mercury-signature': hmac(body) }, body, { secret: '' }), false, 'no secret');
    assert.equal(mercury.validateMercuryWebhook({}, body, { secret: SECRET }), false, 'no header');
    assert.equal(mercury.validateMercuryWebhook({ 'mercury-signature': 'bogus' }, body, { secret: SECRET }), false);
    assert.equal(mercury.validateMercuryWebhook({ 'mercury-signature': hmac(body) }, body, { secret: SECRET }), true, 'bare hex');
    assert.equal(mercury.validateMercuryWebhook({ 'mercury-signature': hmac(body) }, Buffer.from(`${body} `), { secret: SECRET }), false, 'body changed');
    assert.equal(mercury.validateMercuryWebhook({ 'mercury-signature': hmac(body) }, { id: 'evt_1' }, { secret: SECRET }), false, 'parsed JSON is not the raw body');
    const v1 = hmac(Buffer.concat([Buffer.from(`${t}.`), body]));
    assert.equal(mercury.validateMercuryWebhook({ 'mercury-signature': `t=${t},v1=${v1}` }, body, { secret: SECRET, nowMs: now }), true, 't=,v1= scheme');
    assert.equal(mercury.validateMercuryWebhook({ 'mercury-signature': `t=${t},v1=${v1}` }, body, { secret: SECRET, nowMs: now + 10 * 60 * 1000 }), false, 'stale timestamp');
    assert.equal(mercury.validateMercuryWebhook({ 'mercury-signature': `t=${t},v1=${hmac(body)}` }, body, { secret: SECRET, nowMs: now }), false, 'timestamp not signed');
  });

  test('route: 503 without a secret, 401 without a valid signature, 400 on a bad id', async () => {
    delete process.env.MERCURY_WEBHOOK_SECRET;
    const body = JSON.stringify({ id: 'evt_real_123', type: 'transaction.created', amount: 12.5 });
    assert.equal((await post(body, { 'mercury-signature': hmac(body) })).status, 503);

    process.env.MERCURY_WEBHOOK_SECRET = SECRET;
    assert.equal((await post(body)).status, 401);
    assert.equal((await post(body, { 'mercury-signature': 'bogus' })).status, 401);
    assert.equal((await post(body, { 'mercury-signature': hmac(`${body} `) })).status, 401);

    for (const id of ['a/b/c', '', 123]) {
      const bad = JSON.stringify({ id, type: 'transaction.created' });
      assert.equal((await post(bad, { 'mercury-signature': hmac(bad) })).status, 400, `id ${JSON.stringify(id)}`);
    }
    assert.equal((await adb.collection('mercury_webhooks').get()).size, 0);
  });

  test('route: stores a signed event once; a replay never overwrites it', async () => {
    process.env.MERCURY_WEBHOOK_SECRET = SECRET;
    const body = JSON.stringify({ id: 'evt_real_123', type: 'transaction.created', amount: 12.5 });
    const first = await post(body, { 'mercury-signature': hmac(body) });
    assert.equal(first.status, 200);
    assert.equal((await adb.doc('mercury_webhooks/evt_real_123').get()).data().amount, 12.5);

    const forged = JSON.stringify({ id: 'evt_real_123', type: 'transaction.created', amount: 999999 });
    const replay = await post(forged, { 'mercury-signature': hmac(forged) });
    assert.equal(replay.status, 200);
    assert.equal((await replay.json()).duplicate, true);
    assert.equal((await adb.doc('mercury_webhooks/evt_real_123').get()).data().amount, 12.5);
  });
});
