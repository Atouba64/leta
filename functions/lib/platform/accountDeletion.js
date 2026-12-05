/**
 * Account deletion (Google Play / App Store requirement). Contract: docs/platform/data-model.md →
 * Account deletion; what is kept and for how long: website/delete-account.html and
 * website/privacy.html#retention-after-deletion (founder defaults, pending legal review).
 *
 *   deleteMyAccount({ confirm: 'DELETE', reason?, source: 'android'|'ios'|'web' })
 *     → { status: 'deleted', deletedAt: ISO, retained: string[] }
 *
 * Order: tombstone account_deletions/{uid} (also blocks re-creating users/{uid} in the rules) → disable
 * the Auth user + revoke refresh tokens → cancel Stripe subscriptions → data, collection by collection
 * (per-document plans in logic.js) → Storage users/{uid}/** → delete the Auth user → mark completed.
 * Every step is idempotent: a failed run is retried by platformHousekeeping (deletionMaintenance), which
 * also re-sweeps users/{uid} once `sweepAfter` has passed (an ID token stays valid for up to an hour
 * after revocation, so a signed-in device can still write) and purges retained data when it expires.
 * scripts/staff/delete-account.mjs runs the same code for requests that arrive by email.
 */
const { HttpsError } = require('firebase-functions/v2/https');
const { FieldPath, FieldValue, Timestamp } = require('firebase-admin/firestore');
const logic = require('./logic');
const { audit, notify, requireAuth } = require('./handlers');

const { DELETION } = logic;
const MAX_QUERY = 500;

/** Accumulates writes and commits them in batches of ≤ 400 (non-atomic across batches; all idempotent). */
function writer(db) {
  let batch = db.batch();
  let pending = 0;
  let total = 0;
  const flush = async () => {
    if (!pending) return;
    await batch.commit();
    batch = db.batch();
    pending = 0;
  };
  const add = async (fn) => {
    fn(batch);
    pending += 1;
    total += 1;
    if (pending >= 400) await flush();
  };
  return {
    update: (ref, data) => add((b) => b.update(ref, data)),
    set: (ref, data, opts) => add((b) => (opts ? b.set(ref, data, opts) : b.set(ref, data))),
    delete: (ref) => add((b) => b.delete(ref)),
    flush,
    get total() {
      return total;
    },
  };
}

async function getAuthUser(admin, uid) {
  try {
    return await admin.auth().getUser(uid);
  } catch (err) {
    if (err?.code === 'auth/user-not-found') return null;
    throw err;
  }
}

/** Every doc matching `query`, read in pages of MAX_QUERY (ordered by id, so updated docs aren't re-read). */
async function docsOf(query) {
  const out = [];
  let last = null;
  for (;;) {
    let q = query.orderBy(FieldPath.documentId()).limit(MAX_QUERY);
    if (last) q = q.startAfter(last);
    const snap = await q.get();
    out.push(...snap.docs);
    if (snap.size < MAX_QUERY) return out;
    last = snap.docs[snap.docs.length - 1];
  }
}
const withIds = (docs) => docs.map((d) => ({ id: d.id, ref: d.ref, ...d.data() }));

/** On-demand (legacy app) records the user takes part in. */
async function loadLegacy(db, uid) {
  const [techTickets, customerTickets, partnerTickets, offers, s1, s2, s3, e1, e2] = await Promise.all([
    docsOf(db.collection('tickets').where('assignedTechId', '==', uid)),
    docsOf(db.collection('tickets').where('customerId', '==', uid)),
    docsOf(db.collection('tickets').where('partnerId', '==', `partner_${uid}`)),
    docsOf(db.collection('offers').where('techId', '==', uid).where('status', '==', 'pending')),
    docsOf(db.collection('live_sessions').where('fieldTechId', '==', uid)),
    docsOf(db.collection('live_sessions').where('remoteTechId', '==', uid)),
    docsOf(db.collection('live_sessions').where('partnerDispatcherId', '==', uid)),
    docsOf(db.collection('escalations').where('fieldTechId', '==', uid)),
    docsOf(db.collection('escalations').where('remoteTechId', '==', uid)),
  ]);
  const unique = (...lists) => [...new Map(lists.flat().map((d) => [d.id, d])).values()];
  return {
    techTickets: withIds(techTickets),
    customerTickets: withIds(customerTickets),
    partnerTickets: withIds(partnerTickets),
    offers: withIds(offers),
    sessions: withIds(unique(s1, s2, s3)),
    escalations: withIds(unique(e1, e2)),
  };
}

/**
 * Who is being deleted and whether anything blocks it. `token` is the caller's ID token (callable);
 * scripts and retries pass none and the Auth user's custom claims are used.
 */
async function preflight(ctx, uid, { token = null } = {}) {
  const { db, admin } = ctx;
  const [profileSnap, staffSnap, user, legacy] = await Promise.all([
    db.doc(`users/${uid}`).get(),
    db.doc(`staff/${uid}`).get(),
    getAuthUser(admin, uid),
    loadLegacy(db, uid),
  ]);
  const profile = profileSnap.exists ? profileSnap.data() : {};
  const claimRoles = [token?.role, user?.customClaims?.role].filter(Boolean);
  const isStaff = claimRoles.some((r) => logic.STAFF_ROLES.includes(r)) || profile.role === 'staff' || staffSnap.exists;
  const activeTicketIds = logic.activeWorkTicketIds({ techTickets: legacy.techTickets, customerTickets: legacy.customerTickets, sessions: legacy.sessions });
  return { profile, user, legacy, isStaff, activeTicketIds, role: profile.role || claimRoles[0] || null, email: user?.email || null };
}

function resultFrom(record) {
  const deletedAt = record.completedAt?.toDate ? record.completedAt.toDate().toISOString() : record.result?.deletedAt || new Date().toISOString();
  return { status: 'deleted', deletedAt, retained: record.result?.retained || logic.retainedLines(record.counts || {}) };
}

/* ------------------------------------------------------------------ */
/* Callable                                                            */
/* ------------------------------------------------------------------ */

async function deleteMyAccount(ctx, request) {
  const { db } = ctx;
  const auth = requireAuth(request);
  let input;
  try {
    input = logic.sanitizeDeletionRequest(request.data || {});
  } catch (err) {
    throw new HttpsError('invalid-argument', err.message);
  }
  const uid = auth.uid;
  // A repeat call (double tap, or the app retrying after a timeout) with a still-valid ID token.
  const existing = await db.doc(`account_deletions/${uid}`).get();
  if (existing.exists && existing.data().status === 'completed') return resultFrom(existing.data());

  if (!logic.isRecentLogin(auth.token)) {
    throw new HttpsError('failed-precondition', 'For your security, sign in again (enter your password) before deleting your account.', { reason: 'requires-recent-login' });
  }
  const pre = await preflight(ctx, uid, { token: auth.token });
  if (pre.isStaff) {
    throw new HttpsError('permission-denied', 'Staff accounts are closed by a founder in Staff & titles.');
  }
  if (pre.activeTicketIds.length) {
    throw new HttpsError('failed-precondition', 'You have on-demand service work in progress. Finish or cancel it first, or contact support@leta.repair.', { reason: 'active-work', ticketIds: pre.activeTicketIds });
  }
  try {
    return await runAccountDeletion(ctx, uid, { source: input.source, reason: input.reason, actorId: uid, pre });
  } catch (err) {
    if (err instanceof HttpsError) throw err;
    throw new HttpsError('internal', "We couldn't finish deleting your account. Your sign-in has been disabled and the deletion will be retried automatically. If your data is still there after 24 hours, email support@leta.repair.");
  }
}

/* ------------------------------------------------------------------ */
/* The deletion itself (callable, staff script, housekeeping retries)  */
/* ------------------------------------------------------------------ */

/**
 * @param {object} ctx { db, admin, stripe?, bucket?: () => Bucket }
 * @param {string} uid
 * @param {{ source?: string, reason?: string|null, actorId?: string, actorTitle?: string|null, pre?: object, now?: Date }} opts
 * @returns {Promise<{ status: 'deleted', deletedAt: string, retained: string[] }>}
 */
async function runAccountDeletion(ctx, uid, opts = {}) {
  const { db } = ctx;
  const ref = db.doc(`account_deletions/${uid}`);
  const now = opts.now || new Date();
  const pre = opts.pre || (await preflight(ctx, uid));

  // 1. Tombstone (the rules refuse to re-create users/{uid} from here on).
  const prev = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const p = snap.exists ? snap.data() : null;
    if (p?.status === 'completed') return p;
    tx.set(ref, {
      uid,
      status: 'started',
      requestedAt: p?.requestedAt || FieldValue.serverTimestamp(),
      source: p?.source || opts.source || 'unknown',
      role: p?.role ?? pre.role ?? null,
      reason: p?.reason ?? opts.reason ?? null,
      requestedBy: p?.requestedBy || opts.actorId || uid,
      attempts: FieldValue.increment(1),
      lastAttemptAt: FieldValue.serverTimestamp(),
      // Needed if a retry runs after the Auth user is gone; removed when the deletion completes.
      email: pre.email || p?.email || null,
      steps: p?.steps || {},
    }, { merge: true });
    return p;
  });
  if (prev?.status === 'completed') return resultFrom(prev);

  const steps = { ...(prev?.steps || {}) };
  const markStep = async (name, value = 'done') => {
    steps[name] = value;
    await ref.set({ steps: { [name]: value } }, { merge: true });
  };

  try {
    const counts = await deleteEverything(ctx, uid, { now, pre, prev, steps, markStep, ref });
    const retained = logic.retainedLines(counts);
    const supportUntil = counts.supportTicketsRetained ? logic.addYears(now, DELETION.SUPPORT_RETAIN_YEARS) : null;
    const flagsUntil = counts.staffFlagsRetained ? logic.addYears(now, DELETION.FLAGS_RETAIN_YEARS) : null;
    const recordUntil = logic.addYears(now, DELETION.BILLING_RETAIN_YEARS);
    const purgeAt = [supportUntil, flagsUntil, recordUntil].filter(Boolean).sort((a, b) => a - b)[0];
    const deletedAt = now.toISOString();
    await ref.set({
      status: 'completed',
      completedAt: Timestamp.fromDate(now),
      counts,
      result: { deletedAt, retained },
      retainUntil: {
        support: supportUntil ? Timestamp.fromDate(supportUntil) : null,
        staffFlags: flagsUntil ? Timestamp.fromDate(flagsUntil) : null,
        record: Timestamp.fromDate(recordUntil),
      },
      purgeAt: Timestamp.fromDate(purgeAt),
      sweepAfter: Timestamp.fromMillis(now.getTime() + DELETION.SWEEP_AFTER_MS),
      email: FieldValue.delete(),
      lastError: FieldValue.delete(),
    }, { merge: true });
    await audit(db, { actorId: opts.actorId || uid, actorTitle: opts.actorTitle || null, action: 'account.delete', target: uid, details: { source: opts.source || prev?.source || null, counts } });
    return { status: 'deleted', deletedAt, retained };
  } catch (err) {
    console.error('account deletion failed', uid, err);
    await ref.set({ status: 'failed', lastError: String(err?.message || err).slice(0, 500), failedAt: FieldValue.serverTimestamp() }, { merge: true }).catch(() => {});
    throw err;
  }
}

async function deleteEverything(ctx, uid, { now, pre, prev, markStep, ref }) {
  const { db, admin, stripe } = ctx;
  const nowTs = Timestamp.fromDate(now);
  const counts = {};
  const bump = (k, n = 1) => {
    counts[k] = (counts[k] || 0) + n;
  };

  // 2. Nobody can sign in any more; existing sessions can't refresh.
  try {
    await admin.auth().updateUser(uid, { disabled: true });
    await admin.auth().revokeRefreshTokens(uid);
  } catch (err) {
    if (err?.code !== 'auth/user-not-found') throw err;
  }
  await markStep('authDisabled');

  // 3. Billing: keep what tax/disputes need, cancel live subscriptions (no prorated refund).
  const entRef = db.doc(`entitlements/${uid}`);
  const entSnap = await entRef.get();
  const ent = entSnap.exists ? entSnap.data() : null;
  let billing = prev?.billing || null;
  if (ent) {
    const subscriptionIds = [...new Set([...Object.keys(ent.subscriptions || {}), ent.subscriptionId].filter(Boolean))];
    billing = { stripeCustomerId: ent.stripeCustomerId || null, subscriptionIds, plan: ent.plan || 'free', status: ent.status || null, cancelledSubscriptionIds: billing?.cancelledSubscriptionIds || [] };
    await ref.set({ billing }, { merge: true });
  }
  if (billing?.stripeCustomerId && prev?.steps?.stripe !== 'done') {
    if (!stripe) {
      await markStep('stripe', 'skipped-not-configured');
    } else {
      const subs = await stripe.subscriptions.list({ customer: billing.stripeCustomerId, status: 'all', limit: 100 });
      const cancelled = new Set(billing.cancelledSubscriptionIds || []);
      for (const sub of subs.data || []) {
        if (!logic.CANCELLABLE_SUBSCRIPTION_STATUSES.includes(sub.status)) continue;
        await stripe.subscriptions.cancel(sub.id, { prorate: false, invoice_now: false });
        cancelled.add(sub.id);
      }
      await stripe.customers.update(billing.stripeCustomerId, { metadata: { deleted: 'true', deleted_at: now.toISOString(), leta_uid: uid } });
      billing = { ...billing, cancelledSubscriptionIds: [...cancelled] };
      await ref.set({ billing }, { merge: true });
      await markStep('stripe');
    }
  }
  counts.subscriptionsCancelled = billing?.cancelledSubscriptionIds?.length || 0;
  if (ent) await entRef.delete();

  // 4. Data.
  const w = writer(db);

  // Jobs the user posted.
  for (const d of await docsOf(db.collection('jobs').where('clientId', '==', uid))) {
    const plan = logic.clientJobDeletionPlan(d.data(), now);
    if (plan.action === 'delete') {
      await w.delete(d.ref);
      bump('jobsDeleted');
    } else {
      await w.update(d.ref, { ...plan.patch, updatedAt: FieldValue.serverTimestamp() });
      bump(plan.patch.status === 'closed' ? 'jobsClosed' : 'jobsKept');
      if (plan.patch.status === 'closed') bump('jobsKept');
    }
  }

  // Applications the user sent (tech) — hired ones stay, anonymised.
  const removedPerJob = new Map();
  for (const d of await docsOf(db.collection('applications').where('techId', '==', uid))) {
    const plan = logic.techApplicationDeletionPlan(d.data());
    if (plan.action === 'delete') {
      await w.delete(d.ref);
      bump('applicationsDeleted');
      const jobId = d.get('jobId');
      if (jobId) removedPerJob.set(jobId, (removedPerJob.get(jobId) || 0) + 1);
    } else {
      const patch = { ...plan.patch, updatedAt: FieldValue.serverTimestamp() };
      for (const f of plan.deleteFields) patch[f] = FieldValue.delete();
      await w.update(d.ref, patch);
      bump('applicationsAnonymised');
    }
  }
  // Keep applicantCount honest on jobs that still exist.
  const jobIds = [...removedPerJob.keys()].filter((id) => /^[A-Za-z0-9_.:-]{1,400}$/.test(id));
  for (let i = 0; i < jobIds.length; i += 100) {
    const snaps = await db.getAll(...jobIds.slice(i, i + 100).map((id) => db.doc(`jobs/${id}`)));
    for (const s of snaps) {
      if (s.exists && Number(s.get('applicantCount')) > 0) {
        await w.update(s.ref, { applicantCount: FieldValue.increment(-Math.min(removedPerJob.get(s.id), Number(s.get('applicantCount')))) });
      }
    }
  }

  // Applications to jobs the user posted (client) — the techs' history; only the client's contact goes.
  for (const d of await docsOf(db.collection('applications').where('clientId', '==', uid))) {
    if (d.get('techId') === uid) continue; // already handled above
    const plan = logic.clientApplicationDeletionPlan(d.data());
    const patch = { ...plan.patch };
    for (const f of plan.deleteFields) patch[f] = FieldValue.delete();
    await w.update(d.ref, patch);
    bump('clientApplicationsScrubbed');
  }
  await w.flush();

  // Support tickets: billing/compliance kept 2 years without the email; the rest (and threads) deleted.
  const retainedTicketIds = [...(prev?.retained?.supportTicketIds || [])];
  for (const d of await docsOf(db.collection('support_tickets').where('requesterId', '==', uid))) {
    const plan = logic.supportTicketDeletionPlan(d.data());
    if (plan.action === 'retain') {
      await d.ref.update({ ...plan.patch, requesterDeleted: true, updatedAt: FieldValue.serverTimestamp() });
      if (!retainedTicketIds.includes(d.id)) retainedTicketIds.push(d.id);
    } else {
      await db.recursiveDelete(d.ref);
      bump('supportTicketsDeleted');
    }
  }
  counts.supportTicketsRetained = retainedTicketIds.length;

  // Staff notes: only fraud-prevention flags survive (2 years).
  const notesRef = db.doc(`staff_notes/${uid}`);
  const notes = await notesRef.get();
  let staffFlags = Boolean(prev?.retained?.staffFlags);
  if (notes.exists) {
    const flags = Array.isArray(notes.get('flags')) ? notes.get('flags').filter((f) => typeof f === 'string').slice(0, 20) : [];
    if (flags.length) {
      await notesRef.set({ flags, updatedAt: FieldValue.serverTimestamp(), updatedBy: 'account-deletion' });
      staffFlags = true;
    } else {
      await notesRef.delete();
    }
  }
  counts.staffFlagsRetained = staffFlags;
  await ref.set({ retained: { supportTicketIds: retainedTicketIds, staffFlags } }, { merge: true });

  // Technician-network form and mailing list, matched on the Auth email only.
  const email = (pre.email || prev?.email || '').trim();
  if (email) {
    const variants = [...new Set([email, email.toLowerCase()])];
    for (const v of variants) {
      for (const d of await docsOf(db.collection('technician_applications').where('email', '==', v))) {
        await w.delete(d.ref);
        bump('technicianApplicationsDeleted');
      }
    }
    const ml = db.doc(`mailing_list/${email.toLowerCase()}`);
    if ((await ml.get()).exists) {
      await w.delete(ml);
      bump('mailingListDeleted');
    }
  }
  await w.flush();

  // On-demand service (legacy app).
  await deleteLegacy(ctx, uid, { legacy: await loadLegacy(db, uid), nowTs, w, bump });
  await w.flush();
  await markStep('data');

  // users/{uid} and every subcollection (savedJobs, tracker, launchpad, alerts, notifications, devices).
  await db.recursiveDelete(db.doc(`users/${uid}`));
  await markStep('profile');

  // Storage users/{uid}/** (profile photo, verification documents).
  counts.filesDeleted = await deleteUserFiles(ctx, uid);
  await markStep('storage', ctx.bucket ? 'done' : 'skipped-no-bucket');

  // 5. The Auth user.
  try {
    await admin.auth().deleteUser(uid);
  } catch (err) {
    if (err?.code !== 'auth/user-not-found') throw err;
  }
  await markStep('authDeleted');
  return counts;
}

async function deleteLegacy(ctx, uid, { legacy, nowTs, w, bump }) {
  const { db } = ctx;
  const ts = () => FieldValue.serverTimestamp();

  // Tickets the user ordered: not yet started → cancelled (pending offers expire, the assigned tech is
  // told); finished → kept for financial records without free text or contact details.
  for (const t of legacy.customerTickets) {
    if (['pending', 'assigned'].includes(t.status)) {
      await w.update(t.ref, { ...logic.ticketScrubPatch(t), status: 'cancelled', cancelledAt: nowTs, cancelReason: 'account_deleted', updatedAt: ts() });
      for (const o of await docsOf(db.collection('offers').where('ticketId', '==', t.id).where('status', '==', 'pending'))) {
        await w.update(o.ref, { status: 'expired' });
      }
      bump('serviceTicketsCancelled');
      bump('serviceTicketsScrubbed');
      if (t.assignedTechId && t.assignedTechId !== uid) {
        await notify(db, t.assignedTechId, {
          type: 'ticket.cancelled',
          title: 'A service ticket was cancelled',
          body: 'The customer closed their Leta account, so this ticket was cancelled.',
          category: 'tickets',
        });
      }
    } else if (logic.TICKET_TERMINAL.includes(t.status)) {
      const patch = logic.ticketScrubPatch(t);
      if (Object.keys(patch).length) await w.update(t.ref, { ...patch, updatedAt: ts() });
      bump('serviceTicketsScrubbed');
    } else {
      bump('serviceTicketsActiveSkipped'); // only reachable from retries / scripts; preflight refuses these
    }
  }

  // Tickets assigned to the user (tech) that haven't started go back to dispatch; finished ones keep
  // the uid (payout records).
  for (const t of legacy.techTickets) {
    if (t.status !== 'assigned') continue;
    await w.update(t.ref, { assignedTechId: null, status: 'pending', payout: null, updatedAt: ts() });
    await w.set(t.ref.collection('events').doc(), { type: 'tech_unassigned', techId: uid, actorId: 'system:account-deletion', reason: 'account_deleted', createdAt: ts() });
    bump('serviceTicketsUnassigned');
  }

  for (const o of legacy.offers) {
    await w.update(o.ref, { status: 'declined', declinedAt: nowTs, declinedReason: 'account_deleted' });
    bump('offersDeclined');
  }

  // Partner tenant: open tickets are cancelled.
  for (const t of legacy.partnerTickets) {
    if (logic.TICKET_TERMINAL.includes(t.status)) continue;
    await w.update(t.ref, { status: 'cancelled', cancelledAt: nowTs, cancelReason: 'account_deleted', updatedAt: ts() });
    bump('partnerTicketsCancelled');
  }

  // Live sessions end; their signalling data (SDP / ICE candidates = IP addresses) is deleted.
  for (const s of legacy.sessions) {
    if (s.status !== 'ended') {
      await w.update(s.ref, { status: 'ended', endedAt: nowTs, endedReason: 'account_deleted', updatedAt: ts() });
      bump('sessionsEnded');
    }
    await w.flush();
    await db.recursiveDelete(s.ref.collection('signals'));
  }
  for (const e of legacy.escalations) {
    if (!['waiting', 'active'].includes(e.status)) continue;
    await w.update(e.ref, { status: 'closed', resolvedAt: nowTs, closedReason: 'account_deleted', updatedAt: ts() });
    bump('escalationsClosed');
  }
}

async function deleteUserFiles(ctx, uid) {
  if (!ctx.bucket) return 0;
  const bucket = ctx.bucket();
  const [files] = await bucket.getFiles({ prefix: `users/${uid}/` });
  for (let i = 0; i < files.length; i += 50) {
    await Promise.all(files.slice(i, i + 50).map((f) => f.delete({ ignoreNotFound: true })));
  }
  return files.length;
}

/* ------------------------------------------------------------------ */
/* Housekeeping: retries, second sweep, purge of retained data         */
/* ------------------------------------------------------------------ */

async function deletionMaintenance(ctx, { now = new Date(), limit = 10 } = {}) {
  const { db } = ctx;
  const out = { retried: 0, retryFailed: 0, gaveUp: 0, swept: 0, stragglers: 0, purged: 0 };
  const col = db.collection('account_deletions');

  // 1. Retry runs that died ('started' for over an hour) or failed. Index: (status, requestedAt).
  const cutoff = Timestamp.fromMillis(now.getTime() - DELETION.RETRY_AFTER_MS);
  const [started, failed] = await Promise.all([
    col.where('status', '==', 'started').where('requestedAt', '<', cutoff).orderBy('requestedAt').limit(limit).get(),
    col.where('status', '==', 'failed').orderBy('requestedAt').limit(limit).get(),
  ]);
  for (const d of [...started.docs, ...failed.docs]) {
    if ((Number(d.get('attempts')) || 0) >= DELETION.MAX_ATTEMPTS) {
      out.gaveUp += 1; // needs a person: scripts/staff/delete-account.mjs --uid … --apply
      continue;
    }
    try {
      await runAccountDeletion(ctx, d.id, { actorId: 'system:housekeeping' });
      out.retried += 1;
    } catch (err) {
      out.retryFailed += 1;
    }
  }

  // 2. Second sweep of users/{uid} (and entitlements / Storage) after sweepAfter.
  const sweep = await col.where('sweepAfter', '<=', Timestamp.fromDate(now)).limit(20).get();
  for (const d of sweep.docs) {
    const uid = d.id;
    const userRef = db.doc(`users/${uid}`);
    const [userSnap, subcollections, entSnap] = await Promise.all([userRef.get(), userRef.listCollections(), db.doc(`entitlements/${uid}`).get()]);
    let found = userSnap.exists || subcollections.length > 0 || entSnap.exists;
    if (userSnap.exists || subcollections.length) await db.recursiveDelete(userRef);
    if (entSnap.exists) await entSnap.ref.delete();
    const files = await deleteUserFiles(ctx, uid);
    if (files) found = true;
    if (found) {
      out.stragglers += 1;
      console.warn('account deletion sweep removed data written after deletion', { uid, files });
    }
    await d.ref.update({ sweepAfter: FieldValue.delete(), sweptAt: FieldValue.serverTimestamp(), sweepFound: found });
    out.swept += 1;
  }

  // 3. Retained data whose time is up.
  const due = await col.where('purgeAt', '<=', Timestamp.fromDate(now)).limit(20).get();
  for (const d of due.docs) {
    const r = d.data();
    const until = (k) => r.retainUntil?.[k]?.toMillis?.() ?? null;
    const next = [];
    if (until('support') != null) {
      if (until('support') <= now.getTime()) {
        for (const id of r.retained?.supportTicketIds || []) await db.recursiveDelete(db.doc(`support_tickets/${id}`));
      } else next.push(until('support'));
    }
    if (until('staffFlags') != null) {
      if (until('staffFlags') <= now.getTime()) await db.doc(`staff_notes/${d.id}`).delete();
      else next.push(until('staffFlags'));
    }
    if (until('record') != null && until('record') <= now.getTime()) {
      await d.ref.delete(); // the 7-year billing/deletion record itself
      out.purged += 1;
      continue;
    }
    if (until('record') != null) next.push(until('record'));
    const patch = { purgeAt: next.length ? Timestamp.fromMillis(Math.min(...next)) : FieldValue.delete() };
    if (until('support') != null && until('support') <= now.getTime()) patch['retainUntil.support'] = null;
    if (until('staffFlags') != null && until('staffFlags') <= now.getTime()) patch['retainUntil.staffFlags'] = null;
    await d.ref.update(patch);
    out.purged += 1;
  }
  return out;
}

/**
 * What an account holds (dry runs of scripts/staff/delete-account.mjs). Reads only.
 */
async function inventory(ctx, uid) {
  const { db } = ctx;
  const pre = await preflight(ctx, uid);
  const userRef = db.doc(`users/${uid}`);
  const sub = {};
  for (const c of await userRef.listCollections()) sub[c.id] = (await c.count().get()).data().count;
  const byStatus = (docs) => docs.reduce((acc, d) => ({ ...acc, [d.get('status') || '?']: (acc[d.get('status') || '?'] || 0) + 1 }), {});
  const [jobs, techApps, clientApps, tickets, ent, notes] = await Promise.all([
    docsOf(db.collection('jobs').where('clientId', '==', uid)),
    docsOf(db.collection('applications').where('techId', '==', uid)),
    docsOf(db.collection('applications').where('clientId', '==', uid)),
    docsOf(db.collection('support_tickets').where('requesterId', '==', uid)),
    db.doc(`entitlements/${uid}`).get(),
    db.doc(`staff_notes/${uid}`).get(),
  ]);
  let files = null;
  if (ctx.bucket) files = (await ctx.bucket().getFiles({ prefix: `users/${uid}/` }))[0].length;
  return {
    uid,
    email: pre.email,
    authUser: Boolean(pre.user),
    role: pre.role,
    isStaff: pre.isStaff,
    activeTicketIds: pre.activeTicketIds,
    profile: (await userRef.get()).exists,
    subcollections: sub,
    entitlements: ent.exists ? { plan: ent.get('plan') || null, status: ent.get('status') || null, stripeCustomer: Boolean(ent.get('stripeCustomerId')) } : null,
    jobs: byStatus(jobs),
    applicationsAsTech: byStatus(techApps),
    applicationsAsClient: clientApps.length,
    supportTickets: tickets.reduce((acc, d) => ({ ...acc, [d.get('category') || '?']: (acc[d.get('category') || '?'] || 0) + 1 }), {}),
    staffNotes: notes.exists ? { flags: (notes.get('flags') || []).length } : null,
    legacy: Object.fromEntries(Object.entries(pre.legacy).map(([k, v]) => [k, v.length])),
    storageFiles: files,
  };
}

module.exports = { deleteMyAccount, runAccountDeletion, deletionMaintenance, preflight, inventory };
