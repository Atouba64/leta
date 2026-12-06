/**
 * Ashby Public Job Posting API (no key): an employer's published openings.
 * Docs: https://developers.ashbyhq.com/docs/public-job-posting-api
 *
 *   GET https://api.ashbyhq.com/posting-api/job-board/{board}?includeCompensation=true
 *
 * Returns ALL listed openings → snapshot: true.
 */
import { decodeEntities } from '../core.js';
import { SLUG, asList, prettySlug, toIso } from './common.js';

export const ASHBY_API = 'https://api.ashbyhq.com/posting-api/job-board';

const INTERVAL_TO_PERIOD = {
  '1 HOUR': 'hour',
  '1 DAY': 'day',
  '1 WEEK': 'week',
  '1 MONTH': 'month',
  '1 YEAR': 'year',
};

function kindFromEmploymentType(employmentType) {
  const e = String(employmentType || '').toLowerCase();
  if (e === 'contract' || e === 'temporary') return 'contract';
  if (e === 'fulltime' || e === 'parttime' || e === 'intern') return 'job';
  return undefined;
}

function workTypeOf(job) {
  const w = String(job.workplaceType || '').toLowerCase();
  if (w === 'onsite') return 'onsite';
  if (w === 'remote' || job.isRemote === true) return 'remote';
  if (w === 'hybrid') return 'hybrid';
  return undefined;
}

function cleanAshbyLocation(raw) {
  return String(raw || '')
    .replace(/\s*[-,]\s*(US|USA|United States)\s*$/i, '')
    .trim();
}

function payFromCompensation(comp) {
  const parts = Array.isArray(comp?.summaryComponents)
    ? comp.summaryComponents
    : Array.isArray(comp?.scrapeableCompensationSalarySummary?.summaryComponents)
      ? comp.scrapeableCompensationSalarySummary.summaryComponents
      : [];
  const salary = parts.find((c) => Number.isFinite(Number(c?.minValue)) && INTERVAL_TO_PERIOD[String(c?.interval || '').toUpperCase()]);
  if (!salary) return undefined;
  const min = Number(salary.minValue);
  const max = Number.isFinite(Number(salary.maxValue)) && Number(salary.maxValue) !== min ? Number(salary.maxValue) : null;
  return {
    min,
    max,
    currency: salary.currencyCode || 'USD',
    period: INTERVAL_TO_PERIOD[String(salary.interval || '').toUpperCase()] || 'year',
  };
}

/** Map one Ashby job JSON object to a createJob() input. */
export function mapAshbyJob(j, board) {
  const primary = cleanAshbyLocation(j.location);
  const secondary = Array.isArray(j.secondaryLocations)
    ? j.secondaryLocations.map((s) => cleanAshbyLocation(s?.location)).filter(Boolean)
    : [];
  const locationText = [primary, ...secondary].filter(Boolean).join('; ');
  const pay = payFromCompensation(j.compensation);

  return {
    externalId: `${board}-${j.id}`,
    externalUrl: j.jobUrl || j.applyUrl,
    title: j.title,
    description: j.descriptionHtml ? decodeEntities(j.descriptionHtml) : j.descriptionPlain || '',
    locationText,
    postedAt: toIso(j.publishedAt),
    kind: kindFromEmploymentType(j.employmentType),
    workType: workTypeOf(j),
    pay,
    payText: pay ? undefined : j.compensation?.compensationTierSummary || undefined,
    poster: { name: prettySlug(board), type: 'company' },
  };
}

export default {
  type: 'ashby',
  snapshot: true,
  staleAfterDays: null,
  defaultDailyRequestBudget: null,

  missingConfig(config) {
    return asList(config.boards).length ? null : `no boards configured (config/aggregator or ${config.boardsEnv || 'ASHBY_BOARDS'})`;
  },

  async fetch(ctx) {
    const items = [];
    const warnings = [];
    let complete = true;
    for (const board of asList(ctx.config.boards)) {
      if (!SLUG.test(board)) {
        warnings.push(`invalid board token "${String(board).slice(0, 40)}" skipped`);
        continue;
      }
      try {
        const { json } = await ctx.http.json(`${ASHBY_API}/${encodeURIComponent(board)}?includeCompensation=true`);
        for (const j of json?.jobs || []) {
          if (!j || j.isListed === false) continue;
          items.push(mapAshbyJob(j, board));
        }
      } catch (err) {
        if (err.status === 404) {
          warnings.push(`board ${board} not found (404)`);
          continue;
        }
        warnings.push(`board ${board}: ${err.message}`);
        complete = false;
      }
    }
    return { items, complete, warnings };
  },
};
