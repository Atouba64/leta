/**
 * Job search: matching, sorting and URL-query (de)serialization.
 * Used by the jobs board (browser) and saved-search alerts (aggregator service).
 *
 * Query shape:
 *   { q, skills[], kinds[], categories[], groups[], states[], remote, minHourly, sourceIds[], applyModes[] }
 */
import { hourlyEquivalent } from './pay.js';
import { categoryOf, SOURCE_CATEGORIES } from './registry.js';
import { skillLabel } from './taxonomy.js';

export const SORTS = {
  newest: 'Newest',
  pay: 'Highest pay',
  closing: 'Closing soon',
  relevance: 'Best match',
};

export function emptyQuery() {
  return { q: '', skills: [], kinds: [], categories: [], groups: [], states: [], remote: false, minHourly: null, sourceIds: [], applyModes: [] };
}

function tokens(q) {
  return String(q || '')
    .toLowerCase()
    .split(/[^a-z0-9+#.]+/)
    .map((t) => t.replace(/\.+$/, '')) // sentence punctuation ("POS."), keeping "node.js" / ".net"
    .filter((t) => t.length > 1);
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Word-aware matcher for one search term. Short terms (≤ 3 chars: pos, atm, av, pc, nas) must be a
 * whole word, optionally plural ("ATMs", "PCs", "APs") — as prefixes they hit "position",
 * "possible", "travel". Longer terms match at the start of a word, so "network" still finds
 * "networking" and "tech" finds "technician". A term that starts with punctuation (".net") has no
 * leading word boundary, so it still matches inside "asp.net".
 */
function termMatcher(t) {
  const head = /^[a-z0-9]/.test(t) ? '(?:^|[^a-z0-9])' : '';
  const tail = t.length <= 3 ? 's?(?=$|[^a-z0-9])' : '';
  return new RegExp(`${head}${escapeRe(t)}${tail}`);
}

// sortJobs('relevance') scores every job for the same query: compile its matchers once.
let lastQuery = null;
let lastMatchers = [];
function matchersFor(q) {
  if (q !== lastQuery) {
    lastQuery = q;
    lastMatchers = tokens(q).map(termMatcher);
  }
  return lastMatchers;
}

/** Remote-friendly by either signal: the location flag or the work type (e.g. Lever "remote" postings located "United States"). */
const isRemoteJob = (job) => Boolean(job.location?.remote) || job.workType === 'remote' || job.workType === 'hybrid';

function haystack(job) {
  return [job.title, job.summary, job.sourceName, job.poster?.name, job.location?.city, job.location?.state, ...(job.skills || []).map(skillLabel)]
    .join(' ')
    .toLowerCase();
}

function groupOf(job) {
  return SOURCE_CATEGORIES[job.sourceCategory]?.group || categoryOf(job.sourceId)?.group || null;
}

/** Relevance score (0 = no match on text). Title hits weigh more than body hits. */
export function scoreJob(job, q) {
  const terms = matchersFor(String(q || ''));
  if (!terms.length) return 1;
  const title = String(job.title || '').toLowerCase();
  const hay = haystack(job);
  let score = 0;
  for (const re of terms) {
    if (re.test(title)) score += 3;
    else if (re.test(hay)) score += 1;
    else return 0; // every term must match somewhere
  }
  return score;
}

export function matchJob(job, query = {}) {
  if (!job) return false;
  const q = { ...emptyQuery(), ...query };
  if (q.q && scoreJob(job, q.q) === 0) return false;
  if (q.skills.length && !q.skills.some((s) => job.skills?.includes(s))) return false;
  if (q.kinds.length && !q.kinds.includes(job.kind)) return false;
  if (q.categories.length && !q.categories.includes(job.sourceCategory)) return false;
  if (q.groups.length && !q.groups.includes(groupOf(job))) return false;
  if (q.sourceIds.length && !q.sourceIds.includes(job.sourceId)) return false;
  if (q.applyModes.length && !q.applyModes.includes(job.applyMode)) return false;
  // States + remote = "in these states, or remote-friendly anywhere" — the same remote test as remote alone.
  if (q.states.length && !(job.location?.state && q.states.includes(job.location.state)) && !(q.remote && isRemoteJob(job))) return false;
  if (q.remote && !q.states.length && !isRemoteJob(job)) return false;
  if (q.minHourly != null && q.minHourly > 0) {
    const hourly = hourlyEquivalent(job.pay, job.schedule?.estHours);
    if (hourly == null || hourly < q.minHourly) return false;
  }
  return true;
}

function time(v) {
  const t = v ? new Date(v).getTime() : NaN;
  return Number.isNaN(t) ? null : t;
}

export function sortJobs(jobs, sort = 'newest', q = '') {
  const list = [...jobs];
  const featuredFirst = (a, b) => Number(Boolean(b.featured)) - Number(Boolean(a.featured));
  switch (sort) {
    case 'pay':
      return list.sort((a, b) => featuredFirst(a, b) || (hourlyEquivalent(b.pay, b.schedule?.estHours) ?? -1) - (hourlyEquivalent(a.pay, a.schedule?.estHours) ?? -1));
    case 'closing':
      return list.sort((a, b) => featuredFirst(a, b) || (time(a.expiresAt) ?? Infinity) - (time(b.expiresAt) ?? Infinity));
    case 'relevance':
      return list.sort((a, b) => featuredFirst(a, b) || scoreJob(b, q) - scoreJob(a, q) || (time(b.postedAt) ?? 0) - (time(a.postedAt) ?? 0));
    case 'newest':
    default:
      return list.sort((a, b) => featuredFirst(a, b) || (time(b.postedAt) ?? 0) - (time(a.postedAt) ?? 0));
  }
}

/** Facet counts for the current result set (used to render filter chips with counts). */
export function facetCounts(jobs) {
  const counts = { kinds: {}, groups: {}, categories: {}, states: {}, skills: {}, sourceIds: {} };
  const bump = (bucket, key) => {
    if (key) bucket[key] = (bucket[key] || 0) + 1;
  };
  for (const job of jobs) {
    bump(counts.kinds, job.kind);
    bump(counts.groups, groupOf(job));
    bump(counts.categories, job.sourceCategory);
    bump(counts.states, job.location?.state);
    bump(counts.sourceIds, job.sourceId);
    for (const s of job.skills || []) bump(counts.skills, s);
  }
  return counts;
}

const LIST_KEYS = ['skills', 'kinds', 'categories', 'groups', 'states', 'sourceIds', 'applyModes'];
const URL_ALIASES = { skill: 'skills', kind: 'kinds', category: 'categories', group: 'groups', state: 'states', source: 'sourceIds', apply: 'applyModes' };

/** Parse a URLSearchParams / query string into a query object. Accepts `loc` as state or free text. */
export function queryFromParams(params) {
  const sp = typeof params === 'string' ? new URLSearchParams(params) : params;
  const query = emptyQuery();
  query.q = (sp.get('q') || '').slice(0, 120);
  for (const [alias, key] of Object.entries(URL_ALIASES)) {
    const values = sp.getAll(alias).flatMap((v) => v.split(',')).map((v) => v.trim()).filter(Boolean);
    query[key] = [...new Set(values)].slice(0, 30);
  }
  const loc = (sp.get('loc') || '').trim();
  if (loc) {
    const upper = loc.toUpperCase();
    if (/^[A-Z]{2}$/.test(upper)) query.states = [...new Set([...query.states, upper])];
    else query.q = [query.q, loc].filter(Boolean).join(' ');
  }
  query.remote = sp.get('remote') === '1' || sp.get('remote') === 'true';
  const minHourly = Number(sp.get('min'));
  query.minHourly = Number.isFinite(minHourly) && minHourly > 0 ? minHourly : null;
  return query;
}

export function paramsFromQuery(query) {
  const sp = new URLSearchParams();
  if (query.q) sp.set('q', query.q);
  for (const [alias, key] of Object.entries(URL_ALIASES)) {
    if (LIST_KEYS.includes(key) && query[key]?.length) sp.set(alias, query[key].join(','));
  }
  if (query.remote) sp.set('remote', '1');
  if (query.minHourly) sp.set('min', String(query.minHourly));
  return sp;
}

/** Human-readable summary of a query, e.g. for saved-search names. */
export function describeQuery(query) {
  const parts = [];
  if (query.q) parts.push(`"${query.q}"`);
  if (query.skills?.length) parts.push(query.skills.map(skillLabel).join(', '));
  if (query.states?.length) parts.push(`in ${query.states.join(', ')}`);
  if (query.remote) parts.push('remote OK');
  if (query.minHourly) parts.push(`≥ $${query.minHourly}/hr`);
  return parts.join(' · ') || 'All jobs';
}
