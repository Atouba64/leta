/**
 * Client job import — recreate jobs from other platforms on Leta.
 *
 * Supported inputs (all parsed locally in the browser; nothing is uploaded until the
 * client reviews the drafts and publishes):
 *   - CSV export (Field Nation / WorkMarket / ServiceChannel / spreadsheet) with header auto-mapping
 *   - JSON: array of objects, { jobs: [...] }, or schema.org JobPosting JSON-LD (incl. @graph)
 *   - Pasted text of a single work order
 * URL import (fetching a public page) is done server-side by the aggregator service.
 */
import { grossPay } from './calculator.js';
import { fnv1a64 } from './hash.js';
import { contentHash, createJob, jobDocId } from './schema.js';
import { parseTicketText } from './ticketParser.js';
import { normalizeWhitespace } from './text.js';

export const IMPORT_LIMITS = { maxRows: 500, maxBytes: 2_000_000 };

/** RFC 4180 CSV parser (quotes, escaped quotes, CRLF, embedded newlines). Auto-detects ; or tab. */
export function parseCsv(text) {
  const input = String(text || '').replace(/^﻿/, '');
  const firstLine = input.slice(0, input.indexOf('\n') === -1 ? input.length : input.indexOf('\n'));
  const delimiter = [',', ';', '\t'].reduce((best, d) => (firstLine.split(d).length > firstLine.split(best).length ? d : best), ',');
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < input.length; i += 1) {
    const c = input[i];
    if (inQuotes) {
      if (c === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i += 1;
        } else inQuotes = false;
      } else field += c;
    } else if (c === '"' && field === '') {
      inQuotes = true;
    } else if (c === delimiter) {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && input[i + 1] === '\n') i += 1;
      row.push(field);
      if (row.some((v) => v.trim() !== '')) rows.push(row);
      row = [];
      field = '';
    } else field += c;
  }
  row.push(field);
  if (row.some((v) => v.trim() !== '')) rows.push(row);
  return rows;
}

/** Canonical import fields and the header names (lower-cased, punctuation-free) that map to them. */
export const FIELD_ALIASES = {
  title: ['title', 'job title', 'work order title', 'wo title', 'name', 'subject', 'job name', 'project', 'project name'],
  description: ['description', 'details', 'scope', 'scope of work', 'sow', 'work description', 'job description', 'notes', 'instructions'],
  externalId: ['id', 'work order id', 'work order', 'wo', 'wo id', 'wo number', 'work order number', 'ticket', 'ticket id', 'ticket number', 'reference', 'ref', 'po', 'po number', 'assignment id'],
  externalUrl: ['url', 'link', 'job url', 'work order url'],
  address: ['address', 'street', 'street address', 'site address', 'location address'],
  city: ['city', 'town', 'site city'],
  state: ['state', 'province', 'region', 'site state', 'st'],
  zip: ['zip', 'zip code', 'zipcode', 'postal code', 'postal', 'postcode'],
  location: ['location', 'site', 'site location', 'city state'],
  pay: ['pay', 'rate', 'price', 'budget', 'amount', 'pay rate', 'compensation', 'total pay', 'payment', 'labor rate'],
  payType: ['pay type', 'rate type', 'pricing type', 'payment type'],
  startDate: ['start', 'start date', 'scheduled', 'scheduled date', 'service date', 'date', 'schedule', 'scheduled start', 'start time'],
  endDate: ['end', 'end date', 'due date', 'complete by', 'scheduled end'],
  estHours: ['hours', 'estimated hours', 'est hours', 'duration', 'duration hours'],
  skills: ['skills', 'skill', 'category', 'type of work', 'work type', 'service type', 'tags'],
  requirements: ['requirements', 'qualifications', 'required', 'certifications', 'tools required'],
  company: ['company', 'client', 'customer', 'buyer', 'end client', 'account'],
};

const normHeader = (h) => String(h || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** Map headers → canonical fields. Returns { mapping: {field: index}, unmapped: [header] }. */
export function autoMapHeaders(headers) {
  const mapping = {};
  const used = new Set();
  const normalized = headers.map(normHeader);
  // Exact alias matches first, then "contains" matches for leftovers.
  for (const pass of ['exact', 'contains']) {
    for (const [field, aliases] of Object.entries(FIELD_ALIASES)) {
      if (mapping[field] != null) continue;
      const idx = normalized.findIndex((h, i) => !used.has(i) && aliases.some((a) => (pass === 'exact' ? h === a : h.includes(a) && a.length > 3)));
      if (idx !== -1) {
        mapping[field] = idx;
        used.add(idx);
      }
    }
  }
  const unmapped = headers.filter((_, i) => !used.has(i));
  return { mapping, unmapped };
}

function splitList(value) {
  return String(value || '')
    .split(/[;,|\n]/)
    .map((s) => normalizeWhitespace(s))
    .filter(Boolean);
}

function recordToInput(get) {
  const payRaw = get('pay');
  const payType = String(get('payType') || '').toLowerCase();
  const payText = payRaw ? `${/^\$/.test(payRaw) ? '' : '$'}${payRaw} ${payType.includes('hour') ? 'per hour' : payType.includes('fix') || payType.includes('flat') ? 'flat' : ''}` : '';
  const locationText = [get('address'), get('location'), [get('city'), get('state')].filter(Boolean).join(', '), get('zip')].filter(Boolean).join(' ');
  return {
    title: get('title') || (get('description') || '').split(/[.\n]/)[0],
    description: get('description') || '',
    externalId: get('externalId') || null,
    externalUrl: get('externalUrl') || null,
    location: { city: get('city') || null, state: get('state') || null, zip: get('zip') || null },
    locationText,
    payText,
    schedule: { startDate: get('startDate') || null, endDate: get('endDate') || null, estHours: get('estHours') || null },
    requirements: splitList(get('requirements')),
    poster: { name: get('company') || null, type: 'client' },
  };
}

/** Build reviewable drafts. Each draft is a normalized job with status 'draft'. */
export function draftsFromRecords(rows, mapping, { clientId = null, sourceLabel = 'Import' } = {}) {
  const drafts = [];
  const errors = [];
  rows.slice(0, IMPORT_LIMITS.maxRows).forEach((row, i) => {
    const get = (field) => (mapping[field] != null ? normalizeWhitespace(row[mapping[field]] ?? '') : '');
    const input = recordToInput(get);
    if (!input.title || input.title.length < 4) {
      errors.push({ row: i + 2, message: 'Missing title — row skipped.' });
      return;
    }
    drafts.push(toDraft(input, { clientId, sourceLabel }));
  });
  if (rows.length > IMPORT_LIMITS.maxRows) errors.push({ row: null, message: `Only the first ${IMPORT_LIMITS.maxRows} rows were imported.` });
  return { drafts: uniqueDraftIds(drafts), errors };
}

/**
 * Turn a createJob input into a reviewable client draft (status 'draft', sourceId 'leta-client').
 * Ids are deterministic, so re-importing the same file yields the same ids — and re-importing a
 * corrected file (edited description, pay, end date…) updates the same jobs instead of creating
 * duplicates. `idSalt` is optional extra identity for inputs with no stable key (importText passes
 * a hash of the pasted ticket); structured rows never set it.
 */
export function toDraft(input, { clientId = null, sourceLabel = 'Import', idSalt = '' } = {}) {
  const job = createJob({ ...input, sourceId: 'leta-client', sourceName: 'Leta', status: 'draft', applyMode: 'leta' });
  job.import = { label: sourceLabel, originalExternalId: input.externalId || null, originalUrl: input.externalUrl || null };
  job.clientId = clientId;
  // Imported jobs are recreated on Leta: the external URL is kept for reference only.
  job.externalUrl = null;
  // Without a work-order id, identify the row by the fields that tell two sites/visits apart: a
  // store rollout often repeats the same title, city and date on every row and differs only by
  // street address / ZIP. Mutable content (description, pay, end date) stays out of the id so an
  // edited re-import updates the existing job; exact duplicate rows are split by uniqueDraftIds.
  const ref = input.externalId || fnv1a64([
    job.title,
    input.locationText || '',
    job.location.city || '',
    job.location.state || '',
    job.location.zip || '',
    job.schedule.startDate || '',
    input.externalUrl || '',
    ...(idSalt ? [idSalt] : []),
  ].join('|'));
  // Scope ids per client so two clients importing the same work-order number never collide.
  job.id = jobDocId('leta-client', fnv1a64(`${clientId || 'anon'}|${ref}`));
  job.contentHash = contentHash(job);
  return job;
}

/**
 * Within one import, give a repeated id (identical rows, or a work-order number listed twice) a
 * stable ordinal suffix. The portal de-duplicates drafts by id, so a collision would silently
 * drop rows; the suffix keeps every row while staying deterministic for the same file.
 */
function uniqueDraftIds(drafts) {
  const seen = new Map();
  for (const draft of drafts) {
    const n = (seen.get(draft.id) || 0) + 1;
    seen.set(draft.id, n);
    if (n > 1) draft.id = jobDocId('leta-client', fnv1a64(`${draft.id}#${n}`));
  }
  return drafts;
}

/** CSV text → { headers, mapping, unmapped, drafts, errors } */
export function importCsv(text, options = {}) {
  if (String(text || '').length > IMPORT_LIMITS.maxBytes) return { headers: [], mapping: {}, unmapped: [], drafts: [], errors: [{ row: null, message: 'File is larger than 2 MB.' }] };
  const rows = parseCsv(text);
  if (rows.length < 2) return { headers: rows[0] || [], mapping: {}, unmapped: [], drafts: [], errors: [{ row: null, message: 'Need a header row and at least one job row.' }] };
  const [headers, ...body] = rows;
  const { mapping, unmapped } = options.mapping ? { mapping: options.mapping, unmapped: [] } : autoMapHeaders(headers);
  const { drafts, errors } = draftsFromRecords(body, mapping, options);
  if (mapping.title == null) errors.unshift({ row: null, message: 'No title column detected — map one manually.' });
  return { headers, mapping, unmapped, drafts, errors };
}

const LD_UNIT_TO_PERIOD = { HOUR: 'hour', DAY: 'day', WEEK: 'week', MONTH: 'month', YEAR: 'year' };

/** schema.org JobPosting (JSON-LD) → createJob input. Shared with the aggregator's URL import. */
export function jobPostingToInput(ld) {
  if (!ld || typeof ld !== 'object') return null;
  const loc = Array.isArray(ld.jobLocation) ? ld.jobLocation[0] : ld.jobLocation;
  const addr = loc?.address || {};
  const salary = ld.baseSalary || ld.estimatedSalary;
  const sv = salary?.value || {};
  const min = Number(sv.minValue ?? sv.value ?? (typeof salary?.value === 'number' ? salary.value : NaN));
  const max = Number(sv.maxValue ?? NaN);
  const unit = String(sv.unitText || salary?.unitText || '').toUpperCase();
  const employment = [].concat(ld.employmentType || []).join(' ').toUpperCase();
  const identifier = typeof ld.identifier === 'object' ? ld.identifier?.value : ld.identifier;
  const text = (v) => (typeof v === 'string' || typeof v === 'number' ? normalizeWhitespace(String(v)) : '');
  return {
    title: ld.title || ld.name || '',
    description: ld.description || '',
    externalId: identifier != null ? String(identifier) : null,
    externalUrl: ld.url || null,
    // Full address line (street included) so two postings with the same title and city stay distinct.
    locationText: [text(addr.streetAddress), [text(addr.addressLocality), text(addr.addressRegion)].filter(Boolean).join(', '), text(addr.postalCode)].filter(Boolean).join(' '),
    postedAt: ld.datePosted || null,
    expiresAt: ld.validThrough || null,
    kind: employment.includes('CONTRACTOR') || employment.includes('TEMPORARY') ? 'contract' : employment.includes('FULL_TIME') || employment.includes('PART_TIME') ? 'job' : undefined,
    workType: String(ld.jobLocationType || '').toUpperCase() === 'TELECOMMUTE' ? 'remote' : undefined,
    location: {
      city: addr.addressLocality || null,
      state: addr.addressRegion || null,
      zip: addr.postalCode || null,
      remote: String(ld.jobLocationType || '').toUpperCase() === 'TELECOMMUTE',
    },
    pay: Number.isFinite(min) ? { min, max: Number.isFinite(max) ? max : null, period: LD_UNIT_TO_PERIOD[unit] || 'job', currency: salary?.currency || 'USD' } : undefined,
    poster: { name: ld.hiringOrganization?.name || null, type: 'company' },
  };
}

function findJobPostings(node, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    node.forEach((n) => findJobPostings(n, out));
    return out;
  }
  const type = [].concat(node['@type'] || []);
  if (type.includes('JobPosting')) out.push(node);
  if (node['@graph']) findJobPostings(node['@graph'], out);
  return out;
}

/** JSON text → { drafts, errors } */
export function importJson(text, { clientId = null, sourceLabel = 'JSON import' } = {}) {
  let data;
  try {
    data = JSON.parse(String(text || ''));
  } catch (err) {
    return { drafts: [], errors: [{ row: null, message: `Invalid JSON: ${err.message}` }] };
  }
  const postings = findJobPostings(data);
  if (postings.length) {
    return { drafts: uniqueDraftIds(postings.slice(0, IMPORT_LIMITS.maxRows).map((p) => toDraft(jobPostingToInput(p), { clientId, sourceLabel }))), errors: [] };
  }
  const list = Array.isArray(data) ? data : Array.isArray(data?.jobs) ? data.jobs : Array.isArray(data?.data) ? data.data : [data];
  const objects = list.filter((o) => o && typeof o === 'object');
  if (!objects.length) return { drafts: [], errors: [{ row: null, message: 'No job objects found.' }] };
  const headers = [...new Set(objects.flatMap((o) => Object.keys(o)))];
  const rows = objects.map((o) => headers.map((h) => (o[h] == null ? '' : typeof o[h] === 'object' ? JSON.stringify(o[h]) : String(o[h]))));
  const { mapping } = autoMapHeaders(headers);
  return draftsFromRecords(rows, mapping, { clientId, sourceLabel });
}

/**
 * Blended ticket → per-job pay: the guaranteed base fee as the minimum and, when the ticket gives
 * an hours estimate, the estimated total (same math as the calculator, incl. any hours cap) as the
 * maximum — e.g. "$100 for the first 2 hours, then $40/hr", est 3 h → $100–$140 per job.
 * Returns undefined for non-blended tickets so the normal text parsing applies.
 */
function blendedPay(parsed) {
  const b = parsed.payType === 'blended' ? parsed.blended : null;
  if (!b || !Number.isFinite(b.baseAmount)) return undefined;
  const total = parsed.estHours != null
    ? grossPay({ payType: 'blended', blended: b, estHours: parsed.estHours, maxHours: parsed.maxHours })
    : null;
  return { min: b.baseAmount, max: total != null && total > b.baseAmount ? Math.round(total * 100) / 100 : null, period: 'job' };
}

/** Pasted work-order text → one draft. */
export function importText(text, { clientId = null } = {}) {
  const parsed = parseTicketText(text);
  if (!parsed.title) return { drafts: [], errors: [{ row: null, message: 'Could not find a title — add a first line describing the job.' }], parsed };
  const amountText = parsed.amount != null ? `$${parsed.amount}${parsed.payType === 'hourly' ? '/hr' : ' flat'}` : '';
  const input = {
    title: parsed.title,
    description: String(text || '').slice(0, 12000),
    locationText: [parsed.location.city, parsed.location.state, parsed.location.zip].filter(Boolean).join(' '),
    location: parsed.location,
    // Blended pay ("$100 for the first 2 hours, then $40/hr") has no single rate: re-parsing it as
    // text would read the base fee as $100/hr. Store it structurally instead (see blendedPay).
    pay: blendedPay(parsed),
    payText: amountText,
    schedule: { estHours: parsed.estHours },
    requirements: parsed.requirements,
    skills: parsed.skills,
    externalUrl: parsed.url,
  };
  // Two pasted tickets can share a title and town and differ only in their text, so the ticket text
  // itself is part of a pasted draft's identity (pasting the same ticket twice still dedupes).
  const sourceLabel = parsed.sourceName ? `Pasted from ${parsed.sourceName}` : 'Pasted text';
  return { drafts: [toDraft(input, { clientId, sourceLabel, idSalt: fnv1a64(String(text || '')) })], errors: [], parsed };
}
