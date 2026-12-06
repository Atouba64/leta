/**
 * Sanctioned zero-key public jobs fallback for mobile when Firestore `jobs` is empty.
 *
 * Strictly fetches only official public open-data portals and public ATS job boards already
 * approved in `@leta/core` (DC OCP, Montgomery County MD, SmartRecruiters, Greenhouse, Ashby) —
 * never login-walled platforms and never synthetic sample jobs.
 */
import { createJob, decodeEntities, getSource, isListable, normalizeState, safeUrl } from '@leta/core';

import { kv } from '@/lib/storage';

import { jobFromData } from './converters';
import type { Job } from './models';

export const PUBLIC_FEED_CACHE_KEY = 'leta:publicFeed:cache:v2';
export const PUBLIC_FEED_FETCH_TIMEOUT_MS = 6_000;
export const PUBLIC_FEED_MAX_JOBS = 150;

export const DC_OCP_URL =
  'https://maps2.dcgis.dc.gov/dcgis/rest/services/DCGIS_DATA/Government_Operations/MapServer/19/query?where=EVENTDISPLAYSTATUS%3D%27OPEN%27&outFields=*&resultRecordCount=100&f=json';
export const DC_OCP_PORTAL_URL = 'https://contracts.ocp.dc.gov/solicitations/search';
export const DC_OCP_SIGNUP_URL = 'https://ocp.dc.gov/node/557762';

export const MONTGOMERY_MD_URL = 'https://data.montgomerycountymd.gov/resource/di6a-s568.json?$limit=100';
export const MONTGOMERY_MD_PORTAL_URL = 'https://data.montgomerycountymd.gov/d/di6a-s568';

export const GREENHOUSE_BOARDS = ['connectwise', 'ninjaone', 'simplisafe'] as const;
export const ASHBY_BOARDS = ['crusoe', 'lambda'] as const;
export const SMARTRECRUITERS_COMPANIES = ['Vivint', 'BoschGroup'] as const;

const PRIORITY_STATES = new Set(['GA', 'SC', 'NC', 'VA', 'MD', 'DC']);
const GOV_IT_RE =
  /\b(it|ict|tech(?:nology|nician)?|field|deskside|desktop|network|cabling|cable|wiring|fiber|av|audio[- ]?visual|security|camera|access control|smart hands|support|help ?desk|hardware|telecom|server|computer|laptop|wi-?fi|wireless|install(?:ation|er)?|data center|pos|low[- ]?voltage)\b/i;
const ATS_FIELD_RE =
  /\b(technician|installer|field service|field tech|deskside|desktop support|it support|support specialist|technical support|help ?desk|smart hands|cabling|wiring|low[- ]?voltage|fiber|av technician|audio[- ]?visual|pos\b|data center|network technician|systems? administrator)\b/i;
const ATS_EXCLUDE_TITLE_RE =
  /\b(vp|vice president|director|program manager|project manager|product manager|account executive|counsel|attorney|recruiter|head of|chief)\b/i;
const NON_US_LOC_RE = /\b(uk|london|europe|iceland|canada|singapore|india|germany|norway|dublin|ireland|australia|poland|brazil|israel|tokyo|japan|france|paris|spain|netherlands)\b/i;

function isRelevantAtsTitle(title: string): boolean {
  return Boolean(title) && ATS_FIELD_RE.test(title) && !ATS_EXCLUDE_TITLE_RE.test(title);
}

type FetchLike = typeof fetch;

interface CachedPublicFeed {
  fetchedAt: number;
  jobs: Job[];
}

function cleanText(v: unknown): string {
  return String(v ?? '')
    .replace(/[\x00-\x1F\x7F]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function toIsoDate(v: unknown): string | null {
  if (v == null || v === '') return null;
  const d = typeof v === 'number' ? new Date(v) : new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function normalizeAndValidate(input: Record<string, unknown>, sourceId: string): Job | null {
  const source = getSource(sourceId);
  if (!source) return null;
  const created = createJob(input, source) as Record<string, unknown>;
  const job = jobFromData(String(created.id ?? ''), created);
  return isListable(job) ? job : null;
}

async function fetchJsonWithTimeout<T>(url: string, fetchImpl: FetchLike, timeoutMs: number): Promise<T> {
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    const res = await fetchImpl(url, {
      headers: { Accept: 'application/json' },
      ...(ctrl ? { signal: ctrl.signal } : {}),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
    return (await res.json()) as T;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function mapDcOcpResponse(payload: { features?: { attributes?: Record<string, unknown> }[] }): Job[] {
  const grouped = new Map<string, { base: Record<string, unknown>; nigp: string[] }>();
  for (const feat of payload.features ?? []) {
    const a = feat.attributes ?? (feat as Record<string, unknown>);
    const solNum = cleanText(a.SOLICITATIONNUMBER) || String(a.OBJECT_ID ?? '');
    if (!solNum) continue;
    let entry = grouped.get(solNum);
    if (!entry) {
      entry = { base: a, nigp: [] };
      grouped.set(solNum, entry);
    }
    const code = cleanText(a.NIGPCODE);
    const desc = cleanText(a.NIGPCODEDESCRIPTION);
    const line = desc ? `${code ? `${code}: ` : ''}${desc}` : code;
    if (line && !entry.nigp.includes(line)) entry.nigp.push(line);
  }

  const out: Job[] = [];
  for (const [solNum, { base, nigp }] of grouped) {
    const title = cleanText(base.SOLICITATIONTITLE) || `DC Solicitation ${solNum}`;
    const nigpJoined = nigp.join('; ');
    if (!GOV_IT_RE.test(title) && !GOV_IT_RE.test(nigpJoined)) continue;
    const agency = cleanText(base.AGENCY_NAME || base.AGENCYDESCRIPTION) || 'DC Office of Contracting & Procurement';
    const workSite = cleanText(base.WORKSITELOCATION);
    const marketType = cleanText(base.MARKETTYPE);
    const contact = cleanText(base.CONTRACTINGOFFICER || base.OWNER);
    const email = cleanText(base.COEMAILADDRESS || base.EMAIL);
    const requirements = [
      marketType ? `Market type: ${marketType}` : null,
      contact ? `Buyer contact: ${contact}${email ? ` (${email})` : ''}` : null,
      ...nigp.slice(0, 4).map((n) => `NIGP ${n}`),
    ].filter((v): v is string => Boolean(v));
    const job = normalizeAndValidate(
      {
        externalId: solNum,
        externalUrl: safeUrl(cleanText(base.PICKUPLOCATION)) || DC_OCP_PORTAL_URL,
        title,
        summary: [`Solicitation ${solNum}`, marketType ? `Market: ${marketType}` : null, cleanText(base.SYNOPSIS) || nigpJoined]
          .filter(Boolean)
          .join(' · ')
          .slice(0, 600),
        description: [cleanText(base.SYNOPSIS), ...requirements].filter(Boolean).join('\n'),
        kind: 'bid',
        postedAt: toIsoDate(base.ISSUANCEDATE || base.OPENDATE || base.REC_CREATE_DATE),
        expiresAt: toIsoDate(base.CLOSEDATE || base.DUE_DATE),
        locationText: workSite && !/citywide|various/i.test(workSite) ? workSite : 'Washington, DC',
        location: { city: 'Washington', state: 'DC', label: workSite || 'Washington, DC' },
        identifiers: { solicitationNumber: solNum },
        requirements,
        applyMode: 'external_guided',
        applySteps: [
          {
            title: 'Register or check existing TIN in DC OCP eSourcing',
            detail: 'Finish vendor registration 24–48 hours before solicitation close.',
            url: DC_OCP_SIGNUP_URL,
          },
          {
            title: `Locate ${solNum} on the DC OCP solicitation portal`,
            detail: 'Review all attached NIGP specs and submit per portal instructions.',
            url: DC_OCP_PORTAL_URL,
          },
        ],
        poster: { name: agency, type: 'agency' },
      },
      'dc-ocp'
    );
    if (job) out.push(job);
  }
  return out;
}

export function mapMontgomeryResponse(rows: Record<string, unknown>[]): Job[] {
  const out: Job[] = [];
  for (const row of rows) {
    const status = cleanText(row.status);
    if (status && !/^(active|open)/i.test(status)) continue;
    if (/cancel/i.test(cleanText(row.cancelledpostponed))) continue;
    const title = cleanText(row.description);
    const dept = cleanText(row.department);
    if (!title || (!GOV_IT_RE.test(title) && !GOV_IT_RE.test(dept))) continue;
    const solNum = cleanText(row.number) || null;
    const contact = cleanText(row.deptcontact);
    const buyer = cleanText(row.buyer);
    const requirements = [
      dept ? `Department: ${dept}` : null,
      contact ? `Department contact: ${contact}` : null,
      buyer && buyer !== '--' ? `Buyer: ${buyer}` : null,
    ].filter((v): v is string => Boolean(v));
    const job = normalizeAndValidate(
      {
        externalId: solNum || title.slice(0, 48),
        externalUrl: MONTGOMERY_MD_PORTAL_URL,
        title,
        summary: [solNum ? `Solicitation ${solNum}` : null, ...requirements].filter(Boolean).join(' · ').slice(0, 600),
        description: requirements.join('\n'),
        kind: 'bid',
        postedAt: typeof row.issuancedate === 'string' ? row.issuancedate.slice(0, 10) : null,
        expiresAt: typeof row.closingdate === 'string' ? row.closingdate.slice(0, 10) : null,
        locationText: 'Montgomery County, MD',
        location: { city: 'Rockville', state: 'MD', label: 'Montgomery County, MD' },
        identifiers: { solicitationNumber: solNum },
        requirements,
        applyMode: 'external_guided',
        applySteps: [
          {
            title: 'Inspect solicitation notice in dataMontgomery',
            detail: 'Review department contact and submission guidelines on the Montgomery County portal.',
            url: MONTGOMERY_MD_PORTAL_URL,
          },
        ],
        poster: { name: dept ? `Montgomery County MD — ${dept}` : 'Montgomery County MD', type: 'agency' },
      },
      'montgomery-county-md-solicitations'
    );
    if (job) out.push(job);
  }
  return out;
}

export function mapGreenhouseResponse(payload: { jobs?: Record<string, unknown>[] }, board: string): Job[] {
  const out: Job[] = [];
  for (const j of payload.jobs ?? []) {
    const title = cleanText(j.title);
    const locObj = j.location as { name?: string } | undefined;
    const loc = cleanText(locObj?.name);
    if (!isRelevantAtsTitle(title) || NON_US_LOC_RE.test(loc)) continue;
    const content = typeof j.content === 'string' ? decodeEntities(j.content) : '';
    const isContract = /\b(contract|1099|temp(?:orary)?|freelance|per[- ]diem)\b/i.test(`${title} ${content}`);
    const job = normalizeAndValidate(
      {
        externalId: `${board}-${String(j.id ?? '')}`,
        externalUrl: typeof j.absolute_url === 'string' ? j.absolute_url : null,
        title,
        description: content || `${title}${loc ? ` — ${loc}` : ''}`,
        locationText: loc,
        postedAt: toIsoDate(j.first_published || j.updated_at),
        kind: isContract ? 'contract' : 'job',
        applyMode: 'external_direct',
        poster: { name: cleanText(j.company_name) || board, type: 'company' },
      },
      'ats-greenhouse'
    );
    if (job && (job.location.state || job.location.city || job.location.remote)) out.push(job);
  }
  return out;
}

export function mapAshbyResponse(payload: { jobs?: Record<string, unknown>[] }, board: string): Job[] {
  const out: Job[] = [];
  for (const j of payload.jobs ?? []) {
    const title = cleanText(j.title);
    const rawLoc = cleanText(j.location);
    if (!isRelevantAtsTitle(title) || NON_US_LOC_RE.test(rawLoc)) continue;
    const cleanedLoc = rawLoc.replace(/\s*[-,]\s*(US|USA|United States)\s*$/i, '').trim();
    const emp = cleanText(j.employmentType).toLowerCase();
    const kind = emp === 'contract' || emp === 'temporary' ? 'contract' : 'job';
    const wp = cleanText(j.workplaceType).toLowerCase();
    const workType = wp === 'remote' || j.isRemote === true ? 'remote' : wp === 'hybrid' ? 'hybrid' : wp === 'onsite' ? 'onsite' : undefined;
    const comp = j.compensation as { compensationTierSummary?: string } | undefined;
    const desc =
      typeof j.descriptionHtml === 'string'
        ? decodeEntities(j.descriptionHtml)
        : cleanText(j.descriptionPlain) || `${title}${cleanedLoc ? ` — ${cleanedLoc}` : ''}`;
    const job = normalizeAndValidate(
      {
        externalId: `${board}-${String(j.id ?? '')}`,
        externalUrl: (typeof j.jobUrl === 'string' && j.jobUrl) || (typeof j.applyUrl === 'string' && j.applyUrl) || null,
        title,
        description: desc,
        locationText: cleanedLoc,
        postedAt: toIsoDate(j.publishedAt),
        kind,
        workType,
        payText: typeof comp?.compensationTierSummary === 'string' ? comp.compensationTierSummary : undefined,
        applyMode: 'external_direct',
        poster: { name: board.charAt(0).toUpperCase() + board.slice(1), type: 'company' },
      },
      'ats-ashby'
    );
    if (job && (job.location.state || job.location.city || job.location.remote)) out.push(job);
  }
  return out;
}

export function mapSmartRecruitersResponse(payload: { content?: Record<string, unknown>[] }, company: string): Job[] {
  const out: Job[] = [];
  for (const p of payload.content ?? []) {
    const title = cleanText(p.name);
    if (!isRelevantAtsTitle(title)) continue;
    const loc = (p.location as Record<string, unknown> | undefined) ?? {};
    const emp = (p.typeOfEmployment as { id?: string; label?: string } | undefined) ?? {};
    const empText = `${emp.id ?? ''} ${emp.label ?? ''}`.toLowerCase();
    const kind = /contract|temp|freelance|seasonal/.test(empText) ? 'contract' : 'job';
    const companyObj = (p.company as { identifier?: string; name?: string } | undefined) ?? {};
    const cid = companyObj.identifier || company;
    const pid = cleanText(p.id);
    const job = normalizeAndValidate(
      {
        externalId: `${cid}-${pid}`,
        externalUrl: pid ? `https://jobs.smartrecruiters.com/${encodeURIComponent(cid)}/${encodeURIComponent(pid)}` : null,
        title,
        description: cleanText(loc.fullLocation) || `${title} (${emp.label || 'Role'})`,
        location: {
          city: typeof loc.city === 'string' ? loc.city : null,
          state: normalizeState(typeof loc.region === 'string' ? loc.region : '') || null,
          remote: Boolean(loc.remote),
        },
        postedAt: toIsoDate(p.releasedDate),
        kind,
        workType: loc.remote ? 'remote' : loc.hybrid ? 'hybrid' : 'onsite',
        applyMode: 'external_direct',
        poster: { name: companyObj.name || company, type: 'company' },
      },
      'ats-smartrecruiters'
    );
    if (job && (job.location.state || job.location.city || job.location.remote)) out.push(job);
  }
  return out;
}

function rankPublicJobs(jobs: Job[]): Job[] {
  const score = (j: Job): number => {
    let s = 0;
    if (j.location?.state && PRIORITY_STATES.has(j.location.state)) s += 40;
    if (j.kind === 'bid' || j.kind === 'contract' || j.kind === 'gig') s += 20;
    if (j.location?.remote) s += 10;
    return s;
  };
  return [...jobs].sort((a, b) => score(b) - score(a) || b.postedAt.localeCompare(a.postedAt));
}

export async function readCachedPublicJobsFallback(): Promise<{ jobs: Job[]; fetchedAt: number | null }> {
  try {
    const cached = await kv.getJSON<CachedPublicFeed | null>(PUBLIC_FEED_CACHE_KEY, null);
    if (!cached || !Array.isArray(cached.jobs)) return { jobs: [], fetchedAt: null };
    const valid = cached.jobs.filter((j) => isListable(j));
    return { jobs: valid, fetchedAt: typeof cached.fetchedAt === 'number' ? cached.fetchedAt : null };
  } catch {
    return { jobs: [], fetchedAt: null };
  }
}

export async function fetchPublicJobsFallback(opts?: {
  fetchImpl?: FetchLike;
  timeoutMs?: number;
  persistCache?: boolean;
}): Promise<Job[]> {
  const fetchImpl = opts?.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') return [];
  const timeoutMs = opts?.timeoutMs ?? PUBLIC_FEED_FETCH_TIMEOUT_MS;
  const persistCache = opts?.persistCache ?? true;

  const tasks: Promise<Job[]>[] = [
    fetchJsonWithTimeout<{ features?: { attributes?: Record<string, unknown> }[] }>(DC_OCP_URL, fetchImpl, timeoutMs).then(mapDcOcpResponse),
    fetchJsonWithTimeout<Record<string, unknown>[]>(MONTGOMERY_MD_URL, fetchImpl, timeoutMs).then(mapMontgomeryResponse),
    ...GREENHOUSE_BOARDS.map((b) =>
      fetchJsonWithTimeout<{ jobs?: Record<string, unknown>[] }>(
        `https://boards-api.greenhouse.io/v1/boards/${b}/jobs?content=false`,
        fetchImpl,
        timeoutMs
      ).then((j) => mapGreenhouseResponse(j, b))
    ),
    ...ASHBY_BOARDS.map((b) =>
      fetchJsonWithTimeout<{ jobs?: Record<string, unknown>[] }>(
        `https://api.ashbyhq.com/posting-api/job-board/${b}?includeCompensation=true`,
        fetchImpl,
        timeoutMs
      ).then((j) => mapAshbyResponse(j, b))
    ),
    ...SMARTRECRUITERS_COMPANIES.map((c) =>
      fetchJsonWithTimeout<{ content?: Record<string, unknown>[] }>(
        `https://api.smartrecruiters.com/v1/companies/${c}/postings?country=us&destination=PUBLIC&limit=50`,
        fetchImpl,
        timeoutMs
      ).then((j) => mapSmartRecruitersResponse(j, c))
    ),
  ];

  const settled = await Promise.allSettled(tasks);
  const byId = new Map<string, Job>();
  for (const res of settled) {
    if (res.status !== 'fulfilled') continue;
    for (const j of res.value) {
      if (!byId.has(j.id)) byId.set(j.id, j);
    }
  }

  const jobs = rankPublicJobs([...byId.values()]).slice(0, PUBLIC_FEED_MAX_JOBS);
  if (persistCache && jobs.length > 0) {
    await kv.setJSON(PUBLIC_FEED_CACHE_KEY, { fetchedAt: Date.now(), jobs } satisfies CachedPublicFeed).catch(() => undefined);
  }
  return jobs;
}
