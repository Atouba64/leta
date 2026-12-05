/**
 * Callable handlers for the Leta jobs platform, staff console and billing.
 * Contract: docs/platform/data-model.md. Business rules live in ./logic.js (unit-tested).
 */
const crypto = require('node:crypto');
const { HttpsError } = require('firebase-functions/v2/https');
const { FieldValue } = require('firebase-admin/firestore');
const logic = require('./logic');

const SITE_URL = () => (process.env.SITE_URL || 'https://leta.repair').replace(/\/+$/, '');
const autoApprove = () => process.env.AUTO_APPROVE_CLIENT_JOBS === 'true';

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function requireAuth(request) {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Please sign in first.');
  return request.auth;
}

function badRequest(message) {
  return new HttpsError('invalid-argument', message);
}

async function userProfile(db, uid) {
  const snap = await db.doc(`users/${uid}`).get();
  return snap.exists ? snap.data() : {};
}

/** App role: claims first (fast), the user doc as fallback right after signup. */
async function appRole(db, auth, profile) {
  if (auth.token.role) return auth.token.role;
  return (profile || (await userProfile(db, auth.uid))).role || null;
}

async function requireStaff(ctx, request, perm) {
  const auth = requireAuth(request);
  if (!ctx.core.can(auth.token, perm)) {
    throw new HttpsError('permission-denied', 'Your Leta staff title does not include this permission.');
  }
  const snap = await ctx.db.doc(`staff/${auth.uid}`).get();
  if (!snap.exists || snap.data().active !== true) throw new HttpsError('permission-denied', 'Your staff account is inactive.');
  return { auth, staff: snap.data() };
}

/** Staff (clients.manage) set users/{uid}.accountStatus = 'suspended': no posting, editing or applying. */
function assertNotSuspended(profile) {
  if (profile?.accountStatus === 'suspended') throw new HttpsError('permission-denied', 'This account is suspended — contact support.');
}

/**
 * Leta staff with jobs.publish may post through the client callables (no customer role needed,
 * 500-row batches, no active-job limit). The claim alone isn't enough — a deactivated staffer's ID
 * token keeps its perms for up to an hour — so an active staff/{uid} record is required too
 * (requireStaff throws permission-denied otherwise).
 */
async function isStaffPoster(ctx, request) {
  if (!ctx.core.can(request.auth.token, 'jobs.publish')) return false;
  await requireStaff(ctx, request, 'jobs.publish');
  return true;
}

/** Active-job limit for a poster; clientSaveJobs and clientJobAction must agree on it. */
function activeJobLimit(core, staffPoster, entitlements) {
  return staffPoster ? Infinity : core.limitFor(entitlements, 'clientActiveJobs');
}

async function audit(db, { actorId, actorTitle = null, action, target = null, details = null }) {
  await db.collection('audit_log').add({ actorId, actorTitle, action, target, details, at: FieldValue.serverTimestamp() });
}

/**
 * Write users/{uid}/notifications/{id} (inbox; onNotificationCreated pushes it to the user's devices).
 * `category` is a notificationPrefs key / Android channel (defaults from the type), `route` the mobile
 * app path, `url` the website path. Pass `id` for an idempotent write (an existing doc is left alone).
 */
async function notify(db, uid, notification) {
  if (!uid) return;
  const doc = {
    type: notification.type,
    title: logic.cleanText(notification.title, 160),
    body: logic.cleanText(notification.body || '', 600),
    category: notification.category || logic.notificationCategory(notification.type),
    route: notification.route || null,
    url: notification.url || null,
    jobId: notification.jobId || null,
    applicationId: notification.applicationId || null,
    supportTicketId: notification.supportTicketId || null,
    ...(notification.push === false ? { push: false } : {}),
    read: false,
    createdAt: FieldValue.serverTimestamp(),
  };
  const col = db.collection(`users/${uid}/notifications`);
  if (!notification.id) {
    await col.add(doc);
    return;
  }
  try {
    await col.doc(notification.id).create(doc);
  } catch (err) {
    if (err?.code !== 6 && err?.code !== 'already-exists') throw err; // ALREADY_EXISTS: delivered before
  }
}

const appPath = (prefix, id) => `${prefix}/${encodeURIComponent(id)}`;

/** Firebase Auth email of a user, or null (no account / no email). Never users/{uid}.email (owner-editable). */
async function authEmail(admin, uid) {
  if (!admin || !uid) return null;
  try {
    return (await admin.auth().getUser(uid)).email || null;
  } catch (err) {
    if (err?.code === 'auth/user-not-found') return null;
    throw err;
  }
}

async function getEntitlements(db, uid) {
  const snap = await db.doc(`entitlements/${uid}`).get();
  return snap.exists ? snap.data() : null;
}

/**
 * How a job write changed its boost, for syncBoostAddOns: the new featuredUntil when a parked boost
 * just started (logic.pendingBoostPatch), null when a running one was just parked
 * (logic.pauseBoostPatch), undefined when the boost wasn't touched.
 */
function boostChange(patch) {
  if (patch.boostPendingDays === null && patch.featuredUntil) return patch.featuredUntil;
  if (patch.featured === false && Number(patch.boostPendingDays) > 0) return null;
  return undefined;
}

/**
 * Keep the boost purchase records in entitlements/{uid}.addOns in step with the job docs. Records of
 * a boost that just started — { until: null, pending: true }, from the webhook or from a pause — get
 * the real end date; records of a boost that was just paused go back to pending. Best effort, after
 * the job write: the job doc is the source of truth for the boost.
 * @param {Map<string, string|null>} changes jobId → featuredUntil (ISO) if started, null if paused
 */
async function syncBoostAddOns(db, uid, changes) {
  if (!uid || !changes.size) return;
  const ref = db.doc(`entitlements/${uid}`);
  const now = Date.now();
  try {
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const addOns = snap.exists ? snap.data().addOns || [] : [];
      let changed = false;
      const next = addOns.map((a) => {
        if (!a || a.plan !== 'boost' || !changes.has(a.jobId)) return a;
        const until = changes.get(a.jobId);
        if (until && a.pending) {
          changed = true;
          const rest = { ...a };
          delete rest.pending;
          return { ...rest, until };
        }
        if (until === null && !a.pending && a.until && Date.parse(a.until) > now) {
          changed = true;
          return { ...a, until: null, pending: true };
        }
        return a;
      });
      if (changed) tx.update(ref, { addOns: next, updatedAt: FieldValue.serverTimestamp() });
    });
  } catch (err) {
    console.error('syncBoostAddOns failed', uid, [...changes.keys()], err);
  }
}

async function activeJobCount(db, uid) {
  const agg = await db.collection('jobs').where('clientId', '==', uid).where('status', 'in', logic.ACTIVE_STATUSES).count().get();
  return agg.data().count;
}

function validDocId(id) {
  return typeof id === 'string' && id.length > 0 && id.length <= 400 && /^[A-Za-z0-9_.:-]+$/.test(id) && !/^\.\.?$/.test(id);
}

function limitMessage(limit) {
  return `Your plan allows ${limit} active job${limit === 1 ? '' : 's'}. Close a job or upgrade to Business for unlimited postings.`;
}

/* ------------------------------------------------------------------ */
/* Client jobs                                                         */
/* ------------------------------------------------------------------ */

async function clientSaveJobs(ctx, request) {
  const { db, core } = ctx;
  const auth = requireAuth(request);
  const profile = await userProfile(db, auth.uid);
  assertNotSuspended(profile);
  const role = await appRole(db, auth, profile);
  const staffPoster = await isStaffPoster(ctx, request);
  if (role !== 'customer' && !staffPoster) {
    throw new HttpsError('permission-denied', 'Only client accounts can post jobs. Create an account with "I\'m hiring".');
  }

  const { jobs, publish = false } = request.data || {};
  if (!Array.isArray(jobs) || jobs.length === 0) throw badRequest('Send at least one job.');
  const entitlements = await getEntitlements(db, auth.uid);
  const batchLimit = staffPoster ? 500 : core.limitFor(entitlements, 'importRowsPerBatch');
  if (jobs.length > batchLimit) {
    throw new HttpsError('resource-exhausted', `You can save up to ${batchLimit} jobs at a time on your plan. Business allows 500.`, { code: 'batch_limit', limit: batchLimit });
  }
  const activeLimit = activeJobLimit(core, staffPoster, entitlements);
  const startActiveCount = publish && Number.isFinite(activeLimit) ? await activeJobCount(db, auth.uid) : 0;

  const posterName = profile.companyName || profile.displayName || null;
  const prepared = [];
  const errors = [];
  const seenIds = new Set();
  // errors[].code (stable, for the apps): 'validation' | 'duplicate' | 'not_editable' | 'active_limit'.
  // `message` stays the human-readable text the web shows.
  jobs.forEach((draft, index) => {
    let job;
    let id;
    try {
      job = logic.clientDraftToJob(core, draft, { uid: auth.uid, posterName });
      id = logic.clientJobId(core, auth.uid, draft, job);
    } catch (err) {
      errors.push({ index, code: 'validation', message: err.message });
      return;
    }
    // Two rows for one doc (same id, or an import repeating an external id) would both read the
    // same pre-write snapshot: the active-job count would be off and the last row would win silently.
    if (seenIds.has(id)) {
      errors.push({ index, code: 'duplicate', message: 'This job is already in this batch (same id or external id). Only the first copy was saved.' });
      return;
    }
    seenIds.add(id);
    prepared.push({ index, job, id });
  });
  if (!prepared.length) return { saved: [], errors };

  const refs = prepared.map((p) => db.collection('jobs').doc(p.id));
  const now = new Date();
  const nowIso = now.toISOString();

  // A transaction, not getAll + batch: each doc is replaced wholesale, so the server-owned fields
  // carried over from it (applicantCount, featured*, boostPendingDays) must not race applyToJob or
  // the Stripe webhook. Everything below may run more than once, so it only fills fresh locals.
  const outcome = await db.runTransaction(async (tx) => {
    const snaps = await tx.getAll(...refs);
    const saved = [];
    const skipped = [];
    const boostChanges = new Map();
    let activeCount = startActiveCount;

    prepared.forEach((p, i) => {
      let ref = refs[i];
      let existing = snaps[i].exists ? snaps[i].data() : null;
      if (existing && existing.clientId !== auth.uid) {
        // Someone else's id — never overwrite; create a fresh one instead.
        ref = db.collection('jobs').doc(`leta-client__${db.collection('jobs').doc().id}`);
        existing = null;
      }
      if (existing && !logic.CLIENT_EDITABLE_STATUSES.includes(existing.status)) {
        skipped.push({ index: p.index, code: 'not_editable', message: `This job is ${existing.status} and can no longer be edited.` });
        return;
      }

      let status = 'draft';
      if (publish) {
        const alreadyActive = existing && logic.ACTIVE_STATUSES.includes(existing.status);
        if (alreadyActive || activeCount < activeLimit) {
          status = autoApprove() ? 'open' : 'pending_review';
          if (!alreadyActive) activeCount += 1;
        } else {
          skipped.push({ index: p.index, code: 'active_limit', limit: activeLimit, message: `Saved as a draft. ${limitMessage(activeLimit)}` });
        }
      }

      const job = { ...p.job, id: ref.id, status };
      job.contentHash = core.contentHash(job);
      // Auto-approved straight to 'open': a boost bought while the job was in review starts now.
      // A live job edited back into review or to a draft: its running boost pauses until it is open again.
      let boost = {};
      if (existing) boost = status === 'open' ? logic.pendingBoostPatch(existing, now) : logic.pauseBoostPatch(existing, now);
      const change = boostChange(boost);
      if (change !== undefined) boostChanges.set(ref.id, change);
      tx.set(ref, {
        ...job,
        postedAt: status === 'open' ? nowIso : existing?.postedAt || job.postedAt,
        featured: existing?.featured || false,
        featuredUntil: existing?.featuredUntil || null,
        ...(existing?.boostPendingDays ? { boostPendingDays: existing.boostPendingDays } : {}),
        ...boost,
        applicantCount: existing?.applicantCount || 0,
        submittedAt: status === 'pending_review' ? nowIso : existing?.submittedAt || null,
        createdAt: existing?.createdAt || FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
      saved.push({ index: p.index, id: ref.id, status });
    });
    return { saved, skipped, boostChanges };
  });

  await syncBoostAddOns(db, auth.uid, outcome.boostChanges);
  return { saved: outcome.saved, errors: [...errors, ...outcome.skipped] };
}

async function clientJobAction(ctx, request) {
  const { db, core } = ctx;
  const auth = requireAuth(request);
  const { id, action } = request.data || {};
  if (!validDocId(id)) throw badRequest('A valid job id is required.');
  // Same caller gate as clientSaveJobs, for every action. Jobs a staffer posted are owned by their uid,
  // so without it a deactivated staffer — stale staff token (isStaffPoster → requireStaff refuses it)
  // or the staff_inactive token they get on their next sign-in — could still close, reopen or delete them.
  const profile = await userProfile(db, auth.uid);
  assertNotSuspended(profile);
  const role = await appRole(db, auth, profile);
  const staffPoster = await isStaffPoster(ctx, request);
  if (role !== 'customer' && !staffPoster) {
    throw new HttpsError('permission-denied', 'Only client accounts can manage jobs.');
  }
  const ref = db.doc(`jobs/${id}`);
  const now = new Date();

  // Read → write in one transaction: a boost the Stripe webhook parks on this job at the same moment
  // is then either seen (and started) here, or the webhook sees the job already open.
  const result = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new HttpsError('not-found', 'Job not found.');
    const job = snap.data();
    if (job.clientId !== auth.uid) throw new HttpsError('permission-denied', 'This is not your job.');

    let status;
    try {
      status = logic.clientActionStatus(action, job.status, { autoApprove: autoApprove() });
    } catch (err) {
      throw new HttpsError('failed-precondition', err.message);
    }

    if (status === null) {
      // A draft can still carry a parked, paid boost (saved back to draft while in review).
      if (Number(job.boostPendingDays) > 0) {
        throw new HttpsError('failed-precondition', 'This draft has a paid boost waiting to start. Publish it instead, or contact support.');
      }
      tx.delete(ref);
      return { status: 'deleted' };
    }
    const goesActive = logic.ACTIVE_STATUSES.includes(status) && !logic.ACTIVE_STATUSES.includes(job.status);
    if (goesActive) {
      if (logic.isPastExpiry(job, now)) {
        throw new HttpsError('failed-precondition', "This job's closing date has passed. Edit the job and pick a new date before publishing it again.");
      }
      // Same staff/plan treatment as clientSaveJobs.
      const limit = activeJobLimit(core, staffPoster, staffPoster ? null : await getEntitlements(db, auth.uid));
      if (Number.isFinite(limit) && (await activeJobCount(db, auth.uid)) >= limit) {
        throw new HttpsError('resource-exhausted', limitMessage(limit), { code: 'active_limit', limit });
      }
    }
    const patch = { status, updatedAt: FieldValue.serverTimestamp() };
    if (goesActive) patch.closedReason = null; // e.g. 'expired' from housekeeping no longer applies
    // Going open starts a parked boost; closing a live job pauses its running boost.
    if (status === 'open') Object.assign(patch, { postedAt: now.toISOString() }, logic.pendingBoostPatch(job, now));
    else Object.assign(patch, logic.pauseBoostPatch(job, now));
    if (status === 'pending_review') patch.submittedAt = now.toISOString();
    tx.update(ref, patch);
    return { status, boost: boostChange(patch) };
  });

  if (result.boost !== undefined) await syncBoostAddOns(db, auth.uid, new Map([[id, result.boost]]));
  return { id, status: result.status };
}

/* ------------------------------------------------------------------ */
/* Applications                                                        */
/* ------------------------------------------------------------------ */

async function applyToJob(ctx, request) {
  const { db, core } = ctx;
  const auth = requireAuth(request);
  const profile = await userProfile(db, auth.uid);
  assertNotSuspended(profile);
  const role = await appRole(db, auth, profile);
  if (role !== 'field_tech') {
    throw new HttpsError('permission-denied', 'Sign in with a technician account to apply.');
  }
  const { jobId } = request.data || {};
  if (!validDocId(jobId)) throw badRequest('A valid jobId is required.');
  let input;
  try {
    input = logic.sanitizeApplicationInput(request.data || {});
  } catch (err) {
    throw badRequest(err.message);
  }

  const jobRef = db.doc(`jobs/${jobId}`);
  const appRef = db.doc(`applications/${jobId}__${auth.uid}`);
  const entitlements = await getEntitlements(db, auth.uid);

  const result = await db.runTransaction(async (tx) => {
    const [jobSnap, appSnap] = await Promise.all([tx.get(jobRef), tx.get(appRef)]);
    if (!jobSnap.exists) throw new HttpsError('not-found', 'This job no longer exists.');
    const job = jobSnap.data();
    if (!core.isListable(job)) throw new HttpsError('failed-precondition', 'This job is no longer accepting applications.');
    if (job.applyMode !== core.APPLY_MODES.LETA) {
      throw new HttpsError('failed-precondition', `Apply for this job on ${job.sourceName || 'the source platform'}.`);
    }
    if (job.clientId && job.clientId === auth.uid) throw new HttpsError('failed-precondition', "You can't apply to your own job.");
    const previous = appSnap.exists ? appSnap.data() : null;
    if (previous && previous.status !== 'withdrawn') throw new HttpsError('already-exists', 'You already applied to this job.');

    const now = FieldValue.serverTimestamp();
    tx.set(appRef, {
      jobId,
      jobTitle: job.title,
      techId: auth.uid,
      techName: logic.cleanText(profile.displayName || auth.token.name || 'Technician', 120),
      techSkills: Array.isArray(profile.skills) ? profile.skills.slice(0, 20) : [],
      techState: profile.state || null,
      // Snapshot for the client's applicant card (users/{uid} isn't readable by clients).
      techCity: logic.cleanText(typeof profile.city === 'string' ? profile.city : '', 80) || null,
      techCertifications: logic.cleanStringList(profile.certifications, 20, 80),
      techVerified: profile.verified === true,
      techPro: core.activePlans(entitlements).includes('pro'),
      clientId: job.clientId || null,
      ...input,
      status: 'submitted',
      history: [{ status: 'submitted', by: 'tech', at: new Date().toISOString() }],
      createdAt: previous?.createdAt || now,
      updatedAt: now,
    });
    if (!previous) tx.update(jobRef, { applicantCount: FieldValue.increment(1) });
    return { job };
  });

  await notify(db, result.job.clientId, {
    type: 'application.new',
    title: `New applicant for “${result.job.title}”`,
    body: input.note ? input.note.slice(0, 200) : 'Open your client portal to review them.',
    category: 'applications',
    route: appPath('/applicants', appRef.id),
    jobId,
    applicationId: appRef.id,
    url: '/app/client/#applicants',
  });
  return { applicationId: appRef.id };
}

const APPLICATION_MESSAGES = {
  shortlisted: (t) => [`You're shortlisted for “${t}”`, 'The client may reach out soon.'],
  hired: (t) => [`You got the job: “${t}”`, 'Check your applications for next steps.'],
  declined: (t) => [`Update on “${t}”`, 'The client went with someone else this time.'],
};

async function updateApplication(ctx, request) {
  const { db, core, admin } = ctx;
  const auth = requireAuth(request);
  const { applicationId, status } = request.data || {};
  if (!validDocId(applicationId)) throw badRequest('A valid applicationId is required.');
  if (!logic.APPLICATION_STATUSES.includes(status)) throw badRequest('Unknown status.');
  assertNotSuspended(await userProfile(db, auth.uid));
  const ref = db.doc(`applications/${applicationId}`);
  const snap = await ref.get();
  if (!snap.exists) throw new HttpsError('not-found', 'Application not found.');
  const app = snap.data();

  let actor = null;
  let staffRecord = null;
  if (app.techId === auth.uid) actor = 'tech';
  else if (app.clientId && app.clientId === auth.uid) actor = 'client';
  else if (core.can(auth.token, 'applications.manage')) {
    ({ staff: staffRecord } = await requireStaff(ctx, request, 'applications.manage'));
    actor = 'staff';
  }
  if (!actor) throw new HttpsError('permission-denied', 'You cannot change this application.');
  if (!logic.canTransitionApplication(actor, app.status, status)) {
    throw new HttpsError('failed-precondition', `Can't move an application from ${app.status} to ${status}.`);
  }

  const patch = {
    status,
    updatedAt: FieldValue.serverTimestamp(),
    history: FieldValue.arrayUnion({ status, by: actor, at: new Date().toISOString() }),
  };
  if (status === 'hired') {
    // After a hire both sides get each other's contact details (privacy.html#sharing). Auth emails,
    // never users/{uid}.email, which the owner can set to anything.
    const [techProfile, clientProfile, techEmail, clientEmail] = await Promise.all([
      userProfile(db, app.techId),
      app.clientId ? userProfile(db, app.clientId) : {},
      authEmail(admin, app.techId),
      authEmail(admin, app.clientId),
    ]);
    patch.contact = logic.hireContact({ application: app, techProfile, clientProfile, techEmail, clientEmail });
  } else if (app.status === 'hired') {
    patch.contact = FieldValue.delete(); // staff moved it out of hired
  }
  await ref.update(patch);

  if (actor === 'tech') {
    await notify(db, app.clientId, {
      type: 'application.withdrawn',
      title: `${app.techName} withdrew from “${app.jobTitle}”`,
      category: 'applications',
      route: appPath('/applicants', applicationId),
      jobId: app.jobId,
      applicationId,
      url: '/app/client/#applicants',
    });
  } else if (APPLICATION_MESSAGES[status]) {
    const [title, body] = APPLICATION_MESSAGES[status](app.jobTitle);
    await notify(db, app.techId, {
      type: `application.${status}`,
      title,
      body,
      category: 'applications',
      route: appPath('/work/applications', applicationId),
      jobId: app.jobId,
      applicationId,
      url: '/app/tech/#applications',
    });
  }
  if (actor === 'staff') {
    await audit(db, { actorId: auth.uid, actorTitle: staffRecord.title, action: 'application.update', target: applicationId, details: { from: app.status, to: status } });
  }
  return { applicationId, status };
}

/* ------------------------------------------------------------------ */
/* Staff: moderation & publishing                                      */
/* ------------------------------------------------------------------ */

async function staffModerateJob(ctx, request) {
  const { db } = ctx;
  const { auth, staff } = await requireStaff(ctx, request, 'jobs.moderate');
  const { id, action, reason } = request.data || {};
  if (!validDocId(id)) throw badRequest('A valid job id is required.');
  const ref = db.doc(`jobs/${id}`);
  // Transaction: approving starts a boost the Stripe webhook may be parking on this job right now
  // (and rejecting/closing a live job pauses the boost it is running).
  const { job, patch } = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new HttpsError('not-found', 'Job not found.');
    const current = snap.data();
    let next;
    try {
      next = logic.moderationPatch(action, current, { actorUid: auth.uid, reason });
    } catch (err) {
      throw new HttpsError('failed-precondition', err.message);
    }
    tx.update(ref, { ...next, updatedAt: FieldValue.serverTimestamp() });
    return { job: current, patch: next };
  });
  const boost = boostChange(patch);
  if (boost !== undefined && job.clientId) await syncBoostAddOns(db, job.clientId, new Map([[id, boost]]));
  await audit(db, { actorId: auth.uid, actorTitle: staff.title, action: `job.${action}`, target: id, details: { reason: patch.moderation.reason, from: job.status } });

  if (job.clientId && action === 'approve') {
    await notify(db, job.clientId, { type: 'job.approved', title: `Your job is live: “${job.title}”`, category: 'my_jobs', route: appPath('/client', id), jobId: id, url: `/jobs.html#job=${encodeURIComponent(id)}` });
  } else if (job.clientId && action === 'reject') {
    await notify(db, job.clientId, { type: 'job.rejected', title: `Your job needs changes: “${job.title}”`, body: patch.moderation.reason || 'Contact support for details.', category: 'my_jobs', route: appPath('/client', id), jobId: id, url: '/app/client/#jobs' });
  }
  return { id, status: patch.status || job.status, featured: patch.featured ?? job.featured ?? false };
}

async function staffPublishJob(ctx, request) {
  const { db, core } = ctx;
  const { auth, staff } = await requireStaff(ctx, request, 'jobs.publish');
  const input = request.data?.job;
  if (!input || typeof input !== 'object') throw badRequest('job is required.');
  const applyMode = Object.values(core.APPLY_MODES).includes(input.applyMode) ? input.applyMode : core.APPLY_MODES.LETA;
  const job = core.createJob({
    ...input,
    id: undefined,
    sourceId: 'leta',
    sourceName: 'Leta',
    sourceCategory: 'leta',
    applyMode,
    status: 'open',
    visibility: input.visibility === 'private' ? 'private' : 'public',
    featured: false,
    featuredUntil: null,
    postedAt: new Date().toISOString(),
  });
  if (applyMode === core.APPLY_MODES.LETA) job.externalUrl = null;
  const { ok, errors } = core.validateJob(job);
  if (!ok) throw badRequest(errors.join('; '));
  const id = core.jobDocId('leta', core.fnv1a64(`${auth.uid}|${job.title}|${Date.now()}`));
  job.id = id;
  job.contentHash = core.contentHash(job);
  await db.doc(`jobs/${id}`).set({
    ...job,
    applicantCount: 0,
    createdBy: auth.uid,
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  });
  await audit(db, { actorId: auth.uid, actorTitle: staff.title, action: 'job.publish', target: id, details: { title: job.title } });
  return { id };
}

/* ------------------------------------------------------------------ */
/* Staff: accounts                                                     */
/* ------------------------------------------------------------------ */

function staffEmailAllowed(email) {
  const domains = (process.env.STAFF_EMAIL_DOMAINS || '').split(',').map((d) => d.trim().toLowerCase()).filter(Boolean);
  return !domains.length || domains.includes(email.split('@')[1].toLowerCase());
}

function staffClaims(core, title) {
  return { role: 'staff', staffTitle: title, perms: core.permsForTitle(title) };
}

/**
 * Take over an Auth account Leta didn't create: random password nobody knows, every non-password
 * provider (Google, phone…) and second factor removed, email marked unverified, refresh tokens revoked.
 * Must run *before* staff claims are set. Exported for scripts/staff/bootstrap-founder.mjs, which has
 * the same "existing account" case. `admin` is a firebase-admin namespace (needs admin.auth()).
 */
async function resetForeignCredentials(admin, user, displayName) {
  const providers = [...new Set((user.providerData || []).map((p) => p.providerId).filter((p) => p && p !== 'password'))];
  await admin.auth().updateUser(user.uid, {
    password: crypto.randomBytes(32).toString('base64url'),
    emailVerified: false,
    displayName,
    ...(providers.length ? { providersToUnlink: providers } : {}),
    ...(user.multiFactor?.enrolledFactors?.length ? { multiFactor: { enrolledFactors: null } } : {}),
  });
  await admin.auth().revokeRefreshTokens(user.uid);
}

async function staffInvite(ctx, request) {
  const { db, core, admin } = ctx;
  const { auth, staff: actor } = await requireStaff(ctx, request, 'staff.manage');
  const email = String(request.data?.email || '').trim().toLowerCase();
  const name = logic.cleanText(request.data?.name, 120);
  const title = request.data?.title;
  if (!logic.isEmail(email)) throw badRequest('A valid email is required.');
  if (!name) throw badRequest('Name is required.');
  if (!core.isStaffTitle(title)) throw badRequest('Unknown staff title.');
  if (!core.canAssignTitle(auth.token, title)) throw new HttpsError('permission-denied', 'You can only grant titles with permissions you already have.');
  if (!staffEmailAllowed(email)) throw new HttpsError('failed-precondition', `Staff accounts must use a company email (${process.env.STAFF_EMAIL_DOMAINS}).`);

  let user = null;
  let created = false;
  let profile = {};
  try {
    user = await admin.auth().getUserByEmail(email);
  } catch (err) {
    if (err.code !== 'auth/user-not-found') throw err;
  }
  if (user) {
    profile = await userProfile(db, user.uid);
    if (APP_ROLES.includes(profile.role)) {
      throw new HttpsError('failed-precondition', 'That email already has a Leta client or technician account. Staff accounts are kept separate — use a work email.');
    }
    // Existing staff (active or not, including yourself) change title/status only through staffUpdate,
    // which enforces the no-self-change, title-ceiling and last-active-founder guards.
    if ((await db.doc(`staff/${user.uid}`).get()).exists) {
      throw new HttpsError('already-exists', 'That email is already a Leta staff account. Change its title or status in Staff & titles instead.');
    }
    // Leta didn't create this account, and signup doesn't prove ownership of the address, so whoever
    // did may hold its password or a linked provider. Wipe every credential and revoke sessions
    // *before* granting staff claims; the invitee sets a password from the setup email.
    await resetForeignCredentials(admin, user, name);
  } else {
    user = await admin.auth().createUser({ email, displayName: name, emailVerified: false, disabled: false });
    created = true;
  }

  await admin.auth().setCustomUserClaims(user.uid, staffClaims(core, title));
  const batch = db.batch();
  batch.set(db.doc(`staff/${user.uid}`), {
    uid: user.uid, email, name, title, active: true, invitedBy: auth.uid,
    createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
  }, { merge: true });
  batch.set(db.doc(`users/${user.uid}`), {
    role: 'staff', email, displayName: name,
    ...(profile.createdAt ? {} : { createdAt: FieldValue.serverTimestamp() }),
  }, { merge: true });
  await batch.commit();
  await audit(db, { actorId: auth.uid, actorTitle: actor.title, action: 'staff.invite', target: user.uid, details: { email, title, created } });
  return { uid: user.uid, created };
}

async function staffUpdate(ctx, request) {
  const { db, core, admin } = ctx;
  const { auth, staff: actor } = await requireStaff(ctx, request, 'staff.manage');
  const { uid, title, active } = request.data || {};
  if (!validDocId(uid)) throw badRequest('uid is required.');
  if (uid === auth.uid) throw new HttpsError('failed-precondition', 'Ask another founder to change your own access.');
  const ref = db.doc(`staff/${uid}`);
  const snap = await ref.get();
  if (!snap.exists) throw new HttpsError('not-found', 'Staff member not found.');
  const target = snap.data();
  if (!core.canAssignTitle(auth.token, target.title)) throw new HttpsError('permission-denied', 'You cannot manage someone with more access than you.');

  const nextTitle = title ?? target.title;
  const nextActive = typeof active === 'boolean' ? active : target.active;
  if (!core.isStaffTitle(nextTitle)) throw badRequest('Unknown staff title.');
  if (title && !core.canAssignTitle(auth.token, title)) throw new HttpsError('permission-denied', 'You can only grant titles with permissions you already have.');

  const losesFounder = target.title === 'founder' && target.active && (nextTitle !== 'founder' || !nextActive);
  if (losesFounder) {
    const founders = await db.collection('staff').where('title', '==', 'founder').where('active', '==', true).count().get();
    if (founders.data().count <= 1) throw new HttpsError('failed-precondition', 'Leta must keep at least one active founder.');
  }

  await admin.auth().setCustomUserClaims(uid, nextActive ? staffClaims(core, nextTitle) : { role: 'staff_inactive' });
  await admin.auth().revokeRefreshTokens(uid);
  await ref.update({ title: nextTitle, active: nextActive, updatedAt: FieldValue.serverTimestamp(), updatedBy: auth.uid });
  await audit(db, { actorId: auth.uid, actorTitle: actor.title, action: 'staff.update', target: uid, details: { from: { title: target.title, active: target.active }, to: { title: nextTitle, active: nextActive } } });
  return { uid, title: nextTitle, active: nextActive };
}

/* ------------------------------------------------------------------ */
/* Billing (Stripe Checkout + Billing portal + webhook)                */
/* ------------------------------------------------------------------ */

function portalPathFor(plan) {
  return plan.audience === 'technician' ? '/app/tech/' : '/app/client/';
}

async function ensureStripeCustomer(ctx, auth) {
  const { db, stripe } = ctx;
  const ref = db.doc(`entitlements/${auth.uid}`);
  const snap = await ref.get();
  if (snap.exists && snap.data().stripeCustomerId) return snap.data().stripeCustomerId;
  const customer = await stripe.customers.create({ email: auth.token.email || undefined, metadata: { uid: auth.uid } });
  await ref.set({ stripeCustomerId: customer.id, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  return customer.id;
}

async function createCheckoutSession(ctx, request) {
  const { db, core, stripe } = ctx;
  const auth = requireAuth(request);
  const { planId, jobId } = request.data || {};
  if (!core.CHECKOUT_PLAN_IDS.includes(planId)) throw badRequest('Unknown plan.');
  const plan = core.PLANS[planId];
  const price = process.env[plan.stripePriceEnv];
  if (!stripe || !price) throw new HttpsError('failed-precondition', 'Payments are coming soon — this plan is not available yet.');

  const metadata = { uid: auth.uid, planId };
  if (planId === 'client_boost') {
    if (!validDocId(jobId)) throw badRequest('Choose the job to boost.');
    const job = (await db.doc(`jobs/${jobId}`).get()).data();
    if (!job || job.clientId !== auth.uid) throw new HttpsError('permission-denied', 'You can only boost your own jobs.');
    if (!['open', 'pending_review'].includes(job.status)) throw new HttpsError('failed-precondition', 'Only live or in-review jobs can be boosted.');
    metadata.jobId = jobId;
  }

  const customer = await ensureStripeCustomer(ctx, auth);
  const base = `${SITE_URL()}${portalPathFor(plan)}`;
  const session = await stripe.checkout.sessions.create({
    mode: plan.mode,
    customer,
    client_reference_id: auth.uid,
    line_items: [{ price, quantity: 1 }],
    allow_promotion_codes: true,
    metadata,
    ...(plan.mode === 'subscription' ? { subscription_data: { metadata } } : { payment_intent_data: { metadata } }),
    success_url: `${base}?checkout=success&plan=${encodeURIComponent(planId)}#billing`,
    cancel_url: `${base}?checkout=cancelled#billing`,
  });
  return { url: session.url };
}

async function createBillingPortalSession(ctx, request) {
  const { db, stripe } = ctx;
  const auth = requireAuth(request);
  if (!stripe) throw new HttpsError('failed-precondition', 'Billing is not configured yet.');
  const ent = await getEntitlements(db, auth.uid);
  if (!ent?.stripeCustomerId) throw new HttpsError('failed-precondition', 'You have no billing history yet.');
  const role = auth.token.role === 'field_tech' ? '/app/tech/' : '/app/client/';
  const session = await stripe.billingPortal.sessions.create({ customer: ent.stripeCustomerId, return_url: `${SITE_URL()}${role}#billing` });
  return { url: session.url };
}

/**
 * Record a subscription's *current* Stripe state on entitlements/{uid}. uid comes from the metadata
 * set at checkout; the plan comes only from the price it is billed at now (logic.subscriptionPlanId),
 * so Billing Portal plan switches are honoured in both directions.
 */
async function applySubscription(ctx, subscription) {
  const { db, core } = ctx;
  const uid = subscription?.metadata?.uid;
  if (!uid || !subscription.id) return false;
  const planId = logic.subscriptionPlanId(core.PLANS, subscription, process.env);
  const plan = planId ? core.PLANS[planId] : null;
  if (!plan) console.warn('applySubscription: no Leta plan for the price(s) of', subscription.id);
  const ref = db.doc(`entitlements/${uid}`);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const existing = snap.exists ? snap.data() : {};
    const known = existing.subscriptions || {};
    let subscriptions;
    if (plan) {
      subscriptions = {
        ...known,
        [subscription.id]: {
          plan: plan.grants,
          planId,
          status: subscription.status,
          currentPeriodEnd: logic.subscriptionPeriodEnd(subscription),
          cancelAtPeriodEnd: Boolean(subscription.cancel_at_period_end),
        },
      };
    } else if (known[subscription.id]) {
      // Switched to a price Leta doesn't map (or its STRIPE_PRICE_* env is missing): it must stop
      // granting the plan it had — never fall back to the checkout-time metadata.planId.
      subscriptions = { ...known };
      delete subscriptions[subscription.id];
    } else {
      return false;
    }
    const next = logic.computeEntitlements(existing, subscriptions);
    tx.set(ref, {
      ...next,
      // set+merge deep-merges maps, so a dropped subscription has to be deleted explicitly.
      subscriptions: plan ? next.subscriptions : { ...next.subscriptions, [subscription.id]: FieldValue.delete() },
      stripeCustomerId: existing.stripeCustomerId || (typeof subscription.customer === 'string' ? subscription.customer : null),
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    return true;
  });
}

async function applyOneOffPurchase(ctx, session) {
  const { db, core } = ctx;
  const { uid, planId, jobId } = session.metadata || {};
  const plan = core.PLANS[planId];
  if (!uid || !plan || session.payment_status !== 'paid') return false;
  const entRef = db.doc(`entitlements/${uid}`);

  if (planId === 'client_boost' && jobId) {
    const days = plan.boostDays || 14;
    const jobRef = db.doc(`jobs/${jobId}`);
    await db.runTransaction(async (tx) => {
      const [jobSnap, entSnap] = await Promise.all([tx.get(jobRef), tx.get(entRef)]);
      const addOnsBefore = entSnap.exists ? entSnap.data().addOns || [] : [];
      // Already recorded (a retried delivery whose marker write failed): don't add the days twice.
      if (addOnsBefore.some((a) => a?.sessionId === session.id)) return;
      let addOn = { plan: 'boost', until: new Date(Date.now() + days * 864e5).toISOString(), jobId, sessionId: session.id };
      const job = jobSnap.exists ? jobSnap.data() : null;
      if (job && job.clientId === uid) {
        if (job.status === 'open') {
          // Live: the paid days start now, or are added to a boost that is still running.
          const { featuredUntil } = logic.pendingBoostPatch({ boostPendingDays: days, featured: job.featured, featuredUntil: job.featuredUntil });
          addOn = { ...addOn, until: featuredUntil };
          tx.update(jobRef, { featured: true, featuredUntil, updatedAt: FieldValue.serverTimestamp() });
        } else {
          // Not live yet (in review, rejected, closed…): park the paid days; they start when the job
          // goes open (logic.pendingBoostPatch on approve / publish / reopen / auto-approve).
          tx.update(jobRef, { boostPendingDays: (Number(job.boostPendingDays) || 0) + days, updatedAt: FieldValue.serverTimestamp() });
          addOn = { ...addOn, until: null, pending: true };
        }
      }
      tx.set(entRef, { addOns: addOnsBefore.concat(addOn), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    });
    return true;
  }

  if (planId === 'verified_badge') {
    const batch = db.batch();
    batch.set(entRef, { verifiedReview: { status: 'paid', paidAt: new Date().toISOString(), sessionId: session.id }, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    batch.set(db.doc(`users/${uid}`), { vetting: { status: 'requested', requestedAt: new Date().toISOString(), source: 'verified_badge' } }, { merge: true });
    await batch.commit();
    await notify(db, uid, { type: 'verified.requested', title: 'Leta Verified review started', body: 'Our team will review your profile and documents within 3 business days.', category: 'account', route: '/account/plan', url: '/app/tech/#profile' });
    return true;
  }
  return false;
}

/**
 * Idempotent Stripe event processing. Returns a short string describing what happened.
 */
async function handleStripeEvent(ctx, event) {
  const marker = ctx.db.doc(`stripe_events/${event.id}`);
  if ((await marker.get()).exists) return 'duplicate';
  // Mark only after success so Stripe's retries re-run failed events. Handlers are idempotent.
  const result = await processStripeEvent(ctx, event);
  await marker.set({ type: event.type, result, processedAt: FieldValue.serverTimestamp() });
  return result;
}

async function processStripeEvent(ctx, event) {
  const { db, stripe } = ctx;
  const object = event.data.object;
  switch (event.type) {
    case 'checkout.session.completed':
    case 'checkout.session.async_payment_succeeded': {
      if (object.mode === 'subscription' && object.subscription) {
        const sub = await stripe.subscriptions.retrieve(typeof object.subscription === 'string' ? object.subscription : object.subscription.id);
        if (!sub.metadata?.uid && object.metadata?.uid) sub.metadata = { ...sub.metadata, ...object.metadata };
        return (await applySubscription(ctx, sub)) ? 'subscription' : 'ignored';
      }
      return (await applyOneOffPurchase(ctx, object)) ? 'purchase' : 'ignored';
    }
    case 'customer.subscription.created':
    case 'customer.subscription.updated':
    case 'customer.subscription.deleted': {
      // Stripe doesn't order events and retries failed deliveries, so the event's snapshot may be
      // stale (a late past_due after the renewal succeeded, an update after the cancellation…).
      // Apply the subscription as it is now; retrieve also returns cancelled subscriptions.
      const sub = await stripe.subscriptions.retrieve(object.id);
      if (!sub.metadata?.uid && object.metadata?.uid) sub.metadata = { ...sub.metadata, uid: object.metadata.uid };
      return (await applySubscription(ctx, sub)) ? 'subscription' : 'ignored';
    }
    case 'payment_intent.succeeded': {
      const ticketId = object.metadata?.ticketId;
      if (ticketId && validDocId(ticketId)) {
        await db.doc(`tickets/${ticketId}`).update({
          'payment.status': 'paid',
          'payment.paidAt': FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        });
        return 'ticket-paid';
      }
      return 'ignored';
    }
    default:
      return 'ignored';
  }
}

/* ------------------------------------------------------------------ */
/* Claims sync & housekeeping                                          */
/* ------------------------------------------------------------------ */

const APP_ROLES = ['customer', 'field_tech', 'remote_tech', 'partner_dispatcher'];

/** Desired custom claims for a user doc, or null to leave claims untouched (staff). */
function claimsForUserDoc(uid, data, currentClaims = {}) {
  if (currentClaims.role === 'staff' || currentClaims.role === 'staff_inactive' || data?.role === 'staff') return null;
  if (!APP_ROLES.includes(data?.role)) return {};
  return { role: data.role, tenantId: data.role === 'partner_dispatcher' ? `partner_${uid}` : null };
}

async function syncUserRoleClaims(ctx, event) {
  const { admin } = ctx;
  const after = event.data?.after;
  if (!after?.exists) return 'deleted';
  const before = event.data?.before;
  const data = after.data();
  if (before?.exists && before.data().role === data.role) return 'unchanged';
  const uid = event.params.userId;
  let user;
  try {
    user = await admin.auth().getUser(uid);
  } catch (err) {
    // Profile docs without a sign-in (deleted accounts, seeded demo profiles): nothing to sync.
    if (err?.code === 'auth/user-not-found') return 'no-auth-user';
    throw err;
  }
  const desired = claimsForUserDoc(uid, data, user.customClaims || {});
  if (desired === null) return 'staff';
  const current = user.customClaims || {};
  if (current.role === desired.role && (current.tenantId ?? null) === (desired.tenantId ?? null)) return 'same';
  await admin.auth().setCustomUserClaims(uid, desired);
  return desired.role || 'cleared';
}

async function housekeeping(ctx) {
  const { db } = ctx;
  const now = new Date();
  const nowIso = now.toISOString();
  let unfeatured = 0;
  let expired = 0;
  // Range filters only match string values, so jobs without an expiry are never touched.
  // 2 × 200 updates stays under the 500-writes-per-batch limit; the next daily run picks up the rest.
  const featured = await db.collection('jobs').where('featured', '==', true).where('featuredUntil', '<', nowIso).limit(200).get();
  const expiring = await db.collection('jobs').where('status', '==', 'open').where('expiresAt', '<', nowIso).limit(200).get();
  const batch = db.batch();
  const pausedByClient = new Map(); // clientId → Map(jobId → null), for syncBoostAddOns
  featured.forEach((d) => { batch.update(d.ref, { featured: false, updatedAt: FieldValue.serverTimestamp() }); unfeatured += 1; });
  expiring.forEach((d) => {
    // Closing a live job pauses its running boost (logic.pauseBoostPatch); a reopen restarts the rest.
    const job = d.data();
    const pause = logic.pauseBoostPatch(job, now);
    batch.update(d.ref, { status: 'closed', closedReason: 'expired', ...pause, updatedAt: FieldValue.serverTimestamp() });
    if (pause.boostPendingDays && job.clientId) {
      if (!pausedByClient.has(job.clientId)) pausedByClient.set(job.clientId, new Map());
      pausedByClient.get(job.clientId).set(d.id, null);
    }
    expired += 1;
  });
  if (unfeatured || expired) await batch.commit();
  for (const [uid, changes] of pausedByClient) await syncBoostAddOns(db, uid, changes);
  return { unfeatured, expired };
}

/* ------------------------------------------------------------------ */
/* Support replies → requester notification (and push)                 */
/* ------------------------------------------------------------------ */

/**
 * Trigger body for support_tickets/{ticketId}/messages/{messageId} (created): a staff reply notifies the
 * requester once (deterministic notification id, so a re-delivered event doesn't notify twice).
 */
async function onSupportMessageCreated(ctx, event) {
  const { db } = ctx;
  const msg = event.data?.data?.();
  if (!msg || msg.senderRole !== 'staff') return 'ignored';
  const { ticketId, messageId } = event.params;
  const snap = await db.doc(`support_tickets/${ticketId}`).get();
  const ticket = snap.exists ? snap.data() : null;
  if (!ticket?.requesterId || ticket.requesterId === msg.senderId) return 'no-requester';
  await notify(db, ticket.requesterId, {
    id: `support-${ticketId}-${messageId}`.slice(0, 1400),
    type: 'support.reply',
    title: `Leta support replied: “${logic.cleanText(ticket.subject, 120) || 'your request'}”`,
    body: logic.cleanText(msg.body, 200),
    category: 'support',
    route: appPath('/account/support', ticketId),
    supportTicketId: ticketId,
    jobId: ticket.jobId || null,
    // Only the client portal has a support page on the web.
    url: ticket.requesterRole === 'customer' ? `/app/client/#support/${encodeURIComponent(ticketId)}` : null,
  });
  return 'notified';
}

module.exports = {
  applyToJob,
  audit,
  authEmail,
  claimsForUserDoc,
  clientJobAction,
  clientSaveJobs,
  createBillingPortalSession,
  createCheckoutSession,
  handleStripeEvent,
  housekeeping,
  notify,
  onSupportMessageCreated,
  requireAuth,
  requireStaff,
  resetForeignCredentials,
  staffInvite,
  staffModerateJob,
  staffPublishJob,
  staffUpdate,
  syncUserRoleClaims,
  updateApplication,
};
