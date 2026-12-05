/**
 * The normalized Job document — the single contract shared by connectors (server),
 * importers (browser), Firestore rules, and every UI that renders a job.
 *
 * Firestore: jobs/{jobDocId(sourceId, externalId)}
 */
import { fnv1a64, hashObject } from './hash.js';
import { emptyPay, parsePay } from './pay.js';
import { inferKind, inferSkills, inferWorkType, JOB_KINDS, normalizeState, parseLocation, SKILLS } from './taxonomy.js';
import { normalizeWhitespace, safeUrl, stripHtml, truncate } from './text.js';

export const SCHEMA_VERSION = 1;

/** How a technician applies. */
export const APPLY_MODES = {
  LETA: 'leta', // apply inside leta.repair (Leta-hosted or client-posted jobs)
  EXTERNAL_GUIDED: 'external_guided', // guided steps, then hand-off to the source platform
  EXTERNAL_DIRECT: 'external_direct', // public apply link, no registration needed
};

export const JOB_STATUS = ['draft', 'pending_review', 'open', 'filled', 'closed', 'rejected'];

export const WORK_TYPES = ['onsite', 'remote', 'hybrid'];

/** Leta-native sources (not third-party). */
export const LETA_SOURCE_IDS = ['leta', 'leta-client'];

const SKILL_IDS = new Set(SKILLS.map((s) => s.id));

const LIMITS = { title: 160, summary: 600, description: 12000, requirements: 20, applySteps: 12 };

function isoOrNull(value) {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function cleanList(list, max = 20, itemMax = 160) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const v = normalizeWhitespace(stripHtml(item)).slice(0, itemMax);
    if (v && !seen.has(v.toLowerCase())) {
      seen.add(v.toLowerCase());
      out.push(v);
    }
    if (out.length >= max) break;
  }
  return out;
}

/**
 * Firestore-safe, deterministic document id.
 * Short ASCII external ids are kept readable; anything else is hashed.
 */
export function jobDocId(sourceId, externalId) {
  const src = String(sourceId || 'unknown').toLowerCase().replace(/[^a-z0-9-]/g, '-');
  const ext = String(externalId ?? '');
  const readable = /^[A-Za-z0-9._-]{1,80}$/.test(ext) ? ext : fnv1a64(ext);
  return `${src}__${readable}`;
}

function normalizeLocation(raw, fallbackText) {
  const parsed = parseLocation(fallbackText || '');
  const loc = raw && typeof raw === 'object' ? raw : {};
  const lat = Number(loc.lat);
  const lng = Number(loc.lng);
  return {
    city: loc.city ? normalizeWhitespace(loc.city).slice(0, 80) : parsed.city,
    state: normalizeState(loc.state) || parsed.state,
    zip: loc.zip ? String(loc.zip).slice(0, 10) : parsed.zip,
    country: loc.country || 'US',
    lat: Number.isFinite(lat) && lat !== 0 ? lat : null,
    lng: Number.isFinite(lng) && lng !== 0 ? lng : null,
    remote: Boolean(loc.remote ?? parsed.remote),
    label: loc.label ? normalizeWhitespace(loc.label).slice(0, 120) : null,
  };
}

function normalizePay(raw, fallbackText) {
  if (raw && typeof raw === 'object' && raw.min != null) {
    const min = Number(raw.min);
    const max = raw.max != null ? Number(raw.max) : null;
    if (Number.isFinite(min)) {
      const period = raw.period || (raw.type === 'hourly' ? 'hour' : 'job');
      const hasMax = max != null && Number.isFinite(max) && max !== min;
      return {
        type: hasMax ? 'range' : period === 'hour' ? 'hourly' : 'fixed',
        min,
        max: hasMax ? max : null,
        currency: raw.currency || 'USD',
        period,
      };
    }
  }
  if (typeof raw === 'string') return parsePay(raw);
  return fallbackText ? parsePay(fallbackText) : emptyPay();
}

function normalizeSteps(steps) {
  if (!Array.isArray(steps)) return [];
  return steps.slice(0, LIMITS.applySteps).map((step) => ({
    title: normalizeWhitespace(step?.title || '').slice(0, 120),
    detail: normalizeWhitespace(step?.detail || '').slice(0, 400),
    url: safeUrl(step?.url),
  })).filter((s) => s.title);
}

/**
 * Build a normalized job from loosely-shaped input. Unknown fields are dropped;
 * missing fields are inferred from title/summary/description where possible.
 *
 * @param {object} input
 * @param {object} [source] registry entry ({ id, name, category, ... }) — used for defaults
 */
export function createJob(input = {}, source = null) {
  const sourceId = input.sourceId || source?.id || 'leta';
  const title = truncate(stripHtml(input.title || ''), LIMITS.title);
  const descriptionText = stripHtml(input.description || '');
  const summary = truncate(stripHtml(input.summary || '') || descriptionText, LIMITS.summary);
  const corpus = [title, summary, descriptionText, input.locationText || ''].join('\n');

  const isLeta = LETA_SOURCE_IDS.includes(sourceId);
  const externalUrl = safeUrl(input.externalUrl);
  const applyMode = input.applyMode
    || (isLeta ? APPLY_MODES.LETA : source?.access?.integrationMode === 'auto_ingest' && source?.access?.listingsVisibility === 'public'
      ? APPLY_MODES.EXTERNAL_DIRECT
      : APPLY_MODES.EXTERNAL_GUIDED);

  const skills = (Array.isArray(input.skills) && input.skills.length ? input.skills : inferSkills(corpus))
    .filter((id) => SKILL_IDS.has(id));

  const job = {
    schemaVersion: SCHEMA_VERSION,
    sourceId,
    sourceName: input.sourceName || source?.name || (isLeta ? 'Leta' : sourceId),
    sourceCategory: input.sourceCategory || source?.category || (isLeta ? 'leta' : 'other'),
    externalId: input.externalId != null ? String(input.externalId).slice(0, 200) : null,
    externalUrl,
    title,
    summary,
    description: isLeta ? descriptionText.slice(0, LIMITS.description) : '',
    kind: JOB_KINDS.includes(input.kind) ? input.kind : inferKind(corpus, source?.defaultKind || 'gig'),
    workType: WORK_TYPES.includes(input.workType) ? input.workType : inferWorkType(corpus),
    skills: [...new Set(skills)],
    location: normalizeLocation(input.location, input.locationText || corpus),
    pay: normalizePay(input.pay, input.payText || corpus),
    schedule: {
      startDate: isoOrNull(input.schedule?.startDate),
      endDate: isoOrNull(input.schedule?.endDate),
      durationLabel: input.schedule?.durationLabel ? normalizeWhitespace(input.schedule.durationLabel).slice(0, 80) : null,
      estHours: Number.isFinite(Number(input.schedule?.estHours)) && Number(input.schedule.estHours) > 0 ? Number(input.schedule.estHours) : null,
    },
    postedAt: isoOrNull(input.postedAt) || new Date().toISOString(),
    expiresAt: isoOrNull(input.expiresAt),
    applyMode,
    applySteps: normalizeSteps(input.applySteps),
    requirements: cleanList(input.requirements, LIMITS.requirements),
    poster: {
      name: input.poster?.name ? normalizeWhitespace(input.poster.name).slice(0, 120) : null,
      type: ['agency', 'company', 'leta', 'client', 'platform'].includes(input.poster?.type) ? input.poster.type : isLeta ? 'leta' : 'company',
    },
    identifiers: {
      solicitationNumber: input.identifiers?.solicitationNumber || null,
      naics: cleanList(input.identifiers?.naics, 10, 10),
      psc: input.identifiers?.psc || null,
    },
    status: JOB_STATUS.includes(input.status) ? input.status : isLeta ? 'pending_review' : 'open',
    visibility: input.visibility === 'private' ? 'private' : 'public',
    featured: Boolean(input.featured),
    featuredUntil: isoOrNull(input.featuredUntil),
  };

  job.id = input.id || jobDocId(sourceId, job.externalId || fnv1a64(`${job.title}|${job.postedAt}`));
  job.contentHash = contentHash(job);
  return job;
}

/** Hash of the fields that matter for change detection (excludes timestamps & ingest metadata). */
export function contentHash(job) {
  const { title, summary, kind, workType, skills, location, pay, schedule, expiresAt, status, externalUrl } = job;
  return hashObject({ title, summary, kind, workType, skills, location, pay, schedule, expiresAt, status, externalUrl });
}

/** Cross-source duplicate key: same title + place + poster within a source family. */
export function dedupeKey(job) {
  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  return fnv1a64([norm(job.title), norm(job.location?.city), job.location?.state || '', norm(job.poster?.name)].join('|'));
}

/** Validate a normalized job. Returns { ok, errors[] }. */
export function validateJob(job) {
  const errors = [];
  if (!job || typeof job !== 'object') return { ok: false, errors: ['job must be an object'] };
  if (!job.title || job.title.length < 4) errors.push('title is required (min 4 characters)');
  if (!job.sourceId) errors.push('sourceId is required');
  if (!JOB_KINDS.includes(job.kind)) errors.push(`kind must be one of ${JOB_KINDS.join(', ')}`);
  if (!JOB_STATUS.includes(job.status)) errors.push(`status must be one of ${JOB_STATUS.join(', ')}`);
  if (!Object.values(APPLY_MODES).includes(job.applyMode)) errors.push('applyMode is invalid');
  if (job.applyMode !== APPLY_MODES.LETA && !job.externalUrl) errors.push('externalUrl is required for external jobs');
  if (job.pay?.min != null && (job.pay.min < 0 || job.pay.min > 10_000_000)) errors.push('pay.min out of range');
  if (job.pay?.max != null && job.pay.min != null && job.pay.max < job.pay.min) errors.push('pay.max must be >= pay.min');
  if (job.location?.state && !normalizeState(job.location.state)) errors.push('location.state must be a US state code');
  return { ok: errors.length === 0, errors };
}

/** True when a job should be listed publicly right now. */
export function isListable(job, now = new Date()) {
  if (!job || job.status !== 'open' || job.visibility !== 'public') return false;
  if (job.expiresAt && new Date(job.expiresAt) < now) return false;
  return true;
}
