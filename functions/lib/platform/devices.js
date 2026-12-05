/**
 * Push devices for the mobile apps: users/{uid}/devices/{deviceId} (owner may read/delete; only these
 * callables write). Contract: docs/platform/data-model.md → Push devices.
 *
 *   registerDevice({ deviceId, provider: 'fcm', token, platform, appVersion, appBuild, osVersion?,
 *                    deviceModel?, locale?, timezone? })            → { deviceId }
 *   unregisterDevice({ deviceId })                                   → { removed: boolean }
 *
 * A token lives under exactly one user and one deviceId: registering it removes every other copy
 * (another account signed in on the same phone, or a reinstall with a new deviceId), so one person's
 * notifications are never pushed to a phone someone else is now signed in on.
 */
const { HttpsError } = require('firebase-functions/v2/https');
const { Timestamp } = require('firebase-admin/firestore');
const logic = require('./logic');
const { requireAuth } = require('./handlers');

/** users/{uid}/devices/{deviceId} path parts of a devices doc, or null for any other `devices` collection. */
function ownerOf(ref) {
  const parts = ref.path.split('/');
  return parts.length === 4 && parts[0] === 'users' && parts[2] === 'devices' ? { uid: parts[1], deviceId: parts[3] } : null;
}

async function registerDevice(ctx, request) {
  const { db } = ctx;
  const auth = requireAuth(request);
  let input;
  try {
    input = logic.sanitizeDeviceInput(request.data || {});
  } catch (err) {
    throw new HttpsError('invalid-argument', err.message);
  }
  const uid = auth.uid;
  const ref = db.doc(`users/${uid}/devices/${input.deviceId}`);

  // 1. The same token anywhere else (other accounts, older deviceIds of this account) goes.
  const copies = await db.collectionGroup('devices').where('token', '==', input.token).get();
  const stale = copies.docs.filter((d) => {
    const owner = ownerOf(d.ref);
    return owner && !(owner.uid === uid && owner.deviceId === input.deviceId);
  });
  if (stale.length) {
    const batch = db.batch();
    stale.forEach((d) => batch.delete(d.ref));
    await batch.commit();
  }

  // 2. Upsert this device (createdAt only the first time).
  const now = Timestamp.now();
  const expireAt = Timestamp.fromMillis(now.toMillis() + logic.DEVICE_TTL_DAYS * 864e5);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    tx.set(ref, {
      ...input,
      enabled: true,
      createdAt: snap.exists && snap.data().createdAt ? snap.data().createdAt : now,
      updatedAt: now,
      lastSeenAt: now,
      expireAt, // TTL policy on devices.expireAt (firestore.indexes.json) removes devices unused for 270 days
    });
  });

  // 3. At most MAX_DEVICES_PER_USER devices: the least recently seen go.
  const all = await db.collection(`users/${uid}/devices`).orderBy('lastSeenAt', 'desc').get();
  const extra = all.docs.slice(logic.MAX_DEVICES_PER_USER).filter((d) => d.id !== input.deviceId);
  if (extra.length) {
    const batch = db.batch();
    extra.forEach((d) => batch.delete(d.ref));
    await batch.commit();
  }
  return { deviceId: input.deviceId };
}

async function unregisterDevice(ctx, request) {
  const { db } = ctx;
  const auth = requireAuth(request);
  const deviceId = request.data?.deviceId;
  if (typeof deviceId !== 'string' || !/^[A-Za-z0-9_-]{16,64}$/.test(deviceId)) {
    throw new HttpsError('invalid-argument', 'deviceId is invalid.');
  }
  const ref = db.doc(`users/${auth.uid}/devices/${deviceId}`);
  const removed = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return false;
    tx.delete(ref);
    return true;
  });
  return { removed };
}

/** Remove the device docs holding these (dead) tokens for one user. */
async function pruneTokens(db, uid, tokens) {
  if (!tokens.length) return 0;
  let pruned = 0;
  for (let i = 0; i < tokens.length; i += 10) {
    const snap = await db.collection(`users/${uid}/devices`).where('token', 'in', tokens.slice(i, i + 10)).get();
    if (snap.empty) continue;
    const batch = db.batch();
    snap.docs.forEach((d) => batch.delete(d.ref));
    await batch.commit();
    pruned += snap.size;
  }
  return pruned;
}

module.exports = { registerDevice, unregisterDevice, pruneTokens, ownerOf };
