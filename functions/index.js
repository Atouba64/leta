const admin = require('firebase-admin');
const { onDocumentCreated, onDocumentWritten } = require('firebase-functions/v2/firestore');
const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { setGlobalOptions } = require('firebase-functions/v2');
const { onRequest } = require('firebase-functions/v2/https');
const express = require('express');
const cors = require('cors');

// Cost guardrails (docs/research/infrastructure-costs-2026-12.md §3.4): v2 functions default to
// 1 vCPU; 'gcf_gen1' sizes CPU to memory (≈0.33 vCPU at 512 MiB) and caps the free-tier burn.
setGlobalOptions({ region: 'us-east1', memory: '512MiB', cpu: 'gcf_gen1', maxInstances: 10 });

admin.initializeApp();
const db = admin.firestore();

const stripeSecret = process.env.STRIPE_SECRET_KEY;
const stripe = stripeSecret ? require('stripe')(stripeSecret) : null;

const { askOpenClaw, isOpenClawConfigured } = require('./lib/openclawClient');
const { handleLetaAgentChat } = require('./lib/letaAgentChat');
const { agentRoleFromClaims } = require('./lib/letaAgentContext');
const {
  preparePartnerTrackerFiles,
  verifyOpsTrackerPin,
  opsTrackerPinConfigured,
} = require('./lib/partnerTrackerDeploy');
const { commitFilesToGitHub } = require('./lib/partnerTrackerGitHub');
const freshchat = require('./lib/freshchatClient');
const mercuryClient = require('./lib/mercuryClient');
const { loadCore } = require('./lib/core');
const platform = require('./lib/platform/handlers');
const accountDeletion = require('./lib/platform/accountDeletion');
const devices = require('./lib/platform/devices');
const push = require('./lib/platform/push');
const { sanitizeOnboarding } = require('./lib/platform/logic');

async function platformCtx() {
  return { db, admin, stripe, core: await loadCore(), bucket: () => admin.storage().bucket() };
}

/**
 * Wrap a platform handler as a v2 callable with consistent error handling. `opts` are onCall options
 * (timeoutSeconds, memory, enforceAppCheck — App Check stays unenforced until monitoring looks clean).
 */
function platformCallable(handler, opts = {}) {
  return onCall({ enforceAppCheck: false, ...opts }, async (request) => {
    try {
      return await handler(await platformCtx(), request);
    } catch (err) {
      if (err instanceof HttpsError) throw err;
      console.error(`${handler.name} failed`, err);
      throw new HttpsError('internal', 'Something went wrong on our side. Please try again.');
    }
  });
}

/**
 * Sync users/{uid}.role → Auth custom claims for self-serve app roles.
 * Staff claims are managed only by staffInvite / staffUpdate / scripts/staff/bootstrap-founder.mjs.
 * Legacy 'admin' / 'employee' / 'support' roles are no longer honoured (they were self-assignable).
 */
exports.syncUserRoleClaims = onDocumentWritten('users/{userId}', async (event) => {
  const result = await platform.syncUserRoleClaims({ admin }, event);
  if (result === 'cleared') console.warn('syncUserRoleClaims: cleared claims for unsupported role', event.params.userId);
});

// --- Jobs platform (docs/platform/data-model.md) ---
exports.clientSaveJobs = platformCallable(platform.clientSaveJobs);
exports.clientJobAction = platformCallable(platform.clientJobAction);
exports.applyToJob = platformCallable(platform.applyToJob);
exports.updateApplication = platformCallable(platform.updateApplication);
exports.staffModerateJob = platformCallable(platform.staffModerateJob);
exports.staffPublishJob = platformCallable(platform.staffPublishJob);
exports.staffInvite = platformCallable(platform.staffInvite);
exports.staffUpdate = platformCallable(platform.staffUpdate);
exports.createCheckoutSession = platformCallable(platform.createCheckoutSession);
exports.createBillingPortalSession = platformCallable(platform.createBillingPortalSession);

// --- Mobile apps (docs/platform/data-model.md → Account deletion, Push devices) ---
exports.deleteMyAccount = platformCallable(accountDeletion.deleteMyAccount, { timeoutSeconds: 300, memory: '512MiB' });
exports.registerDevice = platformCallable(devices.registerDevice);
exports.unregisterDevice = platformCallable(devices.unregisterDevice);

/** Push every new inbox notification to the user's devices (FCM HTTP v1, default service account). */
exports.onNotificationCreated = onDocumentCreated(
  { document: 'users/{uid}/notifications/{notificationId}', retry: false, memory: '256MiB' },
  async (event) => {
    const result = await push.pushNotification(
      { db, messaging: () => admin.messaging() },
      { uid: event.params.uid, notificationId: event.params.notificationId, data: event.data?.data() },
    );
    if (result.status === 'failed') console.warn('onNotificationCreated', event.params, result);
  },
);

/** Staff replies on a support ticket → support.reply notification to the requester. */
exports.onSupportMessageCreated = onDocumentCreated(
  { document: 'support_tickets/{ticketId}/messages/{messageId}', memory: '256MiB' },
  async (event) => {
    await platform.onSupportMessageCreated({ db }, event);
  },
);

/**
 * Daily: un-feature expired boosts, close expired jobs, retry/sweep account deletions and purge
 * retained data that has expired. Uses 1 of the 3 free Cloud Scheduler jobs.
 */
exports.platformHousekeeping = onSchedule(
  { schedule: 'every day 04:15', timeZone: 'America/New_York', memory: '256MiB', cpu: 'gcf_gen1', retryCount: 1, timeoutSeconds: 300 },
  async () => {
    const ctx = await platformCtx();
    const result = await platform.housekeeping(ctx);
    console.log('platformHousekeeping', result);
    try {
      console.log('platformHousekeeping deletions', await accountDeletion.deletionMaintenance(ctx));
    } catch (err) {
      console.error('platformHousekeeping deletions failed', err);
    }
  },
);

/**
 * Callable: create Stripe PaymentIntent for a ticket (customer checkout).
 */
exports.createPaymentIntent = onCall(async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Sign in required.');
  }
  if (!stripe) {
    throw new HttpsError('failed-precondition', 'Stripe is not configured on the server.');
  }

  const { ticketId, amountCents, currency = 'usd' } = request.data || {};
  if (!ticketId || !amountCents || amountCents < 50) {
    throw new HttpsError('invalid-argument', 'ticketId and amountCents (>= 50) required.');
  }

  const ticketRef = db.collection('tickets').doc(ticketId);
  const ticketSnap = await ticketRef.get();
  if (!ticketSnap.exists) {
    throw new HttpsError('not-found', 'Ticket not found.');
  }
  if (ticketSnap.data().customerId !== request.auth.uid) {
    throw new HttpsError('permission-denied', 'Not your ticket.');
  }

  const intent = await stripe.paymentIntents.create({
    amount: Math.round(amountCents),
    currency,
    metadata: { ticketId, customerId: request.auth.uid },
    automatic_payment_methods: { enabled: true },
  });

  await ticketRef.update({
    'payment.intentId': intent.id,
    'payment.status': 'requires_payment',
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
  });

  return { clientSecret: intent.client_secret, paymentIntentId: intent.id };
});

// --- Legacy mobile-app callables (tickets / offers / Leta Live) ---
const TERMINAL_TICKET_STATUSES = ['completed', 'cancelled'];
const SUSPENDED_MESSAGE = 'This account is suspended — contact support.';

/** Caller-supplied Firestore doc id: bounded, no path separators. */
function validDocId(id) {
  return typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id);
}

/** Firestore Timestamp | Date | epoch ms | ISO string → epoch ms (NaN when absent/invalid). */
function toMillis(value) {
  if (!value) return NaN;
  if (typeof value.toMillis === 'function') return value.toMillis();
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return value;
  if (typeof value === 'string') return Date.parse(value);
  return NaN;
}

/** Refuse callers whose users/{uid}.accountStatus is 'suspended' (staff set it with clients.manage). */
async function assertCallerNotSuspended(uid) {
  const snap = await db.doc(`users/${uid}`).get();
  if (snap.exists && snap.data().accountStatus === 'suspended') {
    throw new HttpsError('permission-denied', SUSPENDED_MESSAGE);
  }
}

/** Ops staff: dispatch.manage claim + an active staff/{uid} record (mirrors isOpsAdmin() in the rules). */
async function isActiveOpsStaff(auth) {
  const core = await loadCore();
  if (!core.can(auth.token || {}, 'dispatch.manage')) return false;
  const snap = await db.doc(`staff/${auth.uid}`).get();
  return snap.exists && snap.data().active === true;
}

/**
 * Callable: field tech accepts an offer → assign ticket, expire sibling offers.
 * Offers are written only by ops staff / backend code (firestore.rules), so offer.payout is trusted.
 * Everything is read and re-checked in one transaction so two techs (or a replayed call) can't both
 * win the same ticket.
 */
exports.acceptOffer = onCall(async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Sign in required.');
  }

  const { offerId } = request.data || {};
  if (!validDocId(offerId)) {
    throw new HttpsError('invalid-argument', 'offerId required.');
  }

  const uid = request.auth.uid;
  const offerRef = db.collection('offers').doc(offerId);
  const userRef = db.collection('users').doc(uid);
  const serverNow = admin.firestore.FieldValue.serverTimestamp;

  const ticketId = await db.runTransaction(async (tx) => {
    const [offerSnap, userSnap] = await Promise.all([tx.get(offerRef), tx.get(userRef)]);
    if (!offerSnap.exists) {
      throw new HttpsError('not-found', 'Offer not found.');
    }
    const offer = offerSnap.data();
    if (offer.techId !== uid) {
      throw new HttpsError('permission-denied', 'Not your offer.');
    }
    const profile = userSnap.exists ? userSnap.data() : {};
    if (profile.role !== 'field_tech') {
      throw new HttpsError('permission-denied', 'A field technician account is required.');
    }
    if (profile.accountStatus === 'suspended') {
      throw new HttpsError('permission-denied', SUSPENDED_MESSAGE);
    }
    if (offer.status !== 'pending') {
      throw new HttpsError('failed-precondition', 'Offer is no longer available.');
    }
    // Missing/invalid expiresAt counts as expired (fail closed).
    if (!(toMillis(offer.expiresAt) > Date.now())) {
      throw new HttpsError('failed-precondition', 'Offer has expired.');
    }
    if (!validDocId(offer.ticketId)) {
      throw new HttpsError('failed-precondition', 'Offer is not linked to a ticket.');
    }

    const ticketRef = db.collection('tickets').doc(offer.ticketId);
    const siblingsQuery = db.collection('offers').where('ticketId', '==', offer.ticketId).where('status', '==', 'pending');
    const [ticketSnap, siblings] = await Promise.all([tx.get(ticketRef), tx.get(siblingsQuery)]);
    if (!ticketSnap.exists) {
      throw new HttpsError('not-found', 'Ticket not found.');
    }
    const ticket = ticketSnap.data();
    if (ticket.assignedTechId) {
      throw new HttpsError('failed-precondition', 'Ticket already assigned.');
    }
    if (ticket.status !== 'pending') {
      throw new HttpsError('failed-precondition', 'Ticket is no longer open.');
    }

    tx.update(offerRef, { status: 'accepted', acceptedAt: serverNow() });
    tx.update(ticketRef, {
      assignedTechId: uid,
      status: 'assigned',
      payout: offer.payout ?? null,
      updatedAt: serverNow(),
    });
    siblings.forEach((doc) => {
      if (doc.id !== offerId) tx.update(doc.ref, { status: 'expired' });
    });
    tx.set(ticketRef.collection('events').doc(), {
      type: 'tech_assigned',
      techId: uid,
      actorId: uid,
      offerId,
      createdAt: serverNow(),
    });
    return offer.ticketId;
  });

  return { ticketId, status: 'assigned' };
});

/**
 * Callable: create Leta Live session + escalation record (WebRTC signaling via Firestore).
 * Only the ticket's assigned field tech or ops staff may open one. No remote expert is attached here —
 * a Leta Verified remote tech claims the session through joinLiveSession.
 */
exports.createLiveSession = onCall(async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Sign in required.');
  }

  const { ticketId } = request.data || {};
  if (!validDocId(ticketId)) {
    throw new HttpsError('invalid-argument', 'ticketId required.');
  }

  const uid = request.auth.uid;
  await assertCallerNotSuspended(uid);
  const opsStaff = await isActiveOpsStaff(request.auth);
  const ticketRef = db.collection('tickets').doc(ticketId);
  const sessionRef = db.collection('live_sessions').doc();
  const escalationRef = db.collection('escalations').doc();
  const serverNow = admin.firestore.FieldValue.serverTimestamp;

  await db.runTransaction(async (tx) => {
    const ticketSnap = await tx.get(ticketRef);
    if (!ticketSnap.exists) {
      throw new HttpsError('not-found', 'Ticket not found.');
    }
    const ticket = ticketSnap.data();
    const isField = Boolean(ticket.assignedTechId) && ticket.assignedTechId === uid;
    if (!isField && !opsStaff) {
      throw new HttpsError('permission-denied', 'Only the assigned technician or Leta ops can request a remote expert.');
    }
    if (TERMINAL_TICKET_STATUSES.includes(ticket.status)) {
      throw new HttpsError('failed-precondition', 'This ticket is closed.');
    }

    tx.set(sessionRef, {
      ticketId,
      escalationId: escalationRef.id,
      fieldTechId: ticket.assignedTechId || null,
      remoteTechId: null,
      purpose: 'overwatch',
      status: 'waiting',
      roomId: sessionRef.id,
      createdBy: uid,
      createdAt: serverNow(),
    });
    tx.set(escalationRef, {
      ticketId,
      sessionId: sessionRef.id,
      fieldTechId: ticket.assignedTechId || null,
      remoteTechId: null,
      status: 'waiting',
      priority: 'normal',
      createdAt: serverNow(),
    });
    // ticket.remoteTechId is left alone: it is set only when a verified expert joins.
    tx.update(ticketRef, {
      status: 'escalated',
      activeSessionId: sessionRef.id,
      updatedAt: serverNow(),
    });
  });

  return { sessionId: sessionRef.id, roomId: sessionRef.id, escalationId: escalationRef.id };
});

/**
 * Callable: a Leta Verified remote expert claims a waiting overwatch session. In one transaction the
 * session must still be waiting and unclaimed; the expert is then recorded as remoteTechId on the
 * session, its ticket and its escalation (which is what grants ticket/signal access in the rules).
 */
exports.joinLiveSession = onCall(async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Sign in required.');
  }
  if (request.auth.token.role !== 'remote_tech') {
    throw new HttpsError('permission-denied', 'Remote expert role required.');
  }

  const { sessionId } = request.data || {};
  if (!validDocId(sessionId)) {
    throw new HttpsError('invalid-argument', 'sessionId required.');
  }

  const uid = request.auth.uid;
  const sessionRef = db.collection('live_sessions').doc(sessionId);
  const userRef = db.collection('users').doc(uid);
  const serverNow = admin.firestore.FieldValue.serverTimestamp;

  const roomId = await db.runTransaction(async (tx) => {
    const [snap, userSnap] = await Promise.all([tx.get(sessionRef), tx.get(userRef)]);
    if (!snap.exists) {
      throw new HttpsError('not-found', 'Session not found.');
    }
    // remote_tech is a self-serve signup role; users.verified is protected and set only by techs.vet staff.
    const profile = userSnap.exists ? userSnap.data() : {};
    if (profile.role !== 'remote_tech' || profile.verified !== true) {
      throw new HttpsError('permission-denied', 'Only Leta Verified remote experts can join sessions.');
    }
    if (profile.accountStatus === 'suspended') {
      throw new HttpsError('permission-denied', SUSPENDED_MESSAGE);
    }

    const session = snap.data();
    if (session.purpose === 'partner_voice') {
      throw new HttpsError('failed-precondition', 'This is a partner call, not an overwatch session.');
    }
    // Re-join after an app restart / reconnect: nothing to change.
    if (session.remoteTechId === uid && ['waiting', 'active'].includes(session.status)) {
      return session.roomId || sessionId;
    }
    if (session.status !== 'waiting' || session.remoteTechId) {
      throw new HttpsError('failed-precondition', 'This session is no longer waiting for an expert.');
    }
    if (!validDocId(session.ticketId)) {
      throw new HttpsError('failed-precondition', 'Session is not linked to a ticket.');
    }

    const ticketRef = db.collection('tickets').doc(session.ticketId);
    const escalationRead = validDocId(session.escalationId)
      ? tx.get(db.collection('escalations').doc(session.escalationId))
      : tx.get(db.collection('escalations').where('sessionId', '==', sessionId).limit(1)); // pre-escalationId sessions
    const [ticketSnap, escalationSnap] = await Promise.all([tx.get(ticketRef), escalationRead]);
    if (!ticketSnap.exists) {
      throw new HttpsError('not-found', 'Ticket not found.');
    }
    if (TERMINAL_TICKET_STATUSES.includes(ticketSnap.data().status)) {
      throw new HttpsError('failed-precondition', 'This ticket is closed.');
    }
    const escalationRefs = escalationSnap.docs
      ? escalationSnap.docs.map((d) => d.ref)
      : escalationSnap.exists ? [escalationSnap.ref] : [];

    tx.update(sessionRef, { remoteTechId: uid, status: 'active', joinedAt: serverNow() });
    tx.update(ticketRef, { remoteTechId: uid, updatedAt: serverNow() });
    escalationRefs.forEach((ref) => tx.update(ref, { remoteTechId: uid, status: 'active', joinedAt: serverNow() }));
    return session.roomId || sessionId;
  });

  return { sessionId, roomId };
});

/**
 * Callable: partner dispatcher ↔ field tech voice/video on ticket (Leta Live, purpose partner_voice).
 * Does not replace overwatch escalation — lighter session for direct partner coordination.
 */
exports.createTicketChannelCall = onCall(async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Sign in required.');
  }

  const { ticketId } = request.data || {};
  if (!validDocId(ticketId)) {
    throw new HttpsError('invalid-argument', 'ticketId required.');
  }
  await assertCallerNotSuspended(request.auth.uid);

  const ticketRef = db.collection('tickets').doc(ticketId);
  const ticketSnap = await ticketRef.get();
  if (!ticketSnap.exists) {
    throw new HttpsError('not-found', 'Ticket not found.');
  }

  const ticket = ticketSnap.data();
  const uid = request.auth.uid;
  const role = request.auth.token.role || '';
  const tenantId = request.auth.token.tenantId || null;

  const isField = ticket.assignedTechId === uid;
  const isPartner = role === 'partner_dispatcher' && ticket.partnerId && ticket.partnerId === tenantId;

  if (!isField && !isPartner) {
    throw new HttpsError('permission-denied', 'Must be assigned tech or partner on this ticket.');
  }

  const sessionRef = db.collection('live_sessions').doc();
  await sessionRef.set({
    ticketId,
    fieldTechId: ticket.assignedTechId || null,
    partnerId: ticket.partnerId || null,
    partnerDispatcherId: isPartner ? uid : ticket.partnerDispatcherId || null,
    purpose: 'partner_voice',
    status: 'waiting',
    roomId: sessionRef.id,
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
  });

  await ticketRef.update({
    activeSessionId: sessionRef.id,
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
  });

  return { sessionId: sessionRef.id, roomId: sessionRef.id };
});

/**
 * Callable: join partner_voice session (partner dispatcher or assigned field tech).
 */
exports.joinTicketChannelCall = onCall(async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Sign in required.');
  }

  const { sessionId } = request.data || {};
  if (!validDocId(sessionId)) {
    throw new HttpsError('invalid-argument', 'sessionId required.');
  }
  const sessionRef = db.collection('live_sessions').doc(sessionId);
  const snap = await sessionRef.get();
  if (!snap.exists) {
    throw new HttpsError('not-found', 'Session not found.');
  }

  const session = snap.data();
  // Overwatch sessions are claimed through joinLiveSession (verified experts only).
  if (session.purpose !== 'partner_voice') {
    throw new HttpsError('failed-precondition', 'Not a partner call.');
  }
  const uid = request.auth.uid;
  const role = request.auth.token.role || '';
  const tenantId = request.auth.token.tenantId || null;

  const isField = session.fieldTechId === uid;
  // Require a real tenant: null === null would let a tenant-less partner claim calls on customer tickets.
  const isPartner = role === 'partner_dispatcher' && Boolean(tenantId) && session.partnerId === tenantId;

  if (!isField && !isPartner) {
    throw new HttpsError('permission-denied', 'Not a participant on this call.');
  }

  const patch = {
    status: 'active',
    joinedAt: admin.firestore.FieldValue.serverTimestamp(),
  };
  if (isPartner) patch.partnerDispatcherId = uid;

  await sessionRef.update(patch);
  return { sessionId, roomId: session.roomId };
});

// --- Express API (Stripe webhook + health) ---
const app = express();
app.set('trust proxy', 1); // trust only Google's front end (last X-Forwarded-For hop) so clients can't spoof req.ip
// Browsers may only call this API from Leta's own sites (plus local dev). Requests with no Origin
// header (server-to-server webhooks, the native mobile app) aren't affected by CORS at all.
// Override with CORS_ORIGINS="https://a.example,https://b.example" in functions/.env.
const CORS_ORIGINS = (process.env.CORS_ORIGINS || 'https://leta.repair,https://www.leta.repair,https://auth.leta.repair,https://ops.leta.repair')
  .split(',').map((o) => o.trim()).filter(Boolean);
const LOCAL_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;
app.use(cors({
  origin(origin, cb) {
    cb(null, !origin || CORS_ORIGINS.includes(origin) || LOCAL_ORIGIN.test(origin));
  },
}));

app.get('/health', (_req, res) => {
  res.json({ ok: true, service: 'leta-functions' });
});

/**
 * POST /tech/onboard
 * Receives technician onboarding form submission, saves full data,
 * and extracts email for mailing list.
 * Public endpoint: input is whitelisted to flat, size-limited fields (server-controlled keys such as
 * status/review/role are dropped) and lightly rate-limited per instance.
 */
const onboardHits = new Map();
function onboardRateLimited(ip) {
  const now = Date.now();
  const recent = (onboardHits.get(ip) || []).filter((t) => now - t < 60 * 60 * 1000);
  recent.push(now);
  onboardHits.set(ip, recent);
  if (onboardHits.size > 5000) onboardHits.clear();
  return recent.length > 5;
}

app.post('/tech/onboard', express.json({ limit: '256kb' }), async (req, res) => {
  try {
    if (onboardRateLimited(req.ip || 'unknown')) {
      return res.status(429).json({ ok: false, message: 'Too many submissions. Please try again later.' });
    }
    const clean = sanitizeOnboarding(req.body);
    if (!clean.ok) {
      // Honeypot hits get a fake success so bots don't learn anything.
      return clean.spam ? res.json({ ok: true, message: 'Application received' }) : res.status(400).json({ ok: false, message: clean.error });
    }
    const data = clean.data;

    const timestamp = admin.firestore.FieldValue.serverTimestamp();

    // 1. Save full application to technician_applications
    const appRef = db.collection('technician_applications').doc();
    
    // 2. Save essential data to mailing_list (upsert by email to prevent duplicates)
    const emailKey = data.email.toLowerCase().trim();
    const mailingListRef = db.collection('mailing_list').doc(emailKey);

    await db.runTransaction(async (tx) => {
      tx.set(appRef, {
        ...data,
        createdAt: timestamp,
        status: 'pending',
      });

      tx.set(mailingListRef, {
        email: emailKey,
        firstName: data.legal_first_name || '',
        lastName: data.legal_last_name || '',
        source: 'tech_onboarding_form',
        updatedAt: timestamp,
      }, { merge: true });
    });

    res.json({ ok: true, message: 'Application received' });
  } catch (err) {
    console.error('tech/onboard error:', err);
    res.status(500).json({ ok: false, message: 'Internal server error' });
  }
});

/**
 * Public + authenticated AI chat for website widget and external clients.
 * POST /agent/chat  { message, history? }  — optional Authorization: Bearer <Firebase ID token>
 */
app.post('/agent/chat', express.json({ limit: '32kb' }), async (req, res) => {
  try {
    const result = await handleLetaAgentChat(db, admin.auth(), {
      message: req.body?.message,
      history: req.body?.history,
      authorization: req.headers.authorization,
    });
    const status = result.ok ? 200 : result.enabled ? 502 : 503;
    res.status(status).json(result);
  } catch (err) {
    console.error('agent/chat', err);
    res.status(err.status || 500).json({ ok: false, message: err.message || 'Server error' });
  }
});

/**
 * POST /agent/human-chat/send
 * Routes website chat messages to Freshchat API
 */
app.post('/agent/human-chat/send', express.json({ limit: '32kb' }), async (req, res) => {
  try {
    const { message } = req.body;
    const sessionId = req.headers['x-leta-session'];
    if (!message || !sessionId) {
      return res.status(400).json({ ok: false, message: 'Missing message or sessionId' });
    }

    const sessionRef = db.collection('web_sessions').doc(sessionId);
    const snap = await sessionRef.get();
    let fcUserId, fcConvId;

    if (!snap.exists) {
      fcUserId = await freshchat.createUser(sessionId);
      fcConvId = await freshchat.createConversation(fcUserId, message);
      await sessionRef.set({
        freshchatUserId: fcUserId,
        freshchatConversationId: fcConvId,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
      });
    } else {
      const data = snap.data();
      fcUserId = data.freshchatUserId;
      fcConvId = data.freshchatConversationId;
      await freshchat.sendMessage(fcConvId, fcUserId, message);
    }

    let automatedReply = null;
    const isAgentJoined = snap.exists && snap.data().agentJoined === true;
    if (!isAgentJoined && isOpenClawConfigured()) {
      const prompt = `Roleplay as a helpful Leta IT field services bot. Keep it brief (1-2 sentences). You are just acknowledging their message and letting them know a live agent has been notified and will join the chat shortly. User says: "${message}"`;
      const result = await askOpenClaw(prompt);
      if (result && result.text) {
        automatedReply = result.text;
      }
    }

    res.json({ ok: true, automatedReply });
  } catch (err) {
    console.error('human-chat/send error:', err);
    res.status(500).json({ ok: false, message: 'Support system temporarily unavailable.' });
  }
});

/**
 * GET /agent/human-chat/sync
 * Polls Freshchat for new agent replies
 */
app.get('/agent/human-chat/sync', async (req, res) => {
  try {
    const sessionId = req.query.sessionId;
    if (!sessionId) return res.status(400).json({ ok: false, messages: [] });

    const sessionRef = db.collection('web_sessions').doc(sessionId);
    const snap = await sessionRef.get();
    if (!snap.exists) return res.json({ ok: true, messages: [] });

    const fcConvId = snap.data().freshchatConversationId;
    const data = await freshchat.getMessages(fcConvId);
    
    const newMessages = (data.messages || [])
      .filter(m => m.actor_type === 'agent')
      .map(m => {
        const textParts = m.message_parts.filter(p => p.text).map(p => p.text.content);
        return {
          id: m.id,
          text: textParts.join(' '),
          created_time: m.created_time
        };
      });

    const lastSyncTime = snap.data().lastSyncTime || null;
    let filteredMessages = newMessages;
    if (lastSyncTime) {
      filteredMessages = newMessages.filter(m => new Date(m.created_time).getTime() > lastSyncTime.toDate().getTime());
    }

    if (filteredMessages.length > 0) {
      const maxTimeStr = filteredMessages.reduce((max, msg) => msg.created_time > max ? msg.created_time : max, filteredMessages[0].created_time);
      await sessionRef.update({
        lastSyncTime: admin.firestore.Timestamp.fromDate(new Date(maxTimeStr)),
        agentJoined: true
      });
    }

    res.json({ ok: true, messages: filteredMessages });
  } catch (err) {
    console.error('human-chat/sync error:', err);
    res.status(500).json({ ok: false, messages: [] });
  }
});

/**
 * POST /ops-tracker/save — commit tracker JSON to GitHub (PIN + GITHUB_TOKEN required).
 * Body: { pin, data, commitMessage? }
 */
app.post('/ops-tracker/save', express.json({ limit: '4mb' }), async (req, res) => {
  try {
    const { pin, data, commitMessage } = req.body || {};
    if (!opsTrackerPinConfigured()) {
      return res.status(503).json({ ok: false, message: 'Ops tracker saving is disabled (OPS_TRACKER_PIN_HASH not set).' });
    }
    if (!verifyOpsTrackerPin(pin)) {
      return res.status(403).json({ ok: false, message: 'Invalid PIN.' });
    }
    if (!data || !Array.isArray(data.entries)) {
      return res.status(400).json({ ok: false, message: 'Invalid tracker payload (entries required).' });
    }

    const token = process.env.GITHUB_TOKEN;
    const owner = process.env.GITHUB_REPO_OWNER || 'Atouba64';
    const repo = process.env.GITHUB_REPO_NAME || 'leta';
    const branch = process.env.GITHUB_REPO_BRANCH || 'main';

    if (!token) {
      return res.status(503).json({
        ok: false,
        message:
          'GITHUB_TOKEN not configured on Cloud Functions. See functions/.env.example and deploy functions.',
      });
    }

    const { sourceContent, deployContent } = preparePartnerTrackerFiles(data);
    const message =
      commitMessage ||
      `chore(ops-tracker): update partner platform tracker (${data.meta?.lastUpdated || 'sheet'})`;

    const result = await commitFilesToGitHub({
      token,
      owner,
      repo,
      branch,
      message,
      files: [
        { path: 'data/partner-platform-tracker.json', content: sourceContent },
        { path: 'website/ops-tracker-data.json', content: deployContent },
      ],
    });

    res.json({
      ok: true,
      commitSha: result.sha,
      commitUrl: result.url,
      message: 'Pushed to GitHub. Netlify will redeploy ops-tracker in ~1 minute.',
    });
  } catch (err) {
    console.error('ops-tracker/save', err);
    res.status(500).json({ ok: false, message: err.message || 'Save failed.' });
  }
});

/**
 * POST /webhooks/mercury
 * Receives webhook events from Mercury API (e.g., transaction.created).
 * Fails closed: 503 without MERCURY_WEBHOOK_SECRET, 401 unless the HMAC over the raw body verifies
 * (see mercuryClient.validateMercuryWebhook). Events are stored once by id — a replay never overwrites.
 */
const MERCURY_MAX_BODY_BYTES = 256 * 1024;
const MERCURY_EVENT_ID = /^[A-Za-z0-9_-]{1,128}$/;

app.post('/webhooks/mercury', express.raw({ type: () => true, limit: MERCURY_MAX_BODY_BYTES }), async (req, res) => {
  try {
    if (!process.env.MERCURY_WEBHOOK_SECRET) {
      return res.status(503).json({ ok: false, message: 'Mercury webhook is not configured.' });
    }

    // Verify the exact bytes Mercury signed. On Cloud Functions the framework has already parsed the
    // body and exposes those bytes as req.rawBody; elsewhere express.raw() leaves them in req.body.
    const raw = Buffer.isBuffer(req.rawBody) ? req.rawBody : Buffer.isBuffer(req.body) ? req.body : null;
    if (!raw) {
      return res.status(400).json({ ok: false, message: 'Missing body' });
    }
    if (raw.length > MERCURY_MAX_BODY_BYTES) {
      return res.status(413).json({ ok: false, message: 'Payload too large' });
    }
    if (!mercuryClient.validateMercuryWebhook(req.headers, raw)) {
      return res.status(401).json({ ok: false, message: 'Invalid signature' });
    }

    let event;
    try {
      event = JSON.parse(raw.toString('utf8'));
    } catch (_err) {
      return res.status(400).json({ ok: false, message: 'Invalid JSON' });
    }
    if (!event || typeof event !== 'object' || Array.isArray(event)
        || typeof event.id !== 'string' || !MERCURY_EVENT_ID.test(event.id)) {
      return res.status(400).json({ ok: false, message: 'Invalid event id' });
    }
    console.log('Received Mercury Webhook:', event.type, event.id);

    // Save event to Firestore for auditing/tracking. create() never overwrites an existing record, so
    // a redelivered event is acknowledged (200) without touching what was stored first.
    try {
      await db.collection('mercury_webhooks').doc(event.id).create({
        ...event,
        receivedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
    } catch (err) {
      if (err && (err.code === 6 || err.code === 'already-exists')) {
        return res.json({ ok: true, duplicate: true });
      }
      throw err;
    }

    // TODO: Process specific events like `transaction.created` to sync balances
    // or notify the team in Slack.

    res.json({ ok: true });
  } catch (err) {
    console.error('Mercury webhook error:', err);
    res.status(500).json({ ok: false, message: 'Internal server error' });
  }
});

exports.api = onRequest(app);

exports.stripeWebhook = onRequest(async (req, res) => {
  if (!stripe) {
    return res.status(503).send('Stripe not configured');
  }

  const sig = req.headers['stripe-signature'];
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
  let event;

  if (!webhookSecret) {
    return res.status(503).send('Stripe webhook secret not configured');
  }

  try {
    event = stripe.webhooks.constructEvent(req.rawBody, sig, webhookSecret);
  } catch (err) {
    console.error('Webhook signature failed', err.message);
    return res.status(400).send('Webhook signature verification failed');
  }

  try {
    // Ticket payments (mobile app) + Leta plans: subscriptions, boosts, Leta Verified → entitlements/{uid}
    const result = await platform.handleStripeEvent(await platformCtx(), event);
    res.json({ received: true, result });
  } catch (err) {
    console.error('stripeWebhook processing failed', event.type, event.id, err);
    res.status(500).send('Processing failed'); // Stripe retries with backoff
  }
});

/**
 * Callable (admin): optional OpenClaw ops digest — off unless OPENCLAW_OPS_ENABLED=true.
 * Placeholders: functions/.env → OPENCLAW_URL, OPENCLAW_GATEWAY_TOKEN, OPENCLAW_AGENT_ID.
 */
exports.openclawOpsDigest = onCall(async (request) => {
  await platform.requireStaff(await platformCtx(), request, 'dashboard.view');

  if (!isOpenClawConfigured()) {
    return {
      enabled: false,
      message:
        'OpenClaw ops disabled. Set OPENCLAW_OPS_ENABLED=true and tokens in functions/.env (see openclaw/README.md).',
    };
  }

  const { topic = 'daily ops summary', ticketId } = request.data || {};
  const prompt = ticketId
    ? `Leta field-service ops: summarize ticket ${ticketId}. Topic: ${topic}. Use bullet points only.`
    : `Leta field-service ops: ${topic}. Use bullet points only. Do not invent ticket data.`;

  const result = await askOpenClaw(prompt);
  if (!result?.text) {
    return { enabled: true, ok: false, message: 'OpenClaw request failed or returned empty.' };
  }

  return { enabled: true, ok: true, draft: result.text };
});

/**
 * Callable: Leta AI chat — public (no auth) or role-aware when signed in.
 * Used by mobile app and authenticated clients.
 */
exports.letaAgentChat = onCall(async (request) => {
  const payload = {
    message: request.data?.message,
    history: request.data?.history,
    authorization: request.rawRequest?.headers?.authorization,
  };

  if (request.auth?.uid) {
    payload.auth = {
      uid: request.auth.uid,
      role: agentRoleFromClaims(request.auth.token),
      tenantId: request.auth.token.tenantId || null,
    };
  }

  try {
    return await handleLetaAgentChat(db, admin.auth(), payload);
  } catch (err) {
    // Input problems (empty / too-long message) are the caller's to fix, not an internal error.
    if (err?.status === 400) throw new HttpsError('invalid-argument', err.message);
    throw err;
  }
});

// Removed (security): onboardEmployee let any signed-in user promote themselves to admin, and
// getWorkOrders returned mock data. Staff accounts are now created with staffInvite (see
// docs/platform/staff-console.md) and work orders live in the staff console dispatch module.
