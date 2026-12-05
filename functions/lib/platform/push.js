/**
 * onNotificationCreated: every users/{uid}/notifications/{id} doc (from notify() or the aggregator's
 * job alerts) is pushed to the user's registered devices with FCM HTTP v1 (firebase-admin messaging,
 * default service account — no extra secret). Message format: logic.buildPushMessages.
 *
 * Skipped when: push === false, createdAt older than 24 h, users/{uid} missing (deleted account) or
 * users/{uid}.notificationPrefs[category] === false. Triggers are at-least-once, so the send is claimed
 * in a transaction (pushState) first; dead tokens are pruned.
 */
const { FieldValue } = require('firebase-admin/firestore');
const logic = require('./logic');
const { pruneTokens } = require('./devices');

const MAX_DEVICES = 20;

/**
 * @param {{ db: FirebaseFirestore.Firestore, messaging: () => import('firebase-admin/messaging').Messaging }} ctx
 * @param {{ uid: string, notificationId: string, data: object|undefined }} input
 * @returns {Promise<{ status: string, reason?: string, success?: number, failure?: number, pruned?: number }>}
 */
async function pushNotification(ctx, { uid, notificationId, data }) {
  const { db } = ctx;
  if (!data) return { status: 'skipped', reason: 'missing' };
  const category = logic.NOTIFICATION_CATEGORIES.includes(data.category) ? data.category : logic.notificationCategory(data.type);
  const userSnap = await db.doc(`users/${uid}`).get();
  const reason = logic.pushSkipReason(data, userSnap.exists ? userSnap.data() : null, category);
  if (reason) return { status: 'skipped', reason };

  const ref = db.doc(`users/${uid}/notifications/${notificationId}`);
  const claimed = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists || snap.data().pushState) return false;
    tx.update(ref, { pushState: { status: 'sending', at: FieldValue.serverTimestamp() } });
    return true;
  });
  if (!claimed) return { status: 'skipped', reason: 'already-claimed' };

  const devices = await db.collection(`users/${uid}/devices`).where('enabled', '==', true).limit(MAX_DEVICES).get();
  const tokens = [...new Set(devices.docs.map((d) => d.get('token')).filter((t) => typeof t === 'string' && t))];
  let success = 0;
  let failure = 0;
  let pruned = 0;
  const setState = async (pushState) => {
    try {
      await ref.update({ pushState: { ...pushState, at: FieldValue.serverTimestamp() } });
    } catch (err) {
      if (err?.code !== 5) throw err; // NOT_FOUND: the user already deleted the notification
    }
  };
  if (tokens.length) {
    const messages = logic.buildPushMessages({ uid, notificationId, notification: data, category, tokens });
    let res;
    try {
      res = await ctx.messaging().sendEach(messages);
    } catch (err) {
      // e.g. the FCM API isn't enabled on the project. Not retried (retry: false); the inbox still has it.
      console.error('push: sendEach failed', { uid, notificationId, code: err?.code, message: err?.message });
      await setState({ status: 'failed', error: String(err?.code || 'unknown').slice(0, 100), devices: tokens.length });
      return { status: 'failed', reason: String(err?.code || 'unknown') };
    }
    success = res.successCount;
    failure = res.failureCount;
    const dead = [];
    res.responses.forEach((r, i) => {
      if (!r.success && logic.isPrunableFcmError(r.error)) dead.push(tokens[i]);
      else if (!r.success) console.warn('push: send failed', { uid, notificationId, code: r.error?.code });
    });
    pruned = await pruneTokens(db, uid, dead);
  }
  await setState({ status: 'sent', success, failure, devices: tokens.length });
  return { status: 'sent', success, failure, pruned };
}

module.exports = { pushNotification };
