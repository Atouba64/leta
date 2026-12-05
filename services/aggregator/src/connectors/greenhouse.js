/**
 * Greenhouse Job Board API (public, no key): an employer's published openings.
 * Docs: https://developers.greenhouse.io/job-board.html
 *
 *   GET https://boards-api.greenhouse.io/v1/boards/{board_token}/jobs?content=true
 *   GET https://boards-api.greenhouse.io/v1/boards/{board_token}/jobs/{id}?pay_transparency=true
 *
 * A board returns ALL its open jobs → snapshot: true. `content` is HTML that is itself
 * entity-escaped (&lt;p&gt;…), so it is decoded once before createJob strips tags.
 */
import { decodeEntities } from '../core.js';
import { SLUG, asList, prettySlug, toIso } from './common.js';

export const GREENHOUSE_API = 'https://boards-api.greenhouse.io/v1/boards';

function payFromRanges(ranges) {
  const r = Array.isArray(ranges) ? ranges[0] : null;
  if (!r || r.min_cents == null) return undefined;
  const min = Number(r.min_cents) / 100;
  const max = r.max_cents != null ? Number(r.max_cents) / 100 : null;
  if (!Number.isFinite(min)) return undefined;
  const ref = max ?? min;
  return { min, max, currency: r.currency_type || 'USD', period: ref >= 1000 ? 'year' : 'hour' };
}

export function mapGreenhouseJob(j, board) {
  return {
    externalId: `${board}-${j.id}`,
    externalUrl: j.absolute_url,
    title: j.title,
    description: decodeEntities(j.content || ''),
    locationText: j.location?.name || '',
    postedAt: toIso(j.first_published || j.updated_at),
    pay: payFromRanges(j.pay_input_ranges),
    poster: { name: j.company_name || prettySlug(board), type: 'company' },
  };
}

export default {
  type: 'greenhouse',
  snapshot: true,
  staleAfterDays: null,
  defaultDailyRequestBudget: null,

  missingConfig(config) {
    return asList(config.boards).length ? null : `no boards configured (config/aggregator or ${config.boardsEnv || 'GREENHOUSE_BOARDS'})`;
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
        const { json } = await ctx.http.json(`${GREENHOUSE_API}/${encodeURIComponent(board)}/jobs?content=true`);
        for (const j of json?.jobs || []) items.push(mapGreenhouseJob(j, board));
      } catch (err) {
        if (err.status === 404) {
          // Board deleted/renamed: it has no open jobs, so closing its listings is correct.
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
