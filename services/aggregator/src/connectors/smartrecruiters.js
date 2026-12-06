/**
 * SmartRecruiters Public Posting API (no key): published company openings.
 * Docs: https://developers.smartrecruiters.com/docs/posting-api
 *
 *   GET https://api.smartrecruiters.com/v1/companies/{company}/postings?country=us&destination=PUBLIC&limit=100&offset=0
 *
 * Returns all matching public postings (paginated) → snapshot: true.
 */
import { normalizeState } from '../core.js';
import { SLUG, asList, prettySlug, toIso } from './common.js';

export const SMARTRECRUITERS_API = 'https://api.smartrecruiters.com/v1/companies';

function titleCaseCity(city) {
  return String(city || '')
    .trim()
    .replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

function kindFromEmployment(emp) {
  const v = `${emp?.id || ''} ${emp?.label || ''}`.toLowerCase();
  if (/contract|temp|freelance|seasonal/.test(v)) return 'contract';
  if (/permanent|full|part|intern/.test(v)) return 'job';
  return undefined;
}

function buildLocation(loc = {}) {
  const city = loc.city ? titleCaseCity(loc.city) : null;
  const country = loc.country ? String(loc.country).toUpperCase().slice(0, 2) : 'US';
  const state = normalizeState(loc.region) || null;
  const zipMatch = /^(\d{5})/.exec(String(loc.postalCode || '').trim());
  const locationText = [city, state || loc.region, country === 'US' ? null : country].filter(Boolean).join(', ') || loc.fullLocation || '';
  return {
    locationText,
    location: {
      city,
      state,
      zip: zipMatch ? zipMatch[1] : null,
      country,
      remote: Boolean(loc.remote),
      lat: loc.latitude != null ? Number(loc.latitude) : null,
      lng: loc.longitude != null ? Number(loc.longitude) : null,
    },
  };
}

/** Map one SmartRecruiters posting summary to a createJob() input. */
export function mapSmartRecruitersPosting(p, company) {
  const companyId = p.company?.identifier || company;
  const { locationText, location } = buildLocation(p.location);
  const workType = p.location?.remote ? 'remote' : p.location?.hybrid ? 'hybrid' : 'onsite';
  const meta = [
    p.typeOfEmployment?.label ? `Employment: ${p.typeOfEmployment.label}` : null,
    p.function?.label ? `Function: ${p.function.label}` : null,
    p.department?.label ? `Department: ${p.department.label}` : null,
    p.industry?.label ? `Industry: ${p.industry.label}` : null,
    p.experienceLevel?.label ? `Level: ${p.experienceLevel.label}` : null,
    p.location?.fullLocation ? `Location: ${p.location.fullLocation}` : null,
  ].filter(Boolean);

  return {
    externalId: `${companyId}-${p.id}`,
    externalUrl: `https://jobs.smartrecruiters.com/${encodeURIComponent(companyId)}/${encodeURIComponent(p.id)}`,
    title: p.name,
    description: meta.join(' · '),
    locationText,
    location,
    postedAt: toIso(p.releasedDate),
    kind: kindFromEmployment(p.typeOfEmployment),
    workType,
    poster: { name: p.company?.name || prettySlug(company), type: 'company' },
  };
}

export default {
  type: 'smartrecruiters',
  snapshot: true,
  staleAfterDays: null,
  defaultDailyRequestBudget: null,

  missingConfig(config) {
    return asList(config.companies).length
      ? null
      : `no companies configured (config/aggregator or ${config.companiesEnv || 'SMARTRECRUITERS_COMPANIES'})`;
  },

  async fetch(ctx) {
    const companies = asList(ctx.config.companies);
    const country = String(ctx.config.country || 'us').toLowerCase();
    const maxPages = Math.max(1, Number(ctx.config.maxPages) || 5);
    const pageSize = 100;
    const items = [];
    const warnings = [];
    let complete = true;
    let first = true;

    for (const company of companies) {
      if (!SLUG.test(company)) {
        warnings.push(`invalid company identifier "${String(company).slice(0, 40)}" skipped`);
        continue;
      }
      for (let page = 0; page < maxPages; page += 1) {
        if (!first) await ctx.sleep(120);
        first = false;
        const offset = page * pageSize;
        const url = new URL(`${SMARTRECRUITERS_API}/${encodeURIComponent(company)}/postings`);
        if (country) url.searchParams.set('country', country);
        url.searchParams.set('limit', String(pageSize));
        url.searchParams.set('offset', String(offset));
        try {
          const { json } = await ctx.http.json(url.toString());
          const rows = Array.isArray(json?.content) ? json.content : [];
          for (const p of rows) items.push(mapSmartRecruitersPosting(p, company));
          const total = Number(json?.totalFound);
          if (rows.length < pageSize || (Number.isFinite(total) && offset + rows.length >= total)) break;
          if (page + 1 >= maxPages) {
            warnings.push(`company ${company} truncated at ${maxPages * pageSize} postings`);
            complete = false;
          }
        } catch (err) {
          if (err.status === 404) {
            warnings.push(`company ${company} not found (404)`);
            break;
          }
          warnings.push(`company ${company}: ${err.message}`);
          complete = false;
          break;
        }
      }
    }
    return { items, complete, warnings };
  },
};
