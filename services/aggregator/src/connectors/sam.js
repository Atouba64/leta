/**
 * SAM.gov Contract Opportunities. Spec: docs/research/sources-government.md
 * ("SAM.gov API connector spec"). Two official paths:
 *
 * 1. Nightly public CSV extract — no key, no quota (primary).
 *      GET https://sam.gov/api/prod/fileextractservices/v1/api/download/Contract%20Opportunities/datagov/ContractOpportunitiesFullCSV.csv?privacy=Public
 *      ~241 MB, Windows-1252, 302 → signed S3 URL, regenerated ~04:30 GMT. Streamed and filtered
 *      while parsing; conditional GET (If-None-Match / If-Modified-Since) so unchanged files cost
 *      one tiny 304. It lists every active notice → a CSV run is a SNAPSHOT (missing = closed).
 *
 * 2. Get Opportunities Public API v2 — keyed, intra-day freshness.
 *      GET https://api.sam.gov/opportunities/v2/search?api_key=…&postedFrom=MM/dd/yyyy&postedTo=MM/dd/yyyy
 *          &limit=1000&offset=0&ptype=o&ptype=k&ptype=r&ptype=p&ptype=s
 *      ONE unfiltered date-window query (yesterday → today); NAICS/PSC/state are filtered locally
 *      because a personal key gets ~10 requests/day. Capped per run (maxRequestsPerRun, default 3)
 *      and per day (dailyRequestBudget, default 8). A window is not a full listing → not a snapshot.
 *
 * mode: 'auto' (default) → CSV on the first run of each UTC day, API on later runs if a key is
 *       set (CSV again otherwise; the conditional GET makes that ~free). 'csv' / 'api' force a path.
 *
 * Gotchas encoded here:
 *  - Invalid/expired keys return HTTP 404 with an EMPTY body (observed 2026-12-04), not 401/403.
 *    On the first call of a run that is treated as an auth failure (fail closed). 401/403 too.
 *  - 403/429 AFTER an earlier success = daily quota exhausted → stop, partial run.
 *  - `offset` is documented as a "page index"; whether it's a page number or a record offset is
 *    unverified → offsetMode 'page' (default) | 'record'.
 *  - `uiLink` only works for contracting officers; the public link is built from noticeId.
 *  - `description` is a URL that costs a request per call; never fetched here.
 *  - Keys expire every 90 days (SAM Terms) — see docs/platform/runbook.md.
 */
import { BudgetExhaustedError, asList, toIso } from './common.js';
import { CsvStreamParser } from '../feeds/csv.js';
import { redactUrl } from '../util/http.js';

export const SAM_SEARCH_URL = 'https://api.sam.gov/opportunities/v2/search';
export const SAM_CSV_URL = 'https://sam.gov/api/prod/fileextractservices/v1/api/download/Contract%20Opportunities/datagov/ContractOpportunitiesFullCSV.csv?privacy=Public';
export const SAM_REGISTRATION_URL = 'https://sam.gov/content/entity-registration';

/** Notice types we keep (both paths). Awards, J&As, surplus sales and bundling notices are dropped. */
const KEEP_TYPES = new Set(['solicitation', 'combined synopsis/solicitation', 'sources sought', 'presolicitation', 'special notice']);

export class SamAuthError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SamAuthError';
    this.code = 'sam_auth';
  }
}

export function samDate(d) {
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  return `${mm}/${dd}/${d.getUTCFullYear()}`;
}

/** SAM dates: ISO, "2026-12-03", or CSV "2026-12-03 10:15:22.123-05". */
export function samToIso(s) {
  if (!s) return null;
  const iso = toIso(s);
  if (iso) return iso;
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2})?)(?:\.\d+)?([+-]\d{2})(?::?(\d{2}))?$/.exec(String(s).trim());
  if (m) return toIso(`${m[1]}T${m[2]}${m[3]}:${m[4] || '00'}`);
  const d = /^(\d{4}-\d{2}-\d{2})/.exec(String(s));
  return d ? toIso(`${d[1]}T00:00:00Z`) : null;
}

const publicLink = (noticeId) => (noticeId ? `https://sam.gov/opp/${encodeURIComponent(noticeId)}/view` : null);
const countryCode = (c) => {
  const code = String(c || '').toUpperCase();
  return !code || code === 'USA' || code === 'US' ? 'US' : code.slice(0, 2);
};

const APPLY_STEPS = [
  { title: 'Active SAM.gov entity registration (free) — see Leta Launchpad', detail: 'Bidding on federal work requires an active SAM.gov entity registration (UEI). Registration is free.', url: SAM_REGISTRATION_URL },
  { title: "Respond per the notice's instructions before the deadline", detail: 'Read the full notice on SAM.gov and submit exactly as the contracting office instructs.' },
];

/** Common mapping from a normalized notice record → createJob input. */
function toInput(n) {
  const summary = [
    n.type,
    n.office,
    n.naics ? `NAICS ${n.naics}` : null,
    n.psc ? `PSC ${n.psc}` : null,
    n.setAside ? `Set-aside: ${n.setAside}` : null,
    n.deadline ? `Responses due ${n.deadline.slice(0, 10)}` : null,
  ].filter(Boolean).join(' · ');
  const desc = n.description ? String(n.description).replace(/\s+/g, ' ').trim().slice(0, 400) : '';
  return {
    externalId: n.noticeId,
    externalUrl: publicLink(n.noticeId),
    title: n.title,
    summary: desc ? `${summary}. ${desc}` : summary,
    kind: 'bid',
    postedAt: n.posted,
    expiresAt: n.deadline,
    locationText: [n.city, n.state].filter(Boolean).join(', '),
    location: { city: n.city || null, state: n.state || null, zip: n.zip || null, country: countryCode(n.country) },
    identifiers: { solicitationNumber: n.solNum || null, naics: n.naics ? [n.naics] : [], psc: n.psc || null },
    poster: { name: n.agency || null, type: 'agency' },
    requirements: n.setAside ? [n.setAside] : [],
    applyMode: 'external_guided',
    applySteps: APPLY_STEPS,
  };
}

/** API notice → createJob input. */
export function mapSamNotice(n) {
  const pop = n.placeOfPerformance || {};
  const agencyPath = String(n.fullParentPathName || '').split('.').map((s) => s.trim()).filter(Boolean);
  return toInput({
    noticeId: n.noticeId,
    title: n.title,
    type: n.type,
    office: agencyPath.length > 1 ? agencyPath[agencyPath.length - 1] : null,
    agency: agencyPath[0] || null,
    naics: n.naicsCode || null,
    psc: n.classificationCode || null,
    setAside: n.typeOfSetAsideDescription || null,
    deadline: samToIso(n.responseDeadLine || n.reponseDeadLine),
    posted: samToIso(n.postedDate),
    city: pop.city?.name,
    state: pop.state?.code,
    zip: pop.zip,
    country: pop.country?.code,
    solNum: n.solicitationNumber,
  });
}

/** CSV row (object keyed by header) → createJob input. */
export function mapSamCsvRow(r) {
  return toInput({
    noticeId: r.NoticeId,
    title: r.Title,
    type: r.Type,
    office: r.Office || r['Sub-Tier'] || null,
    agency: r['Department/Ind.Agency'] || null,
    naics: r.NaicsCode || null,
    psc: r.ClassificationCode || null,
    setAside: r.SetASide || null,
    deadline: samToIso(r.ResponseDeadLine),
    posted: samToIso(r.PostedDate),
    city: r.PopCity,
    state: r.PopState,
    zip: r.PopZip,
    country: r.PopCountry,
    solNum: r['Sol#'],
    description: r.Description,
  });
}

/** Local NAICS / PSC / state filter shared by both paths. Empty lists = no constraint. */
export function makeMatcher(config) {
  const naics = asList(config.naics).map(String);
  const psc = new Set(asList(config.psc).map((s) => String(s).toUpperCase()));
  const states = new Set(asList(config.states).map((s) => String(s).toUpperCase()));
  return ({ naics: code, psc: cls, state, type, active }) => {
    if (String(active || 'Yes').toLowerCase() === 'no') return false;
    if (!KEEP_TYPES.has(String(type || '').toLowerCase())) return false;
    if (naics.length || psc.size) {
      const naicsHit = code && naics.some((n) => String(code).startsWith(n));
      const pscHit = cls && psc.has(String(cls).toUpperCase());
      if (!naicsHit && !pscHit) return false;
    }
    if (states.size && state && !states.has(String(state).toUpperCase())) return false;
    return true;
  };
}

async function fetchApi(ctx) {
  const { config, now } = ctx;
  const limit = Math.min(1000, Math.max(1, Number(config.limit) || 1000));
  const maxRequests = Math.max(1, Number(config.maxRequestsPerRun) || 3);
  const lookbackDays = Math.min(364, Math.max(1, Number(config.lookbackDays) || 1));
  const offsetMode = config.offsetMode === 'record' ? 'record' : 'page';
  const match = makeMatcher(config);
  const from = new Date(now.getTime() - lookbackDays * 86_400_000);
  const items = [];
  const warnings = [];
  let complete = true;
  let fetched = 0;

  for (let page = 0; page < maxRequests; page += 1) {
    const url = new URL(SAM_SEARCH_URL);
    url.searchParams.set('api_key', config.apiKey);
    url.searchParams.set('postedFrom', samDate(from));
    url.searchParams.set('postedTo', samDate(now));
    url.searchParams.set('limit', String(limit));
    url.searchParams.set('offset', String(offsetMode === 'page' ? page : page * limit));
    for (const p of asList(config.ptypes ?? ['o', 'k', 'r', 'p', 's'])) url.searchParams.append('ptype', p);

    let json;
    try {
      ({ json } = await ctx.http.json(url.toString(), { timeoutMs: 30_000 }));
    } catch (err) {
      if (err instanceof BudgetExhaustedError) {
        warnings.push('daily request budget exhausted; window continues next run');
        complete = false;
        break;
      }
      const emptyBody = !String(err.body || '').trim();
      if (page === 0 && (err.status === 401 || err.status === 403 || (err.status === 404 && emptyBody))) {
        // Fail closed: an expired/invalid key looks like an empty 404 from api.sam.gov.
        throw new SamAuthError(`SAM.gov rejected the API key (HTTP ${err.status}${emptyBody ? ', empty body' : ''}) — key missing, invalid or expired (keys expire every 90 days; see runbook)`);
      }
      if (err.status === 404 && page === 0) break; // documented "no data"
      if (err.status === 429 || err.status === 403) warnings.push('quota exhausted mid-run (403/429 after earlier success)');
      else warnings.push(`page ${page}: ${redactUrl(err.message)}`);
      complete = false;
      break;
    }
    const data = Array.isArray(json?.opportunitiesData) ? json.opportunitiesData : [];
    fetched += data.length;
    for (const n of data) {
      const pop = n.placeOfPerformance || {};
      if (!match({ naics: n.naicsCode, psc: n.classificationCode, state: pop.state?.code, type: n.type || n.baseType, active: n.active })) continue;
      items.push(mapSamNotice(n));
    }
    const total = Number(json?.totalRecords ?? data.length);
    if (data.length < limit || fetched >= total) break;
    if (page === maxRequests - 1) {
      warnings.push(`window truncated at ${fetched} of ${total} records (maxRequestsPerRun=${maxRequests})`);
      complete = false;
    }
  }
  return { items, complete, warnings, snapshot: false };
}

async function fetchCsv(ctx) {
  const { config } = ctx;
  const prev = ctx.cursor?.csv || {};
  const headers = {};
  if (prev.etag) headers['if-none-match'] = prev.etag;
  if (prev.lastModified) headers['if-modified-since'] = prev.lastModified;
  const res = await ctx.http.stream(config.csvUrl || SAM_CSV_URL, { headers, timeoutMs: config.csvTimeoutMs || 240_000, budgeted: false });
  const day = ctx.now.toISOString().slice(0, 10);
  if (res.status === 304) {
    return { items: [], notModified: true, complete: true, warnings: [], cursor: { ...ctx.cursor, csv: { ...prev, day } } };
  }
  if (res.status !== 200) throw new Error(`SAM CSV extract responded HTTP ${res.status}`);

  const match = makeMatcher(config);
  const parser = new CsvStreamParser();
  const decoder = new TextDecoder('windows-1252');
  const maxBytes = Number(config.csvMaxBytes) || 600 * 1024 * 1024;
  const items = [];
  let header = null;
  let bytes = 0;
  let rows = 0;
  const onRow = (cells) => {
    if (!header) {
      header = cells.map((h) => h.replace(/^﻿/, '').trim());
      return;
    }
    rows += 1;
    const r = {};
    for (let i = 0; i < header.length; i += 1) r[header[i]] = cells[i] ?? '';
    if (match({ naics: r.NaicsCode, psc: r.ClassificationCode, state: r.PopState, type: r.Type, active: r.Active })) items.push(mapSamCsvRow(r));
  };
  for await (const chunk of res.body) {
    bytes += chunk.length;
    if (bytes > maxBytes) throw new Error(`SAM CSV larger than ${maxBytes} bytes; refusing`);
    for (const cells of parser.push(decoder.decode(chunk, { stream: true }))) onRow(cells);
  }
  for (const cells of parser.push(decoder.decode())) onRow(cells);
  for (const cells of parser.end()) onRow(cells);
  if (!header || !header.includes('NoticeId')) throw new Error('SAM CSV header not recognized (missing NoticeId column)');

  return {
    items,
    complete: true,
    snapshot: true,
    warnings: [],
    stats: { csvRows: rows, csvBytes: bytes },
    cursor: { ...ctx.cursor, csv: { etag: res.headers?.get?.('etag') || null, lastModified: res.headers?.get?.('last-modified') || null, day } },
  };
}

export function pickMode(config, cursor, now) {
  const mode = config.mode || 'auto';
  if (mode === 'csv') return 'csv';
  if (mode === 'api') return 'api';
  const today = now.toISOString().slice(0, 10);
  if (cursor?.csv?.day !== today) return 'csv';
  return config.apiKey ? 'api' : 'csv';
}

/** SAM.gov public API keys expire 90 days after issue. Warn from day 75, escalate from day 85. */
export const SAM_KEY_LIFETIME_DAYS = 90;
export const SAM_KEY_WARN_DAYS = 75;
export const SAM_KEY_CRITICAL_DAYS = 85;

/**
 * Key-age check driven by SAM_API_KEY_ISSUED_AT (ISO date, set when the key is rotated).
 * Returns null when no key / no issue date, else { level: 'ok'|'warn'|'critical', ageDays, message }.
 */
export function samKeyAge(config, now) {
  if (!config.apiKey || !config.apiKeyIssuedAt) return null;
  const issued = Date.parse(config.apiKeyIssuedAt);
  if (!Number.isFinite(issued)) return { level: 'warn', ageDays: null, message: 'SAM_API_KEY_ISSUED_AT is not a valid date (use YYYY-MM-DD)' };
  const ageDays = Math.floor((now.getTime() - issued) / 86_400_000);
  const left = SAM_KEY_LIFETIME_DAYS - ageDays;
  if (ageDays >= SAM_KEY_CRITICAL_DAYS) return { level: 'critical', ageDays, message: `SAM_API_KEY is ${ageDays} days old (${left > 0 ? `expires in ${left} days` : 'probably expired'}) — rotate it now (runbook: SAM key rotation)` };
  if (ageDays >= SAM_KEY_WARN_DAYS) return { level: 'warn', ageDays, message: `SAM_API_KEY is ${ageDays} days old (expires in ${left} days) — schedule a rotation (runbook: SAM key rotation)` };
  return { level: 'ok', ageDays, message: null };
}

export default {
  type: 'sam',
  snapshot: false, // per-run override: CSV runs report snapshot: true
  staleAfterDays: 45,
  defaultDailyRequestBudget: 8,

  missingConfig(config) {
    if ((config.mode || 'auto') === 'api' && !config.apiKey) return `missing ${config.keyEnv || 'SAM_API_KEY'} (mode=api)`;
    return null;
  },

  async fetch(ctx) {
    const age = samKeyAge(ctx.config, ctx.now);
    if (age?.message) {
      // Structured fields make a log-based alert trivial: jsonPayload.samKeyAgeLevel="critical".
      const fields = { samKeyAgeDays: age.ageDays, samKeyAgeLevel: age.level };
      if (age.level === 'critical') ctx.log.error(age.message, fields);
      else ctx.log.warn(age.message, fields);
    }
    const out = await (pickMode(ctx.config, ctx.cursor, ctx.now) === 'api' ? fetchApi(ctx) : fetchCsv(ctx));
    if (age?.message) out.warnings = [age.message, ...(out.warnings || [])];
    if (age?.ageDays != null) out.stats = { ...(out.stats || {}), samKeyAgeDays: age.ageDays };
    return out;
  },
};
