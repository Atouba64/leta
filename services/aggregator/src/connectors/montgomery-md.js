/**
 * Montgomery County (MD) Active Solicitations — Socrata SODA API (no key).
 * Dataset: https://data.montgomerycountymd.gov/d/di6a-s568
 */
import { fnv1a64 } from '../core.js';

export const MONTGOMERY_MD_DEFAULT_URL = 'https://data.montgomerycountymd.gov/resource/di6a-s568.json';
export const MONTGOMERY_MD_PORTAL_URL = 'https://data.montgomerycountymd.gov/d/di6a-s568';

const MONTGOMERY_APPLY_STEPS = [
  {
    title: 'Inspect solicitation notice & buyer contact in dataMontgomery',
    detail: 'Use the solicitation number and buyer/department contact to request documents or submit per Montgomery County Procurement instructions.',
    url: MONTGOMERY_MD_PORTAL_URL,
  },
];

function cleanText(v) {
  return String(v ?? '').replace(/\s+/g, ' ').trim();
}

/** Extract YYYY-MM-DD when valid so createJob anchors calendar dates to Eastern time. */
function sodaDay(v) {
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(String(v || '').trim());
  return m ? m[1] : null;
}

export function isOpenMontgomeryRow(row) {
  if (!row || typeof row !== 'object') return false;
  const status = cleanText(row.status);
  if (status && !/^(active|open)/i.test(status)) return false;
  const cp = cleanText(row.cancelledpostponed);
  if (cp && /cancel/i.test(cp)) return false;
  return Boolean(cleanText(row.description));
}

/** Map one Socrata di6a-s568 solicitation record to a createJob() input. */
export function mapMontgomeryRow(row) {
  const solNum = cleanText(row.number);
  const title = cleanText(row.description);
  const dept = cleanText(row.department);
  const contact = cleanText(row.deptcontact);
  const buyer = cleanText(row.buyer);
  const solType = cleanText(row.type);
  const lsbrp = /^y/i.test(cleanText(row.lsbrpindicator));

  const requirements = [
    solType ? `Procurement type: ${solType}` : null,
    dept ? `Department: ${dept}` : null,
    lsbrp ? 'Local Small Business Reserve Program (LSBRP) applies' : null,
    contact ? `Department contact: ${contact}` : null,
    buyer && buyer !== '--' ? `Buyer: ${buyer}` : null,
  ].filter(Boolean);

  return {
    externalId: solNum || `mc-${fnv1a64(title)}`,
    externalUrl: MONTGOMERY_MD_PORTAL_URL,
    title,
    summary: [`Solicitation ${solNum || 'N/A'}`, ...requirements].filter(Boolean).join(' · ').slice(0, 600),
    description: requirements.join('\n'),
    kind: 'bid',
    postedAt: sodaDay(row.issuancedate),
    expiresAt: sodaDay(row.closingdate),
    locationText: 'Montgomery County, MD',
    location: { city: 'Rockville', state: 'MD', label: 'Montgomery County, MD' },
    identifiers: { solicitationNumber: solNum || null },
    requirements,
    applyMode: 'external_guided',
    applySteps: MONTGOMERY_APPLY_STEPS,
    sourceName: 'Montgomery County MD Procurement',
    poster: { name: dept ? `Montgomery County MD — ${dept}` : 'Montgomery County MD', type: 'agency' },
  };
}

export default {
  type: 'montgomery_md',
  snapshot: true,
  staleAfterDays: null,
  defaultDailyRequestBudget: null,

  missingConfig(config) {
    return config.feedUrl ? null : 'missing feedUrl for Montgomery County MD SODA endpoint';
  },

  async fetch(ctx) {
    const baseUrl = ctx.config.feedUrl || MONTGOMERY_MD_DEFAULT_URL;
    const maxPages = Math.max(1, Number(ctx.config.maxPages) || 5);
    const pageSize = 1000;
    const seen = new Set();
    const items = [];
    const warnings = [];
    let complete = true;

    for (let page = 0; page < maxPages; page += 1) {
      const url = new URL(baseUrl);
      url.searchParams.set('$limit', String(pageSize));
      url.searchParams.set('$offset', String(page * pageSize));
      try {
        const { json } = await ctx.http.json(url.toString(), { retries: 2 });
        if (!Array.isArray(json)) throw new Error('unexpected non-array Socrata response');
        for (const row of json) {
          if (!isOpenMontgomeryRow(row)) continue;
          const mapped = mapMontgomeryRow(row);
          if (seen.has(mapped.externalId)) continue;
          seen.add(mapped.externalId);
          items.push(mapped);
        }
        if (json.length < pageSize) break;
        if (page + 1 >= maxPages) {
          warnings.push(`Montgomery MD truncated after ${items.length} rows`);
          complete = false;
        }
      } catch (err) {
        warnings.push(`Montgomery MD fetch failed: ${err.message}`);
        complete = false;
        break;
      }
    }
    return { items, complete, warnings };
  },
};
