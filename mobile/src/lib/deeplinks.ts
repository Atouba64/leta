/**
 * Deep-link validation and mapping (ARCHITECTURE.md §5).
 *
 * isAllowedAppPath(): every incoming path, `next` parameter and notification route must pass this allow-list
 * of route patterns, id regexes and per-route query keys. Opening a link never performs a mutation.
 * mapIncomingUrl(): maps https://leta.repair/..., leta://... and leta-dev://... URLs to an app path.
 */

const ID_RE = /^[A-Za-z0-9_.:-]{1,200}$/;
const SOURCE_ID_RE = /^[a-z0-9-]{1,80}$/;
const MAX_PATH_LENGTH = 2048;
const MAX_QUERY_VALUE_LENGTH = 1000;

type Seg = string | { param: 'id' | 'source'; allowNew?: boolean };
interface RoutePattern {
  segs: Seg[];
  query?: readonly string[];
}

const ID: Seg = { param: 'id' };
const ID_OR_NEW: Seg = { param: 'id', allowNew: true };
const SOURCE: Seg = { param: 'source' };

export const JOBS_QUERY_KEYS = [
  'q',
  'loc',
  'group',
  'skill',
  'state',
  'remote',
  'min',
  'apply',
  'sort',
  'kind',
  'category',
  'source',
  'alert',
] as const;

const PATTERNS: RoutePattern[] = [
  { segs: [] },
  { segs: ['sign-in'], query: ['next', 'email', 'reason'] },
  { segs: ['sign-up'], query: ['role', 'next', 'email'] },
  { segs: ['forgot-password'], query: ['email'] },
  { segs: ['complete-profile'] },
  { segs: ['unsupported'] },
  { segs: ['delete-account'] },
  { segs: ['inbox'] },
  { segs: ['update-required'] },
  // jobs
  { segs: ['jobs'], query: JOBS_QUERY_KEYS },
  { segs: ['jobs', 'filters'] },
  { segs: ['jobs', 'saved'] },
  { segs: ['jobs', 'tracker'], query: ['filter'] },
  { segs: ['jobs', 'tracker', ID_OR_NEW], query: ['jobId', 'title', 'sourceId', 'sourceName', 'url'] },
  { segs: ['jobs', 'saved-searches'] },
  { segs: ['jobs', 'saved-searches', ID_OR_NEW], query: ['fromFeed'] },
  { segs: ['jobs', ID] },
  { segs: ['jobs', ID, 'apply'] },
  { segs: ['jobs', ID, 'guided'] },
  { segs: ['jobs', ID, 'negotiate'] },
  // launchpad, calculator
  { segs: ['launchpad'], query: ['tab'] },
  { segs: ['launchpad', 'readiness'] },
  { segs: ['launchpad', SOURCE] },
  { segs: ['calculator'], query: ['source'] },
  { segs: ['calculator', 'negotiate'], query: ['jobId', 'title', 'source', 'payType', 'amount', 'estHours', 'feePct'] },
  { segs: ['calculator', 'rate-card'] },
  // work
  { segs: ['work'] },
  { segs: ['work', 'tracker'], query: ['filter'] },
  { segs: ['work', 'tracker', ID_OR_NEW], query: ['jobId', 'title', 'sourceId', 'sourceName', 'url'] },
  { segs: ['work', 'applications'], query: ['filter'] },
  { segs: ['work', 'applications', ID] },
  { segs: ['work', 'saved'] },
  { segs: ['work', 'field', ID], query: ['title', 'sourceName', 'woNumber'] },
  { segs: ['work', 'closeout', ID] },
  { segs: ['work', 'invoices'] },
  { segs: ['work', 'expenses'] },
  { segs: ['work', 'toolkit'] },
  // client
  { segs: ['client'], query: ['filter'] },
  { segs: ['client', 'new'] },
  { segs: ['client', 'import'] },
  { segs: ['client', 'edit', ID_OR_NEW], query: ['from'] },
  { segs: ['client', ID] },
  { segs: ['applicants'], query: ['jobId', 'filter'] },
  { segs: ['applicants', ID] },
  // account
  { segs: ['account'] },
  { segs: ['account', 'profile'] },
  { segs: ['account', 'plan'] },
  { segs: ['account', 'notifications'] },
  { segs: ['account', 'appearance'] },
  { segs: ['account', 'settings'] },
  { segs: ['account', 'toolkit'] },
  { segs: ['account', 'about'] },
  { segs: ['account', 'support'] },
  { segs: ['account', 'support', 'new'], query: ['category', 'jobId', 'subject', 'body'] },
  { segs: ['account', 'support', ID] },
];

function safeDecode(s: string): string | null {
  try {
    return decodeURIComponent(s.replace(/\+/g, ' '));
  } catch {
    return null;
  }
}

function matchSeg(pattern: Seg, seg: string): boolean {
  if (typeof pattern === 'string') return pattern === seg;
  if (seg === '.' || seg === '..') return false;
  if (pattern.allowNew && seg === 'new') return true;
  return (pattern.param === 'source' ? SOURCE_ID_RE : ID_RE).test(seg);
}

function findPattern(segs: string[]): RoutePattern | null {
  for (const p of PATTERNS) {
    if (p.segs.length !== segs.length) continue;
    if (p.segs.every((s, i) => matchSeg(s, segs[i]))) return p;
  }
  return null;
}

function parseQuery(qs: string): [string, string][] | null {
  if (!qs) return [];
  const out: [string, string][] = [];
  for (const part of qs.split('&')) {
    if (!part) continue;
    const i = part.indexOf('=');
    const k = safeDecode(i < 0 ? part : part.slice(0, i));
    const v = safeDecode(i < 0 ? '' : part.slice(i + 1));
    if (k == null || v == null) return null;
    out.push([k, v]);
  }
  return out;
}

function isAllowed(pathWithQuery: string, depth: number): boolean {
  if (typeof pathWithQuery !== 'string' || !pathWithQuery || pathWithQuery.length > MAX_PATH_LENGTH) return false;
  if (!pathWithQuery.startsWith('/') || pathWithQuery.startsWith('//')) return false;
  if (/[\\#\s]/.test(pathWithQuery.split('?')[0]) || pathWithQuery.includes('#')) return false;
  const qi = pathWithQuery.indexOf('?');
  const rawPath = qi < 0 ? pathWithQuery : pathWithQuery.slice(0, qi);
  const rawQuery = qi < 0 ? '' : pathWithQuery.slice(qi + 1);
  if (/:/.test(rawPath) && /^\/[A-Za-z][A-Za-z0-9+.-]*:/.test(rawPath)) return false; // scheme-looking
  const trimmed = rawPath.length > 1 && rawPath.endsWith('/') ? rawPath.slice(0, -1) : rawPath;
  const rawSegs = trimmed === '/' ? [] : trimmed.slice(1).split('/');
  const segs: string[] = [];
  for (const raw of rawSegs) {
    const s = safeDecode(raw);
    if (s == null || s === '' || s.includes('/')) return false;
    segs.push(s);
  }
  const pattern = findPattern(segs);
  if (!pattern) return false;
  const query = parseQuery(rawQuery);
  if (query == null) return false;
  const allowed = new Set(pattern.query ?? []);
  for (const [k, v] of query) {
    if (!allowed.has(k)) return false;
    if (v.length > MAX_QUERY_VALUE_LENGTH) return false;
    if (k === 'next' && (depth > 0 || !isAllowed(v, depth + 1))) return false;
  }
  return true;
}

/** True when `pathWithQuery` is an internal app path from the allow-list (no scheme, no `//`, known keys). */
export function isAllowedAppPath(pathWithQuery: string): boolean {
  return isAllowed(pathWithQuery, 0);
}

/* ------------------------------------------------------------------ incoming URL mapping */

const WEB_HOSTS = new Set(['leta.repair', 'www.leta.repair']);
const APP_SCHEMES = ['leta', 'leta-dev'];

interface Parts {
  path: string;
  query: string;
  hash: string;
}

function splitPath(rest: string): Parts {
  let hash = '';
  let s = rest;
  const hi = s.indexOf('#');
  if (hi >= 0) {
    hash = s.slice(hi + 1);
    s = s.slice(0, hi);
  }
  let query = '';
  const qi = s.indexOf('?');
  if (qi >= 0) {
    query = s.slice(qi + 1);
    s = s.slice(0, qi);
  }
  return { path: s || '/', query, hash };
}

function parseIncoming(url: string): Parts | null {
  const s = url.trim();
  if (s.startsWith('/') && !s.startsWith('//')) return splitPath(s);
  const m = /^([a-z][a-z0-9+.-]*):\/\/(.*)$/i.exec(s);
  if (!m) return null;
  const scheme = m[1].toLowerCase();
  const rest = m[2];
  if (scheme === 'https' || scheme === 'http') {
    const end = rest.search(/[/?#]/);
    const host = (end < 0 ? rest : rest.slice(0, end)).toLowerCase();
    if (!WEB_HOSTS.has(host)) return null;
    return splitPath(end < 0 ? '/' : rest.slice(end).startsWith('/') ? rest.slice(end) : `/${rest.slice(end)}`);
  }
  if (APP_SCHEMES.includes(scheme)) {
    // leta://jobs/abc (host = first segment) and leta:///jobs/abc are both accepted.
    const p = rest.startsWith('/') ? rest : `/${rest}`;
    return splitPath(p.replace(/^\/+/, '/'));
  }
  return null;
}

function filterJobsQuery(query: string): string {
  const pairs = parseQuery(query) ?? [];
  const keys = new Set<string>(JOBS_QUERY_KEYS);
  const kept = pairs
    .filter(([k, v]) => keys.has(k) && v.length > 0 && v.length <= 200)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`);
  return kept.length ? `/jobs?${kept.join('&')}` : '/jobs';
}

function hashParam(hash: string, key: string): string | null {
  for (const part of hash.split('&')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i) === key) return safeDecode(part.slice(i + 1));
  }
  return null;
}

/**
 * Maps an incoming URL (or path) to an allowed app path. Unknown or invalid input gives '/'.
 *   jobs.html#job=<id>          → /jobs/<id>
 *   jobs.html?<filters>         → /jobs?<allow-listed params>
 *   launchpad.html#<sourceId>   → /launchpad/<sourceId>
 *   calculator.html?source=<id> → /calculator?source=<id>
 *   /app/tech/#applications|tracker|profile, /app/client/#applicants|jobs → matching tab routes
 *   leta://<app path>, leta-dev://<app path>, /<app path> → itself when isAllowedAppPath()
 */
export function mapIncomingUrl(url: string): string {
  if (typeof url !== 'string' || url.length > MAX_PATH_LENGTH) return '/';
  const parts = parseIncoming(url);
  if (!parts) return '/';
  const path = parts.path.replace(/\/+$/, '') || '/';
  const lower = path.toLowerCase();

  if (lower === '/jobs.html' || lower === '/jobs') {
    const id = hashParam(parts.hash, 'job');
    if (id && ID_RE.test(id) && id !== '.' && id !== '..') return `/jobs/${encodeURIComponent(id)}`;
    return filterJobsQuery(parts.query);
  }
  if (lower === '/launchpad.html' || lower === '/launchpad') {
    const id = safeDecode(parts.hash) ?? '';
    if (SOURCE_ID_RE.test(id)) return `/launchpad/${id}`;
    if (!parts.hash && parts.query) {
      const candidate = `/launchpad?${parts.query}`;
      if (isAllowedAppPath(candidate)) return candidate;
    }
    return '/launchpad';
  }
  if (lower === '/calculator.html' || lower === '/calculator') {
    const source = (parseQuery(parts.query) ?? []).find(([k]) => k === 'source')?.[1];
    return source && SOURCE_ID_RE.test(source) ? `/calculator?source=${source}` : '/calculator';
  }
  if (lower === '/app/tech' || lower === '/app/tech/index.html') {
    const h = parts.hash.toLowerCase();
    if (h === 'applications') return '/work/applications';
    if (h === 'tracker') return '/work/tracker';
    if (h === 'profile') return '/account/profile';
    return '/work';
  }
  if (lower === '/app/client' || lower === '/app/client/index.html') {
    const h = parts.hash.toLowerCase();
    if (h === 'applicants') return '/applicants';
    return '/client';
  }
  if (parts.hash) return '/';
  const candidate = parts.query ? `${path}?${parts.query}` : path;
  return isAllowedAppPath(candidate) ? candidate : '/';
}
