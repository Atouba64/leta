/**
 * Lever Postings API (public, no key): a company's published postings.
 * Docs: https://github.com/lever/postings-api
 *
 *   GET https://api.lever.co/v0/postings/{company}?mode=json
 *   GET https://api.lever.co/v0/postings/{company}/{postingId}?mode=json
 *   EU accounts: api.eu.lever.co (configure as "eu:company")
 *
 * Returns ALL published postings → snapshot: true.
 */
import { SLUG, asList, prettySlug, toIso } from './common.js';

export function leverApiBase(region) {
  return region === 'eu' ? 'https://api.eu.lever.co/v0/postings' : 'https://api.lever.co/v0/postings';
}

/** "acme" | "eu:acme" → { region, company } */
export function parseLeverCompany(entry) {
  const s = String(entry || '').trim();
  const m = /^(eu|us|global):(.+)$/i.exec(s);
  return m ? { region: m[1].toLowerCase() === 'eu' ? 'eu' : 'global', company: m[2] } : { region: 'global', company: s };
}

const INTERVAL_TO_PERIOD = {
  'per-hour-wage': 'hour',
  'per-day-wage': 'day',
  'per-week-salary': 'week',
  'per-month-salary': 'month',
  'per-year-salary': 'year',
  'one-time': 'job',
};

function kindFromCommitment(commitment) {
  const c = String(commitment || '').toLowerCase();
  if (/contract|temporary|temp\b|freelance/.test(c)) return 'contract';
  if (/full[- ]?time|part[- ]?time|permanent|intern/.test(c)) return 'job';
  return undefined;
}

function workTypeOf(workplaceType) {
  const w = String(workplaceType || '').toLowerCase();
  return ['onsite', 'remote', 'hybrid'].includes(w) ? w : undefined;
}

function listItems(html) {
  return String(html || '')
    .split(/<\/li>/i)
    .map((s) => s.replace(/<[^>]+>/g, ' ').trim())
    .filter(Boolean);
}

export function mapLeverPosting(p, company) {
  const lists = Array.isArray(p.lists) ? p.lists : [];
  const description = [
    p.description || p.descriptionPlain || '',
    ...lists.map((l) => `<h3>${l.text || ''}</h3><ul>${l.content || ''}</ul>`),
    p.additional || '',
  ].join('\n');
  const reqList = lists.find((l) => /require|qualif|skills|you have|you bring/i.test(l.text || ''));
  const sr = p.salaryRange;
  const pay = sr && Number.isFinite(Number(sr.min))
    ? { min: Number(sr.min), max: Number.isFinite(Number(sr.max)) ? Number(sr.max) : null, currency: sr.currency || 'USD', period: INTERVAL_TO_PERIOD[sr.interval] || 'year' }
    : undefined;
  const categories = p.categories || {};
  return {
    externalId: `${company}-${p.id}`,
    externalUrl: p.hostedUrl || p.applyUrl,
    title: p.text,
    description,
    locationText: categories.location || (Array.isArray(categories.allLocations) ? categories.allLocations.join('; ') : ''),
    postedAt: toIso(p.createdAt),
    kind: kindFromCommitment(categories.commitment),
    workType: workTypeOf(p.workplaceType),
    pay,
    payText: pay ? undefined : p.salaryDescriptionPlain || p.salaryDescription || undefined,
    requirements: reqList ? listItems(reqList.content) : [],
    poster: { name: prettySlug(company), type: 'company' },
  };
}

export default {
  type: 'lever',
  snapshot: true,
  staleAfterDays: null,
  defaultDailyRequestBudget: null,

  missingConfig(config) {
    return asList(config.companies).length ? null : `no companies configured (config/aggregator or ${config.companiesEnv || 'LEVER_COMPANIES'})`;
  },

  async fetch(ctx) {
    const items = [];
    const warnings = [];
    let complete = true;
    for (const entry of asList(ctx.config.companies)) {
      const { region, company } = parseLeverCompany(entry);
      if (!SLUG.test(company)) {
        warnings.push(`invalid company slug "${String(company).slice(0, 40)}" skipped`);
        continue;
      }
      try {
        const { json } = await ctx.http.json(`${leverApiBase(region)}/${encodeURIComponent(company)}?mode=json`);
        for (const p of Array.isArray(json) ? json : []) items.push(mapLeverPosting(p, company));
      } catch (err) {
        if (err.status === 404) {
          warnings.push(`company ${company} not found (404)`);
          continue;
        }
        warnings.push(`company ${company}: ${err.message}`);
        complete = false;
      }
    }
    return { items, complete, warnings };
  },
};
