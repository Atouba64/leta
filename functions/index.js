const admin = require('firebase-admin');
const { onDocumentWritten } = require('firebase-functions/v2/firestore');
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
const { sanitizeOnboarding } = require('./lib/platform/logic');

async function platformCtx() {
  return { db, admin, stripe, core: await loadCore() };
}

/** Wrap a platform handler as a v2 callable with consistent error handling. */
function platformCallable(handler) {
  return onCall(async (request) => {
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

/** Daily: un-feature expired boosts and close expired jobs. Uses 1 of the 3 free Cloud Scheduler jobs. */
exports.platformHousekeeping = onSchedule(
  { schedule: 'every day 04:15', timeZone: 'America/New_York', memory: '256MiB', cpu: 'gcf_gen1', retryCount: 1 },
  async () => {
    const result = await platform.housekeeping(await platformCtx());
    console.log('platformHousekeeping', result);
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

/**
 * Callable: field tech accepts an offer → assign ticket, expire sibling offers.
 */
exports.acceptOffer = onCall(async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Sign in required.');
  }

  const { offerId } = request.data || {};
  if (!offerId) {
    throw new HttpsError('invalid-argument', 'offerId required.');
  }

  const offerRef = db.collection('offers').doc(offerId);
  const offerSnap = await offerRef.get();
  if (!offerSnap.exists) {
    throw new HttpsError('not-found', 'Offer not found.');
  }

  const offer = offerSnap.data();
  if (offer.techId !== request.auth.uid) {
    throw new HttpsError('permission-denied', 'Not your offer.');
  }
  if (offer.status !== 'pending') {
    throw new HttpsError('failed-precondition', 'Offer is no longer available.');
  }

  const ticketRef = db.collection('tickets').doc(offer.ticketId);
  const ticketSnap = await ticketRef.get();
  if (!ticketSnap.exists) {
    throw new HttpsError('not-found', 'Ticket not found.');
  }
  if (ticketSnap.data().assignedTechId) {
    throw new HttpsError('failed-precondition', 'Ticket already assigned.');
  }

  const batch = db.batch();
  batch.update(offerRef, { status: 'accepted', acceptedAt: admin.firestore.FieldValue.serverTimestamp() });
  batch.update(ticketRef, {
    assignedTechId: request.auth.uid,
    status: 'assigned',
    payout: offer.payout,
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
  });

  const siblings = await db
    .collection('offers')
    .where('ticketId', '==', offer.ticketId)
    .where('status', '==', 'pending')
    .get();

  siblings.forEach((doc) => {
    if (doc.id !== offerId) {
      batch.update(doc.ref, { status: 'expired' });
    }
  });

  batch.set(ticketRef.collection('events').doc(), {
    type: 'tech_assigned',
    techId: request.auth.uid,
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
  });

  await batch.commit();
  return { ticketId: offer.ticketId, status: 'assigned' };
});

/**
 * Callable: create Leta Live session + escalation record (WebRTC signaling via Firestore).
 */
exports.createLiveSession = onCall(async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Sign in required.');
  }

  const { ticketId } = request.data || {};
  if (!ticketId) {
    throw new HttpsError('invalid-argument', 'ticketId required.');
  }

  const ticketRef = db.collection('tickets').doc(ticketId);
  const ticketSnap = await ticketRef.get();
  if (!ticketSnap.exists) {
    throw new HttpsError('not-found', 'Ticket not found.');
  }

  const ticket = ticketSnap.data();
  const uid = request.auth.uid;
  const isField = ticket.assignedTechId === uid;
  const isRemote = request.auth.token.role === 'remote_tech';

  if (!isField && !isRemote) {
    throw new HttpsError('permission-denied', 'Must be assigned tech or remote expert.');
  }

  const sessionRef = db.collection('live_sessions').doc();
  const escalationRef = db.collection('escalations').doc();

  await db.runTransaction(async (tx) => {
    tx.set(sessionRef, {
      ticketId,
      fieldTechId: ticket.assignedTechId,
      remoteTechId: isRemote ? uid : null,
      status: 'waiting',
      roomId: sessionRef.id,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    tx.set(escalationRef, {
      ticketId,
      sessionId: sessionRef.id,
      fieldTechId: ticket.assignedTechId,
      status: 'waiting',
      priority: 'normal',
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    tx.update(ticketRef, {
      status: 'escalated',
      remoteTechId: isRemote ? uid : ticket.remoteTechId,
      activeSessionId: sessionRef.id,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
  });

  return { sessionId: sessionRef.id, roomId: sessionRef.id, escalationId: escalationRef.id };
});

/**
 * Callable: remote expert joins waiting session.
 */
exports.joinLiveSession = onCall(async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Sign in required.');
  }
  if (request.auth.token.role !== 'remote_tech') {
    throw new HttpsError('permission-denied', 'Remote expert role required.');
  }

  const { sessionId } = request.data || {};
  const sessionRef = db.collection('live_sessions').doc(sessionId);
  const snap = await sessionRef.get();
  if (!snap.exists) {
    throw new HttpsError('not-found', 'Session not found.');
  }

  await sessionRef.update({
    remoteTechId: request.auth.uid,
    status: 'active',
    joinedAt: admin.firestore.FieldValue.serverTimestamp(),
  });

  return { sessionId, roomId: snap.data().roomId };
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
  if (!ticketId) {
    throw new HttpsError('invalid-argument', 'ticketId required.');
  }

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
  const sessionRef = db.collection('live_sessions').doc(sessionId);
  const snap = await sessionRef.get();
  if (!snap.exists) {
    throw new HttpsError('not-found', 'Session not found.');
  }

  const session = snap.data();
  const uid = request.auth.uid;
  const role = request.auth.token.role || '';
  const tenantId = request.auth.token.tenantId || null;

  const isField = session.fieldTechId === uid;
  const isPartner = role === 'partner_dispatcher' && session.partnerId === tenantId;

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
app.use(cors({ origin: true }));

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
 */
app.post('/webhooks/mercury', express.json({ limit: '1mb' }), async (req, res) => {
  try {
    const rawBody = JSON.stringify(req.body);
    
    // In production, validate the webhook signature
    if (!mercuryClient.validateMercuryWebhook(req.headers, rawBody)) {
      return res.status(401).json({ ok: false, message: 'Invalid signature' });
    }

    const event = req.body;
    console.log('Received Mercury Webhook:', event.type, event.id);

    // Save event to Firestore for auditing/tracking
    const webhookRef = db.collection('mercury_webhooks').doc(event.id || Date.now().toString());
    await webhookRef.set({
      ...event,
      receivedAt: admin.firestore.FieldValue.serverTimestamp()
    });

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

  return handleLetaAgentChat(db, admin.auth(), payload);
});

// Removed (security): onboardEmployee let any signed-in user promote themselves to admin, and
// getWorkOrders returned mock data. Staff accounts are now created with staffInvite (see
// docs/platform/staff-console.md) and work orders live in the staff console dispatch module.
