/**
 * End-to-end through the deployed function wiring in functions/index.js (callable options, triggers).
 * Runs only when the Functions emulator is part of the emulator set, e.g.
 *   firebase emulators:exec --only firestore,auth,storage,functions --project demo-leta "node --test functions-e2e.test.js"
 * and skips otherwise (the default `npm test` starts firestore, auth and storage only).
 * No device is registered for the trigger test, so nothing is ever sent to FCM.
 */
const { describe, test, before } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const PROJECT = 'demo-leta';
const REGION = 'us-east1';
const fnDir = path.join(__dirname, '..', '..', 'functions');
const admin = require(path.join(fnDir, 'node_modules', 'firebase-admin'));

let fnHost = null;
let db;

async function discover() {
  const hub = process.env.FIREBASE_EMULATOR_HUB;
  if (!hub) return null;
  try {
    const res = await fetch(`http://${hub}/emulators`);
    const list = await res.json();
    return list.functions ? `${list.functions.host}:${list.functions.port}` : null;
  } catch {
    return null;
  }
}

async function signUp(email) {
  const res = await fetch(`http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo-key`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: 'secret-pass-1', returnSecureToken: true }),
  });
  assert.ok(res.ok, 'sign up');
  return res.json();
}

async function call(name, data, idToken) {
  const res = await fetch(`http://${fnHost}/${PROJECT}/${REGION}/${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(idToken ? { authorization: `Bearer ${idToken}` } : {}) },
    body: JSON.stringify({ data }),
  });
  return res.json();
}

async function waitFor(fn, { timeout = 20_000, every = 250 } = {}) {
  const end = Date.now() + timeout;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) return null;
    await new Promise((r) => setTimeout(r, every));
  }
}

before(async () => {
  fnHost = await discover();
  if (!fnHost) return;
  if (!admin.apps.length) admin.initializeApp({ projectId: PROJECT });
  db = admin.firestore();
});

describe('functions emulator e2e', () => {
  test('deleteMyAccount, registerDevice and unregisterDevice over the callable protocol', async (t) => {
    if (!fnHost) return t.skip('functions emulator not running');
    const user = await signUp(`e2e-${Date.now()}@example.com`);
    await db.doc(`users/${user.localId}`).set({ role: 'field_tech', displayName: 'E2E Tech' });

    const anon = await call('deleteMyAccount', { confirm: 'DELETE', source: 'web' });
    assert.equal(anon.error?.status, 'UNAUTHENTICATED');
    const bad = await call('deleteMyAccount', { confirm: 'nope', source: 'web' }, user.idToken);
    assert.equal(bad.error?.status, 'INVALID_ARGUMENT');

    const dev = await call('registerDevice', { deviceId: 'e2e_device_0123456789', provider: 'fcm', token: 'e2e-token', platform: 'android', appVersion: '1.0.0', appBuild: 1000001 }, user.idToken);
    assert.deepEqual(dev.result, { deviceId: 'e2e_device_0123456789' });
    assert.equal((await db.doc(`users/${user.localId}/devices/e2e_device_0123456789`).get()).get('token'), 'e2e-token');
    assert.deepEqual((await call('unregisterDevice', { deviceId: 'e2e_device_0123456789' }, user.idToken)).result, { removed: true });

    const res = await call('deleteMyAccount', { confirm: 'DELETE', source: 'web' }, user.idToken);
    assert.equal(res.result?.status, 'deleted', JSON.stringify(res));
    assert.ok(Array.isArray(res.result.retained) && res.result.retained.length >= 2);
    assert.equal((await db.doc(`users/${user.localId}`).get()).exists, false);
    assert.equal((await db.doc(`account_deletions/${user.localId}`).get()).get('status'), 'completed');
    await assert.rejects(admin.auth().getUser(user.localId), (err) => err.code === 'auth/user-not-found');
  });

  test('onNotificationCreated claims and records the push; onSupportMessageCreated notifies the requester', async (t) => {
    if (!fnHost) return t.skip('functions emulator not running');
    await db.doc('users/e2eReq').set({ role: 'customer', displayName: 'Requester' });
    await db.doc('support_tickets/e2eT').set({ requesterId: 'e2eReq', requesterRole: 'customer', subject: 'Invoice', category: 'billing' });
    await db.doc('support_tickets/e2eT/messages/m1').set({ senderId: 'staffX', senderRole: 'staff', body: 'Fixed.', createdAt: new Date() });

    const note = await waitFor(async () => {
      const s = await db.doc('users/e2eReq/notifications/support-e2eT-m1').get();
      return s.exists ? s : null;
    });
    assert.ok(note, 'support.reply notification written by the trigger');
    assert.equal(note.get('category'), 'support');
    // …which onNotificationCreated then picks up (no devices → recorded as sent to 0 devices).
    const state = await waitFor(async () => (await db.doc('users/e2eReq/notifications/support-e2eT-m1').get()).get('pushState')?.status === 'sent');
    assert.ok(state, 'pushState recorded by onNotificationCreated');
    assert.equal((await db.doc('users/e2eReq/notifications/support-e2eT-m1').get()).get('pushState').devices, 0);
  });
});
