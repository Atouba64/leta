/**
 * Pure business rules for the Leta platform backend (no Firebase calls → unit-testable).
 * Contract: docs/platform/data-model.md
 */

const EMAIL_RE = /^[^\s@<>()[\]\\,;:"]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,24}$/;

function isEmail(value) {
  return typeof value === 'string' && value.length <= 254 && EMAIL_RE.test(value.trim());
}

function cleanText(value, max) {
  if (value == null) return '';
  return String(value).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim().slice(0, max);
}

/**
 * Up to `maxItems` distinct, non-empty cleaned strings (each ≤ `maxLen`). Accepts an array or a
 * comma/semicolon/newline-separated string; anything else gives [].
 */
function cleanStringList(value, maxItems, maxLen) {
  const raw = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[,;\n]/) : [];
  const out = [];
  for (const item of raw) {
    if (out.length >= maxItems) break;
    if (typeof item !== 'string') continue;
    const text = cleanText(item, maxLen);
    if (text && !out.includes(text)) out.push(text);
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Client job posting                                                  */
/* ------------------------------------------------------------------ */

const CLIENT_EDITABLE_STATUSES = ['draft', 'pending_review', 'rejected', 'open', 'closed'];
const ACTIVE_STATUSES = ['pending_review', 'open'];

/**
 * Re-normalize a draft sent by a client. Never trust client-supplied status, source, apply mode,
 * visibility, featured flags or ids — those are decided here.
 */
function clientDraftToJob(core, draft, { uid, posterName = null } = {}) {
  if (!draft || typeof draft !== 'object' || Array.isArray(draft)) throw new Error('Each job must be an object.');
  const input = {
    title: draft.title,
    summary: draft.summary,
    description: draft.description,
    kind: draft.kind,
    workType: draft.workType,
    skills: Array.isArray(draft.skills) ? draft.skills.slice(0, 20) : undefined,
    location: draft.location && typeof draft.location === 'object' ? draft.location : undefined,
    locationText: typeof draft.locationText === 'string' ? draft.locationText : undefined,
    pay: draft.pay && typeof draft.pay === 'object' ? draft.pay : undefined,
    payText: typeof draft.payText === 'string' ? draft.payText : undefined,
    schedule: draft.schedule && typeof draft.schedule === 'object' ? draft.schedule : undefined,
    expiresAt: draft.expiresAt,
    requirements: Array.isArray(draft.requirements) ? draft.requirements : undefined,
    poster: { name: cleanText(draft.poster?.name || posterName || '', 120) || null, type: 'client' },
    externalId: draft.import?.originalExternalId || draft.externalId || null,
  };
  const job = core.createJob({
    ...input,
    sourceId: 'leta-client',
    sourceName: 'Leta',
    sourceCategory: 'leta',
    status: 'draft',
    applyMode: core.APPLY_MODES.LETA,
    visibility: 'public',
    featured: false,
  });
  job.externalUrl = null;
  job.clientId = uid;
  if (draft.import && typeof draft.import === 'object') {
    job.import = {
      label: cleanText(draft.import.label, 80) || null,
      originalExternalId: cleanText(draft.import.originalExternalId, 200) || null,
      originalUrl: core.safeUrl(draft.import.originalUrl) || null,
    };
  }
  const { ok, errors } = core.validateJob(job);
  if (!ok) throw new Error(errors.join('; '));
  return job;
}

/** Deterministic, owner-scoped id for a client job. */
function clientJobId(core, uid, draft, job) {
  const requested = typeof draft?.id === 'string' && /^leta-client__[A-Za-z0-9_-]{1,120}$/.test(draft.id) ? draft.id : null;
  if (requested) return requested;
  const ref = job.externalId || core.fnv1a64(`${job.title}|${job.location.city || ''}|${job.schedule.startDate || ''}|${Date.now()}`);
  return core.jobDocId('leta-client', core.fnv1a64(`${uid}|${ref}`));
}

/**
 * True once the job's closing date has passed (same test as core.isListable). Such a job must not be
 * put back to an active status: techs couldn't apply and housekeeping would close it again.
 */
function isPastExpiry(job, now = new Date()) {
  if (!job?.expiresAt) return false;
  const at = new Date(job.expiresAt).getTime();
  return Number.isFinite(at) && at < now.getTime();
}

/**
 * A boost paid for while the job wasn't live (in review, rejected, closed…) is parked on the job as
 * `boostPendingDays` by the Stripe webhook, so the paid days only start once techs can see the job
 * (pauseBoostPatch parks the rest of a running boost the same way when a live job is taken down).
 * Call this whenever a job becomes 'open': returns the fields that start the boost (extending one
 * that is still running), or {} when nothing is pending.
 */
function pendingBoostPatch(job, now = new Date()) {
  const days = Number(job?.boostPendingDays);
  if (!Number.isFinite(days) || days <= 0) return {};
  const running = job.featured ? Date.parse(job.featuredUntil) : NaN;
  const from = Number.isFinite(running) && running > now.getTime() ? running : now.getTime();
  return { featured: true, featuredUntil: new Date(from + days * 864e5).toISOString(), boostPendingDays: null };
}

/**
 * The other half of pendingBoostPatch: boost time only counts while techs can see the job. Call this
 * whenever an 'open' job leaves 'open' (edited back into review or to a draft, rejected, closed,
 * expired): the time left on a running boost is parked again as (fractional) `boostPendingDays`, on
 * top of anything already parked, and restarts in full when the job next goes open. Returns {} when
 * the job isn't open or no timed boost is running.
 */
function pauseBoostPatch(job, now = new Date()) {
  if (job?.status !== 'open' || !job.featured) return {};
  const until = Date.parse(job.featuredUntil);
  if (!Number.isFinite(until) || until <= now.getTime()) return {};
  const parked = Number(job.boostPendingDays);
  const days = (Number.isFinite(parked) && parked > 0 ? parked : 0) + (until - now.getTime()) / 864e5;
  return { featured: false, featuredUntil: null, boostPendingDays: days };
}

/** Status a client action leads to, or throws with a user-facing message. */
function clientActionStatus(action, current, { autoApprove = false } = {}) {
  const live = autoApprove ? 'open' : 'pending_review';
  switch (action) {
    case 'publish':
      if (['draft', 'rejected'].includes(current)) return live;
      throw new Error(`A ${current} job can't be published.`);
    case 'close':
      if (['open', 'pending_review'].includes(current)) return 'closed';
      throw new Error(`A ${current} job can't be closed.`);
    case 'reopen':
      if (['closed', 'filled'].includes(current)) return live;
      throw new Error(`A ${current} job can't be reopened.`);
    case 'delete':
      if (current === 'draft') return null;
      throw new Error('Only drafts can be deleted. Close the job instead.');
    default:
      throw new Error('Unknown action.');
  }
}

/* ------------------------------------------------------------------ */
/* Applications                                                        */
/* ------------------------------------------------------------------ */

const APPLICATION_STATUSES = ['submitted', 'shortlisted', 'hired', 'declined', 'withdrawn'];

const APPLICATION_TRANSITIONS = {
  tech: { submitted: ['withdrawn'], shortlisted: ['withdrawn'] },
  client: {
    submitted: ['shortlisted', 'hired', 'declined'],
    shortlisted: ['hired', 'declined', 'submitted'],
    declined: ['shortlisted'],
  },
};

function canTransitionApplication(actor, from, to) {
  if (!APPLICATION_STATUSES.includes(to) || from === to) return false;
  if (actor === 'staff') return true;
  return (APPLICATION_TRANSITIONS[actor]?.[from] || []).includes(to);
}

function sanitizeApplicationInput(data = {}) {
  const rate = data.rate === '' || data.rate == null ? null : Number(data.rate);
  if (rate != null && (!Number.isFinite(rate) || rate < 0 || rate > 100000)) throw new Error('Rate must be a number between 0 and 100,000.');
  return {
    note: cleanText(data.note, 2000),
    rate: rate == null ? null : Math.round(rate * 100) / 100,
    availability: cleanText(data.availability, 300),
  };
}

/* ------------------------------------------------------------------ */
/* Staff moderation                                                    */
/* ------------------------------------------------------------------ */

const FEATURE_DAYS = 14;

function moderationPatch(action, job, { now = new Date(), actorUid, reason = '' } = {}) {
  const moderation = { by: actorUid, at: now.toISOString(), action, reason: cleanText(reason, 500) || null };
  switch (action) {
    case 'approve':
      if (!['pending_review', 'rejected', 'closed'].includes(job.status)) throw new Error(`A ${job.status} job can't be approved.`);
      if (isPastExpiry(job, now)) throw new Error("This job's closing date has passed. Ask the client to pick a new date before approving it.");
      // closedReason (e.g. 'expired' from housekeeping) no longer applies; a boost bought while the
      // job was in review starts now.
      return { status: 'open', postedAt: now.toISOString(), closedReason: null, ...pendingBoostPatch(job, now), moderation };
    case 'reject':
      if (!['pending_review', 'open'].includes(job.status)) throw new Error(`A ${job.status} job can't be rejected.`);
      // Taking a live job down pauses its boost; the rest restarts when it is approved again.
      return { status: 'rejected', ...pauseBoostPatch(job, now), moderation };
    case 'close':
      if (!['open', 'pending_review'].includes(job.status)) throw new Error(`A ${job.status} job can't be closed.`);
      return { status: 'closed', ...pauseBoostPatch(job, now), moderation };
    case 'feature':
      return { featured: true, featuredUntil: new Date(now.getTime() + FEATURE_DAYS * 864e5).toISOString(), moderation };
    case 'unfeature':
      return { featured: false, featuredUntil: null, moderation };
    default:
      throw new Error('Unknown moderation action.');
  }
}

/* ------------------------------------------------------------------ */
/* Technician network onboarding form (public endpoint)                */
/* ------------------------------------------------------------------ */

const SERVER_FIELDS = new Set(['status', 'review', 'createdAt', 'updatedAt', 'uid', 'role', 'verified', 'id']);

/**
 * Accepts only a flat object of primitives / arrays of primitives with safe keys.
 * Returns { ok, data?, error? }.
 */
function sanitizeOnboarding(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, error: 'Invalid form data.' };
  if (body.website || body.company_url_hp) return { ok: false, error: 'Rejected.', spam: true }; // honeypots
  const entries = Object.entries(body);
  if (entries.length > 150) return { ok: false, error: 'Too many fields.' };
  const data = {};
  for (const [key, value] of entries) {
    if (!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(key) || SERVER_FIELDS.has(key)) continue;
    if (value == null) continue;
    if (['string', 'number', 'boolean'].includes(typeof value)) {
      data[key] = typeof value === 'string' ? cleanText(value, 5000) : value;
    } else if (Array.isArray(value)) {
      data[key] = value.filter((v) => ['string', 'number', 'boolean'].includes(typeof v)).slice(0, 50)
        .map((v) => (typeof v === 'string' ? cleanText(v, 500) : v));
    }
  }
  if (!isEmail(data.email)) return { ok: false, error: 'A valid email is required.' };
  data.email = data.email.toLowerCase();
  return { ok: true, data };
}

/* ------------------------------------------------------------------ */
/* Billing → entitlements                                              */
/* ------------------------------------------------------------------ */

const PLAN_PRIORITY = ['business', 'bid_desk', 'pro'];
const LIVE_SUB_STATUSES = ['active', 'trialing', 'past_due'];

/**
 * Checkout plan id a Stripe subscription is billed for *now*, from its items' price ids matched
 * against each subscription plan's STRIPE_PRICE_* env. Deliberately never metadata.planId: that is
 * written once at checkout and still names the old plan after a Billing Portal plan switch.
 * Returns null for prices Leta doesn't sell (or whose env isn't configured).
 */
function subscriptionPlanId(plans, subscription, env = process.env) {
  const priceIds = (subscription?.items?.data || [])
    .map((item) => (typeof item?.price === 'string' ? item.price : item?.price?.id))
    .filter((id) => typeof id === 'string' && id);
  const matches = Object.values(plans || {})
    .filter((p) => p.mode === 'subscription' && p.grants && p.stripePriceEnv && env[p.stripePriceEnv] && priceIds.includes(env[p.stripePriceEnv]))
    .sort((a, b) => PLAN_PRIORITY.indexOf(a.grants) - PLAN_PRIORITY.indexOf(b.grants));
  return matches.length ? matches[0].id : null;
}

function subscriptionPeriodEnd(sub) {
  const seconds = sub?.current_period_end ?? sub?.items?.data?.[0]?.current_period_end ?? null;
  return seconds ? new Date(seconds * 1000).toISOString() : null;
}

/**
 * Recompute the entitlements doc from the map of known subscriptions.
 * `plan` is the highest-priority live subscription; other live subscriptions become add-ons;
 * one-off add-ons (boosts) are preserved until they expire.
 */
function computeEntitlements(existing = {}, subscriptions = {}, now = new Date()) {
  const live = Object.entries(subscriptions)
    .filter(([, s]) => s && LIVE_SUB_STATUSES.includes(s.status) && (!s.currentPeriodEnd || new Date(s.currentPeriodEnd) > now))
    .map(([id, s]) => ({ id, ...s }))
    .sort((a, b) => PLAN_PRIORITY.indexOf(a.plan) - PLAN_PRIORITY.indexOf(b.plan));
  const primary = live[0] || null;
  const oneOffs = (existing.addOns || []).filter((a) => a && !a.subscriptionId && (!a.until || new Date(a.until) > now));
  const subAddOns = live.slice(1).map((s) => ({ plan: s.plan, until: s.currentPeriodEnd, subscriptionId: s.id }));
  return {
    plan: primary ? primary.plan : 'free',
    // core/pricing.activePlans() treats past_due as inactive; keep Stripe's status for UI messaging.
    status: primary ? primary.status : 'none',
    currentPeriodEnd: primary ? primary.currentPeriodEnd : null,
    subscriptionId: primary ? primary.id : null,
    subscriptions,
    addOns: [...oneOffs, ...subAddOns],
  };
}

/* ------------------------------------------------------------------ */
/* Notifications & push (mobile app)                                   */
/* ------------------------------------------------------------------ */

/** users/{uid}.notificationPrefs keys = notification categories = Android channel ids for server pushes. */
const NOTIFICATION_CATEGORIES = ['job_alerts', 'applications', 'my_jobs', 'offers', 'tickets', 'messages', 'support', 'live', 'account', 'marketing'];

/** Category for a notification type (producers set `category` explicitly; this covers older docs). */
function notificationCategory(type) {
  const t = String(type || '');
  if (t === 'job_alert') return 'job_alerts';
  if (t.startsWith('application.')) return 'applications';
  if (t.startsWith('job.')) return 'my_jobs';
  if (t.startsWith('offer.')) return 'offers';
  if (t.startsWith('ticket.message')) return 'messages';
  if (t.startsWith('ticket.')) return 'tickets';
  if (t.startsWith('support.')) return 'support';
  if (t.startsWith('escalation.') || t.startsWith('live.')) return 'live';
  return 'account';
}

/** Firestore Timestamp | Date | epoch ms | ISO string → epoch ms (NaN when absent/invalid). */
function toMillis(value) {
  if (value == null || value === '') return NaN;
  if (typeof value.toMillis === 'function') return value.toMillis();
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return value;
  if (typeof value === 'string') return Date.parse(value);
  if (typeof value === 'object' && typeof value.seconds === 'number') return value.seconds * 1000;
  return NaN;
}

const PUSH_MAX_AGE_MS = 24 * 3600 * 1000;

/**
 * Why a new notification must not be pushed, or null to push it. `user` is the users/{uid} data, or
 * null when the doc is missing (deleted account). A missing createdAt counts as "just now".
 */
function pushSkipReason(notification, user, category, now = Date.now()) {
  if (!notification) return 'missing';
  if (notification.push === false) return 'push-disabled';
  const at = toMillis(notification.createdAt);
  if (Number.isFinite(at) && now - at > PUSH_MAX_AGE_MS) return 'stale';
  if (!user) return 'no-user';
  const prefs = user.notificationPrefs;
  if (prefs && typeof prefs === 'object' && prefs[category] === false) return 'pref-off';
  return null;
}

const PUSH_COLOR = '#2563EB';

/**
 * FCM HTTP v1 messages (firebase-admin `sendEach`) for one notification, one per device token.
 * `data` values are strings only. `data.body` repeats the data map as JSON: expo-notifications exposes
 * that as `notification.request.content.data`; the raw keys are also on `trigger.remoteMessage.data`.
 */
function buildPushMessages({ uid, notificationId, notification: n, category, tokens }) {
  const str = (v) => (v == null ? '' : String(v));
  const isAlert = n.type === 'job_alert' && n.alertId;
  const collapse = isAlert ? `job_alert:${str(n.alertId)}`.slice(0, 64) : null;
  const data = {
    notificationId: str(notificationId),
    uid: str(uid),
    type: str(n.type),
    category: str(category),
    route: str(n.route),
    url: str(n.url),
  };
  for (const key of ['jobId', 'applicationId', 'supportTicketId', 'alertId']) {
    if (n[key]) data[key] = str(n[key]);
  }
  data.body = JSON.stringify({ ...data });
  const title = cleanText(n.title, 160) || 'Leta';
  const body = cleanText(n.body, 600);
  return tokens.map((token) => ({
    token,
    notification: { title, ...(body ? { body } : {}) },
    data,
    android: {
      priority: 'normal',
      ...(collapse ? { collapseKey: collapse } : {}),
      notification: { channelId: category, tag: collapse || str(notificationId), color: PUSH_COLOR },
    },
    apns: {
      headers: { 'apns-priority': '5', ...(collapse ? { 'apns-collapse-id': collapse } : {}) },
      payload: { aps: { sound: 'default', 'thread-id': category } },
    },
  }));
}

/** Per-token FCM errors after which the token is dead and its device doc should be removed. */
function isPrunableFcmError(error) {
  const code = String(error?.code || error?.errorInfo?.code || '');
  if (code === 'messaging/registration-token-not-registered' || code === 'messaging/invalid-registration-token') return true;
  // invalid-argument is also used for bad payloads; only prune when it's about the token itself.
  return code === 'messaging/invalid-argument' && /registration token/i.test(String(error?.message || ''));
}

/* ------------------------------------------------------------------ */
/* Push devices (registerDevice / unregisterDevice)                    */
/* ------------------------------------------------------------------ */

const DEVICE_ID_RE = /^[A-Za-z0-9_-]{16,64}$/;
const MAX_DEVICES_PER_USER = 10;
const DEVICE_TTL_DAYS = 270;

function optionalShortString(value, max, re, name) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || value.length > max || (re && !re.test(value))) throw new Error(`${name} is invalid.`);
  return value;
}

/** Validate registerDevice input; throws with a user-facing message. */
function sanitizeDeviceInput(data = {}) {
  if (!data || typeof data !== 'object') throw new Error('Device details are required.');
  const { deviceId, provider, token, platform, appVersion, appBuild } = data;
  if (typeof deviceId !== 'string' || !DEVICE_ID_RE.test(deviceId)) throw new Error('deviceId is invalid.');
  if (provider !== 'fcm') throw new Error("provider must be 'fcm'.");
  if (typeof token !== 'string' || !/^[\x21-\x7E]{1,4096}$/.test(token)) throw new Error('token is invalid.');
  if (!['android', 'ios'].includes(platform)) throw new Error("platform must be 'android' or 'ios'.");
  if (typeof appVersion !== 'string' || !/^[\x20-\x7E]{1,32}$/.test(appVersion)) throw new Error('appVersion is invalid.');
  if (!Number.isInteger(appBuild) || appBuild < 0 || appBuild > 2_100_000_000) throw new Error('appBuild must be a whole number.');
  return {
    deviceId,
    provider,
    token,
    platform,
    appVersion,
    appBuild,
    osVersion: optionalShortString(data.osVersion, 32, /^[\x20-\x7E]+$/, 'osVersion'),
    deviceModel: optionalShortString(data.deviceModel, 80, /^[^\u0000-\u001F\u007F]+$/, 'deviceModel'),
    locale: optionalShortString(data.locale, 35, /^[A-Za-z0-9_-]+$/, 'locale'),
    timezone: optionalShortString(data.timezone, 64, /^[A-Za-z0-9_+\-/]+$/, 'timezone'),
  };
}

/* ------------------------------------------------------------------ */
/* Contact details after a hire                                        */
/* ------------------------------------------------------------------ */

function contactCard(name, email, phone) {
  return {
    name: cleanText(name, 120) || null,
    email: isEmail(email) ? String(email).trim().toLowerCase() : null,
    phone: cleanText(typeof phone === 'string' || typeof phone === 'number' ? phone : '', 30) || null,
  };
}

/**
 * applications/{id}.contact written when a client hires a technician: both sides get the other's
 * contact details. Emails are the Firebase Auth emails (users/{uid}.email is owner-editable).
 */
function hireContact({ application = {}, techProfile = {}, clientProfile = {}, techEmail = null, clientEmail = null }) {
  return {
    tech: contactCard(techProfile.displayName || application.techName, techEmail, techProfile.phone),
    client: contactCard(clientProfile.companyName || clientProfile.displayName, clientEmail, clientProfile.phone),
  };
}

/* ------------------------------------------------------------------ */
/* Account deletion (deleteMyAccount) — per-collection plan            */
/* ------------------------------------------------------------------ */

const DELETION = {
  RECENT_LOGIN_SECONDS: 5 * 60,
  SWEEP_AFTER_MS: 2 * 3600 * 1000,
  RETRY_AFTER_MS: 3600 * 1000,
  MAX_ATTEMPTS: 5,
  SUPPORT_RETAIN_YEARS: 2,
  FLAGS_RETAIN_YEARS: 2,
  BILLING_RETAIN_YEARS: 7,
};
const DELETION_SOURCES = ['android', 'ios', 'web'];
const STAFF_ROLES = ['staff', 'staff_inactive'];
const RETAINED_SUPPORT_CATEGORIES = ['billing', 'compliance'];
const CANCELLABLE_SUBSCRIPTION_STATUSES = ['active', 'trialing', 'past_due', 'unpaid', 'incomplete'];
/** On-demand ticket statuses where work is under way (deletion is refused until it's finished). */
const TICKET_IN_PROGRESS = ['en_route', 'on_site', 'in_progress', 'escalated'];
const TICKET_TERMINAL = ['completed', 'cancelled'];
const FORMER_TECH_NAME = 'Former Leta technician';

function addYears(date, years) {
  const d = new Date(date.getTime());
  d.setUTCFullYear(d.getUTCFullYear() + years);
  return d;
}

/** Validate deleteMyAccount input; throws with a user-facing message. */
function sanitizeDeletionRequest(data = {}) {
  if (!data || typeof data !== 'object' || data.confirm !== 'DELETE') throw new Error("Type DELETE to confirm.");
  if (!DELETION_SOURCES.includes(data.source)) throw new Error("source must be 'android', 'ios' or 'web'.");
  if (data.reason != null && typeof data.reason !== 'string') throw new Error('reason must be text.');
  if (typeof data.reason === 'string' && data.reason.length > 500) throw new Error('Keep the reason under 500 characters.');
  return { source: data.source, reason: cleanText(data.reason, 500) || null };
}

/** True when the ID token's sign-in (auth_time, seconds) is at most RECENT_LOGIN_SECONDS old. */
function isRecentLogin(token, nowMs = Date.now()) {
  const authTime = Number(token?.auth_time);
  if (!Number.isFinite(authTime) || authTime <= 0) return false;
  const age = nowMs / 1000 - authTime;
  return age <= DELETION.RECENT_LOGIN_SECONDS && age >= -60; // allow small clock skew
}

/**
 * Jobs the deleted user posted: drafts, in-review and rejected jobs go; open jobs are closed (their
 * boost paused); the poster name comes off every job that stays.
 * @returns {{ action: 'delete' } | { action: 'update', patch: object }}
 */
function clientJobDeletionPlan(job, now = new Date()) {
  if (['draft', 'pending_review', 'rejected'].includes(job?.status)) return { action: 'delete' };
  const patch = { 'poster.name': null };
  if (job?.status === 'open') Object.assign(patch, { status: 'closed', closedReason: 'account_deleted' }, pauseBoostPatch(job, now));
  return { action: 'update', patch };
}

/**
 * An application the deleted user sent (tech side). Hired ones stay with the client, anonymised.
 * `deleteFields` are field paths to remove (FieldValue.delete()) by the caller.
 */
function techApplicationDeletionPlan(app) {
  if (app?.status !== 'hired') return { action: 'delete' };
  return {
    action: 'update',
    patch: { techName: FORMER_TECH_NAME, techSkills: [], techCity: null, techCertifications: [], note: '', rate: null, availability: '' },
    deleteFields: ['contact.tech'],
  };
}

/** An application to a job the deleted user posted (client side): kept for the tech, minus the client's contact. */
function clientApplicationDeletionPlan() {
  return { action: 'update', patch: {}, deleteFields: ['contact.client'] };
}

function supportTicketDeletionPlan(ticket) {
  return RETAINED_SUPPORT_CATEGORIES.includes(ticket?.category) ? { action: 'retain', patch: { requesterEmail: null } } : { action: 'delete' };
}

/** Keep only city / state / ZIP of a ticket address ({ formatted, lat, lng } in the legacy app). */
function reduceAddress(address) {
  if (!address || typeof address !== 'object') return null;
  let city = typeof address.city === 'string' ? address.city : null;
  let state = typeof address.state === 'string' ? address.state : null;
  let zip = typeof address.zip === 'string' ? address.zip : typeof address.postalCode === 'string' ? address.postalCode : null;
  const formatted = typeof address.formatted === 'string' ? address.formatted : '';
  if (formatted && (!city || !state || !zip)) {
    // "1 Main St, Atlanta, GA 30303" / "Atlanta, GA" / "Macon, GA, USA"
    const parts = formatted.split(',').map((p) => p.trim()).filter((p) => p && !/^(usa|us|united states)$/i.test(p));
    const last = parts[parts.length - 1] || '';
    const m = last.match(/^([A-Za-z]{2})(?:\s+(\d{5})(?:-\d{4})?)?$/);
    if (m) {
      state = state || m[1].toUpperCase();
      zip = zip || m[2] || null;
      city = city || (parts.length >= 2 ? parts[parts.length - 2] : null);
    }
  }
  return { city: cleanText(city, 80) || null, state: cleanText(state, 2).toUpperCase() || null, zip: zip && /^\d{5}$/.test(zip.slice(0, 5)) ? zip.slice(0, 5) : null };
}

const TICKET_FREE_TEXT_FIELDS = ['description', 'notes', 'accessNotes', 'poc', 'review', 'cancelReason',
  'contactName', 'contactPhone', 'contactEmail', 'customerName', 'customerPhone', 'customerEmail'];

/** Free text and contact details removed from a finished ticket the deleted customer owned. */
function ticketScrubPatch(ticket) {
  const patch = {};
  for (const f of TICKET_FREE_TEXT_FIELDS) if (ticket?.[f] != null && ticket[f] !== '') patch[f] = null;
  if (ticket?.address) patch.address = reduceAddress(ticket.address);
  // The legacy app titles tickets "<issue> — <street address>".
  if (typeof ticket?.title === 'string' && ticket.title) patch.title = cleanText(ticket.issueType, 80) || 'Service ticket';
  return patch;
}

/**
 * On-demand work that blocks deletion: tickets where the user is the assigned tech and work is under
 * way, the user's own tickets under way, and live sessions the user is in that are still open.
 * @returns {string[]} ticket ids (sorted, unique)
 */
function activeWorkTicketIds({ techTickets = [], customerTickets = [], sessions = [] }) {
  const ids = new Set();
  for (const t of [...techTickets, ...customerTickets]) if (TICKET_IN_PROGRESS.includes(t.status)) ids.add(t.id);
  for (const s of sessions) if (['waiting', 'active'].includes(s.status)) ids.add(s.ticketId || s.id);
  return [...ids].filter(Boolean).sort();
}

/**
 * Human-readable lines for deleteMyAccount's `retained` (what stays and for how long). Mirrors
 * website/delete-account.html and privacy.html#retention-after-deletion.
 */
function retainedLines(counts = {}) {
  const n = (k) => Number(counts[k]) || 0;
  const plural = (k, one, many) => (n(k) === 1 ? one : many.replace('{n}', n(k)));
  const lines = [
    'A record that this account was deleted (user ID, date and plan, plus Stripe customer and subscription IDs if you ever paid) is kept for 7 years for tax, accounting and payment disputes.',
  ];
  if (n('subscriptionsCancelled')) lines.push(plural('subscriptionsCancelled', 'Your subscription was cancelled immediately, without a prorated refund.', '{n} subscriptions were cancelled immediately, without a prorated refund.'));
  if (n('applicationsAnonymised')) lines.push(plural('applicationsAnonymised', 'One application where you were hired stays with the client, anonymised as “Former Leta technician”.', '{n} applications where you were hired stay with the clients, anonymised as “Former Leta technician”.'));
  if (n('supportTicketsRetained')) lines.push(plural('supportTicketsRetained', 'One billing or compliance support ticket is kept for 2 years, without your email address.', '{n} billing or compliance support tickets are kept for 2 years, without your email address.'));
  if (counts.staffFlagsRetained) lines.push('Fraud-prevention flags on this account are kept for 2 years.');
  if (n('serviceTicketsScrubbed')) lines.push(plural('serviceTicketsScrubbed', 'One finished service ticket is kept for up to 7 years for financial records, with your notes and contact details removed.', '{n} finished service tickets are kept for up to 7 years for financial records, with your notes and contact details removed.'));
  if (n('jobsKept')) lines.push(plural('jobsKept', 'One closed job post is kept without your name so applicants’ history stays intact.', '{n} closed job posts are kept without your name so applicants’ history stays intact.'));
  lines.push('Security audit and payment-event records that contain only your user ID are kept for up to 7 years.');
  return lines;
}

module.exports = {
  ACTIVE_STATUSES,
  APPLICATION_STATUSES,
  CANCELLABLE_SUBSCRIPTION_STATUSES,
  CLIENT_EDITABLE_STATUSES,
  DELETION,
  DELETION_SOURCES,
  DEVICE_TTL_DAYS,
  FEATURE_DAYS,
  FORMER_TECH_NAME,
  MAX_DEVICES_PER_USER,
  NOTIFICATION_CATEGORIES,
  PUSH_MAX_AGE_MS,
  STAFF_ROLES,
  TICKET_IN_PROGRESS,
  TICKET_TERMINAL,
  activeWorkTicketIds,
  addYears,
  buildPushMessages,
  canTransitionApplication,
  clientActionStatus,
  clientApplicationDeletionPlan,
  clientDraftToJob,
  clientJobDeletionPlan,
  clientJobId,
  cleanStringList,
  cleanText,
  computeEntitlements,
  hireContact,
  isEmail,
  isPastExpiry,
  isPrunableFcmError,
  isRecentLogin,
  moderationPatch,
  notificationCategory,
  pauseBoostPatch,
  pendingBoostPatch,
  pushSkipReason,
  reduceAddress,
  retainedLines,
  sanitizeApplicationInput,
  sanitizeDeletionRequest,
  sanitizeDeviceInput,
  sanitizeOnboarding,
  subscriptionPeriodEnd,
  subscriptionPlanId,
  supportTicketDeletionPlan,
  techApplicationDeletionPlan,
  ticketScrubPatch,
  toMillis,
};
