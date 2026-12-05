/**
 * Adzuna job search API (keyed, licensed aggregation — attribution required).
 * Docs: https://developer.adzuna.com/
 *
 *   GET https://api.adzuna.com/v1/api/jobs/{country}/search/{page}
 *       ?app_id=…&app_key=…&what=…&where=…&results_per_page=50&max_days_old=14&sort_by=date
 *
 * Attribution: `redirect_url` is kept as externalUrl so every click goes through Adzuna,
 * and the UI must show "Jobs by Adzuna" on these listings (their terms).
 * Search results are a window → snapshot: false (close after staleAfterDays unseen).
 * Free developer keys are rate limited, so requests are paced (delayMs) and budgeted daily.
 */
import { stripHtml } from '../core.js';
import { BudgetExhaustedError, asList, toIso } from './common.js';

export const ADZUNA_API = 'https://api.adzuna.com/v1/api/jobs';

export function mapAdzunaResult(r) {
  const area = Array.isArray(r.location?.area) ? r.location.area : [];
  const predicted = String(r.salary_is_predicted ?? '0') === '1';
  const min = Number(r.salary_min);
  const max = Number(r.salary_max);
  const ref = Number.isFinite(max) ? max : min;
  const pay = !predicted && Number.isFinite(min) && min > 0
    ? { min, max: Number.isFinite(max) && max !== min ? max : null, currency: 'USD', period: ref < 300 ? 'hour' : 'year' }
    : undefined;
  const ct = String(r.contract_type || '').toLowerCase();
  return {
    externalId: String(r.id),
    externalUrl: r.redirect_url,
    title: stripHtml(r.title || ''),
    description: r.description || '',
    locationText: r.location?.display_name || '',
    location: {
      city: area.length > 2 ? area[area.length - 1] : null,
      state: area[1] || null,
      lat: r.latitude,
      lng: r.longitude,
      label: r.location?.display_name || null,
    },
    postedAt: toIso(r.created),
    kind: ct === 'contract' ? 'contract' : ct === 'permanent' ? 'job' : undefined,
    pay,
    poster: { name: r.company?.display_name || null, type: 'company' },
  };
}

export default {
  type: 'adzuna',
  snapshot: false,
  staleAfterDays: 21,
  defaultDailyRequestBudget: 200,

  missingConfig(config) {
    const missing = [];
    if (!config.appId) missing.push(config.appIdEnv || 'ADZUNA_APP_ID');
    if (!config.appKey) missing.push(config.appKeyEnv || 'ADZUNA_APP_KEY');
    return missing.length ? `missing ${missing.join(' and ')}` : null;
  },

  async fetch(ctx) {
    const { config } = ctx;
    const country = String(config.country || 'us').toLowerCase();
    if (!/^[a-z]{2}$/.test(country)) throw new Error(`invalid Adzuna country "${country}"`);
    const queries = asList(config.queries);
    const locations = asList(config.locations);
    const perPage = Math.min(50, Math.max(1, Number(config.resultsPerPage) || 50));
    const maxPages = Math.max(1, Number(config.maxPages) || 1);
    const delayMs = Math.max(0, Number(config.delayMs ?? 2500));
    const items = [];
    const warnings = [];
    let complete = true;
    let first = true;

    outer: for (const what of queries.length ? queries : ['field technician']) {
      for (const where of locations.length ? locations : ['']) {
        for (let page = 1; page <= maxPages; page += 1) {
          if (!first) await ctx.sleep(delayMs);
          first = false;
          const url = new URL(`${ADZUNA_API}/${country}/search/${page}`);
          url.searchParams.set('app_id', config.appId);
          url.searchParams.set('app_key', config.appKey);
          url.searchParams.set('what', what);
          if (where) url.searchParams.set('where', where);
          url.searchParams.set('results_per_page', String(perPage));
          url.searchParams.set('max_days_old', String(config.maxDaysOld || 14));
          url.searchParams.set('sort_by', 'date');
          url.searchParams.set('content-type', 'application/json');
          try {
            const { json } = await ctx.http.json(url.toString());
            const results = Array.isArray(json?.results) ? json.results : [];
            for (const r of results) items.push(mapAdzunaResult(r));
            if (results.length < perPage) break;
          } catch (err) {
            if (err instanceof BudgetExhaustedError) {
              warnings.push('daily request budget exhausted; remaining queries deferred');
              complete = false;
              break outer;
            }
            if (err.status === 401 || err.status === 403) throw err;
            warnings.push(`"${what}" in "${where || 'anywhere'}": ${err.message}`);
            complete = false;
            if (err.status === 429) break outer;
          }
        }
      }
    }
    return { items, complete, warnings };
  },
};
