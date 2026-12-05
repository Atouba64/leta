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

module.exports = {
  ACTIVE_STATUSES,
  APPLICATION_STATUSES,
  CLIENT_EDITABLE_STATUSES,
  FEATURE_DAYS,
  canTransitionApplication,
  clientActionStatus,
  clientDraftToJob,
  clientJobId,
  cleanStringList,
  cleanText,
  computeEntitlements,
  isEmail,
  isPastExpiry,
  moderationPatch,
  pauseBoostPatch,
  pendingBoostPatch,
  sanitizeApplicationInput,
  sanitizeOnboarding,
  subscriptionPeriodEnd,
  subscriptionPlanId,
};
