/**
 * Adaptive search, ZIP/concept query helpers, and technician job recommendations.
 * Shared across web (leta.repair), mobile (iOS & Android), functions, and aggregator.
 */
import { emptyQuery, matchJob, scoreJob, SEARCH_CONCEPTS, sortJobs, stateFromZip } from './filters.js';
import { inferSkills, skillLabel } from './taxonomy.js';

const DMV_NEIGHBORS = ['DC', 'MD', 'VA'];

/** State code + adjacent DMV metros when a 3/5-digit US ZIP is entered. */
export function nearbyStatesFromZip(zip) {
  const st = stateFromZip(zip);
  if (!st) return [];
  if (DMV_NEIGHBORS.includes(st)) return [st, ...DMV_NEIGHBORS.filter((s) => s !== st)];
  return [st];
}

/**
 * Inspect free-text search terms and extract recognized concepts (skills, ZIPs, state targets)
 * so the UI can show why adaptive results matched or suggest refinements.
 */
export function explainSearchQuery(rawQ) {
  const raw = String(rawQ || '').trim();
  if (!raw) return { zips: [], zipStates: [], skills: [], hints: [] };
  const lower = raw.toLowerCase();
  const zips = [...raw.matchAll(/\b\d{5}\b/g)].map((m) => m[0]);
  const zipStates = [...new Set(zips.map(stateFromZip).filter(Boolean))];
  const skills = new Set(inferSkills(raw));

  for (const c of SEARCH_CONCEPTS) {
    if (!c.skills?.length) continue;
    for (const term of c.terms) {
      if (term.length <= 2) continue;
      const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re = new RegExp(`(?:^|[^a-z0-9])${escaped}(?:s)?(?=$|[^a-z0-9])`);
      if (re.test(lower)) {
        for (const s of c.skills) skills.add(s);
        break;
      }
    }
  }

  const skillList = [...skills];
  const hints = [];
  for (const s of skillList) hints.push(skillLabel(s));
  for (const st of zipStates) hints.push(`${st} area`);

  return { zips, zipStates, skills: skillList, hints };
}

/** Filter and sort jobs using structured query filters plus adaptive term scoring. */
export function filterJobs(jobs, query = {}) {
  const list = Array.isArray(jobs) ? jobs : [];
  const q = { ...emptyQuery(), ...query };
  const filtered = list.filter((job) => matchJob(job, q));
  return sortJobs(filtered, q.sort || 'relevance', q.q);
}

/**
 * Adaptive search guaranteed to help technicians and dispatchers find relevant work even with
 * ZIP codes, tool names, weird descriptions, or minor typos:
 *  - 'exact': standard matchJob + sortJobs returned >= 1 result
 *  - 'adaptive': relaxed strict multi-term text AND into OR overlap + inferred skill/ZIP matching
 *  - 'related': broadened to inferred skills/state/remote 1099 matches when query had no direct hit
 */
export function adaptiveSearchJobs(jobs, query = {}) {
  const list = Array.isArray(jobs) ? jobs : [];
  const q = { ...emptyQuery(), ...query };
  const rawQ = String(q.q || '').trim();
  const insight = explainSearchQuery(rawQ);

  const exact = filterJobs(list, q);
  if (exact.length > 0 || !rawQ) {
    return { jobs: exact, mode: 'exact', hints: insight.hints };
  }

  // Adaptive Pass A: preserve structured filters, match ANY individual word / ZIP / skill hint in q.
  const withoutText = { ...q, q: '' };
  const structuredMatches = list.filter((job) => matchJob(job, withoutText));
  const rawWords = rawQ
    .toLowerCase()
    .split(/[^a-z0-9+#.]+/)
    .filter((w) => w.length >= 2);

  const scoreSoft = (job) => {
    let s = 0;
    for (const w of rawWords) {
      const part = scoreJob(job, w);
      if (part > 0) s += part;
    }
    const jobSkills = new Set(job.skills || []);
    for (const sk of insight.skills) {
      if (jobSkills.has(sk)) s += 3;
    }
    const st = String(job.location?.state || '').toUpperCase();
    if (st && insight.zipStates.includes(st)) s += 3;
    if (s > 0) {
      if (job.applyMode === 'leta' || job.sourceId === 'leta') s += 1;
      if (job.kind === 'gig' || job.kind === 'contract') s += 0.5;
    }
    return s;
  };

  const softRanked = structuredMatches
    .map((job) => ({ job, s: scoreSoft(job) }))
    .filter((r) => r.s > 0)
    .sort((a, b) => b.s - a.s)
    .map((r) => r.job);

  if (softRanked.length > 0) {
    return { jobs: softRanked, mode: 'adaptive', hints: insight.hints };
  }

  // Adaptive Pass B: broaden to related 1099 / skill / remote opportunities (keeping any explicit state/minPay if compatible).
  const candidatePool = structuredMatches.length > 0 ? structuredMatches : list;
  const fallbackRanked = candidatePool
    .map((job) => {
      let s = 0;
      const jobSkills = new Set(job.skills || []);
      for (const sk of insight.skills) {
        if (jobSkills.has(sk)) s += 4;
      }
      const st = String(job.location?.state || '').toUpperCase();
      if (st && insight.zipStates.includes(st)) s += 3;
      if (job.location?.remote || job.workType === 'remote' || job.workType === 'hybrid') s += 1.5;
      if (job.applyMode === 'leta' || job.sourceId === 'leta') s += 2;
      if (job.kind === 'gig' || job.kind === 'contract') s += 1;
      return { job, s };
    })
    .filter((r) => r.s >= 2)
    .sort((a, b) => b.s - a.s)
    .map((r) => r.job);

  if (fallbackRanked.length > 0) {
    return { jobs: fallbackRanked, mode: 'related', hints: insight.hints };
  }

  return { jobs: [], mode: 'exact', hints: insight.hints };
}

/**
 * Shared profile-based home feed ranker for signed-in technicians (web, mobile, and daily digest).
 * Prioritizes Leta direct 1099 gigs, local state/ZIP matches, and skill matches.
 */
export function recommendedJobsForProfile(jobs, profile = {}, { limit = 12 } = {}) {
  const list = Array.isArray(jobs) ? jobs : [];
  if (!list.length) return [];
  const userSkills = new Set((profile?.skills || []).map((s) => String(s).toLowerCase()));
  const userState = profile?.state ? String(profile.state).toUpperCase() : stateFromZip(profile?.zip);
  const userZip = profile?.zip ? String(profile.zip).trim() : '';
  const userZip3 = userZip.length >= 3 ? userZip.slice(0, 3) : '';
  const hasPrefs = userSkills.size > 0 || Boolean(userState) || Boolean(userZip);

  const scored = [];
  for (const job of list) {
    if (!job || job.status !== 'open') continue;
    let score = 0;
    const jobState = job.location?.state ? String(job.location.state).toUpperCase() : '';
    const jobZip = job.location?.zip ? String(job.location.zip).trim() : '';
    const remote = Boolean(job.location?.remote) || job.workType === 'remote' || job.workType === 'hybrid';

    if (userZip && jobZip === userZip) score += 10;
    else if (userZip3 && jobZip.startsWith(userZip3)) score += 6;
    else if (userState && jobState === userState) score += 4;
    else if (remote) score += 2;
    else if (hasPrefs && userState && jobState && jobState !== userState) continue; // skip distant out-of-state onsite jobs

    for (const sk of job.skills || []) {
      if (userSkills.has(String(sk).toLowerCase())) score += 5;
    }

    if (job.applyMode === 'leta' || job.sourceId === 'leta') score += 3;
    if (job.kind === 'gig' || job.kind === 'contract') score += 1.5;
    if (!hasPrefs && score <= 0) score = 0.5;

    if (score > 0 || !hasPrefs) {
      const postedMs = job.postedAt ? Date.parse(job.postedAt) || 0 : 0;
      scored.push({ job, score, postedMs });
    }
  }

  scored.sort((a, b) => b.score - a.score || b.postedMs - a.postedMs);
  return scored.slice(0, limit).map((r) => r.job);
}
