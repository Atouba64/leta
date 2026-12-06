/**
 * Role-aware Launchpad personalization & guest-balanced guidance shared by web and mobile.
 * Zero runtime dependencies — mirrors packages/core conventions.
 */
import { activePlans } from './pricing.js';
import { normalizeState, US_STATES } from './taxonomy.js';

const TECH_PRIORITY_IDS = [
  'field-nation',
  'workmarket',
  'barrister-global-services',
  'cloudwork-pro',
  'kinettix',
  'techlink-services',
  'techmate',
  'fieldengineer',
  'dice',
  'indeed',
];

const CUSTOMER_PRIORITY_IDS = [
  'sam-gov',
  'sba-subnet',
  'apex-accelerators',
  'servicechannel',
  'field-nation',
  'cloudwork-pro',
  'georgia-gpr-gawork',
  'south-carolina-scbo',
  'north-carolina-evp',
  'virginia-eva',
  'maryland-emma',
  'dc-ocp',
  'rfpdb',
  'bidnet-direct',
];

const SKILL_KEYWORDS = {
  cabling: /\b(cabl|cat ?[56]|fiber|low[- ]voltage)\b/i,
  networking: /\b(network|switch|router|cisco|meraki|wifi|wi-fi)\b/i,
  pos: /\b(pos|point[- ]of[- ]sale|retail|kiosk)\b/i,
  security: /\b(camera|cctv|access control|alarm|surveillance)\b/i,
  av: /\b(av|audio|visual|signage)\b/i,
  servers: /\b(server|data center|datacenter|smart hands|rack)\b/i,
  desktop: /\b(desktop|deskside|laptop|workstation)\b/i,
};

function priorityIndex(list, id) {
  const i = list.indexOf(id);
  return i === -1 ? 999 : i;
}

/** Default Launchpad audience filter derived from the user's signed-in role. */
export function defaultLaunchpadAudience(role) {
  if (role === 'field_tech') return 'technician';
  if (role === 'customer') return 'business';
  return 'all';
}

/** Normalize viewer mode across web and mobile roles. */
export function normalizeLaunchpadMode(role) {
  if (role === 'field_tech') return 'field_tech';
  if (role === 'customer') return 'customer';
  if (role === 'staff' || role === 'staff_inactive') return 'staff';
  return 'guest';
}

/**
 * Tailored Launchpad hero copy for signed-in users and balanced dual copy for guests.
 * @param {{ role?: string|null, profile?: Record<string, any>|null }} [options]
 */
export function launchpadHeroCopy({ role = null, profile = null } = {}) {
  const mode = normalizeLaunchpadMode(role);
  const firstName = String(profile?.displayName || '').trim().split(/\s+/)[0] || '';
  const orgName = String(profile?.companyName || '').trim() || firstName;
  const st = normalizeState(profile?.state);
  const stateLabel = st && US_STATES[st] ? `${US_STATES[st]} (${st})` : null;

  if (mode === 'field_tech') {
    const scope = stateLabel ? `prioritized for ${stateLabel}` : 'across field marketplaces and public buyers';
    return {
      mode,
      audience: 'technician',
      eyebrow: 'Technician Launchpad',
      title: firstName ? `${firstName}, grow your active 1099 channels` : 'Get set up on every platform that pays IT techs',
      subtitle: `Check off platform approvals, W-9 / COI readiness, and buyer portals ${scope}. Leta tracks your steps so you spend less time signing up and more time billing.`,
    };
  }

  if (mode === 'customer') {
    const scope = stateLabel ? `featuring ${stateLabel} buyer & vendor portals` : 'covering Leta direct hiring and government vendor registration';
    return {
      mode,
      audience: 'business',
      eyebrow: 'Customer & Business Launchpad',
      title: orgName ? `${orgName} — hiring & vendor launchpad` : 'Launch faster: hire vetted IT techs & register your business',
      subtitle: `Publish or import work orders for Leta’s technician network, verify dispatch readiness, and onboard your business on partner portals (${scope}).`,
    };
  }

  if (mode === 'staff') {
    return {
      mode,
      audience: 'all',
      eyebrow: 'Leta Staff Launchpad',
      title: 'Full onboarding guide across technicians & business buyers',
      subtitle: 'Viewing both 1099 technician marketplaces and customer/vendor procurement portals used by Leta ops and members.',
    };
  }

  return {
    mode: 'guest',
    audience: 'all',
    eyebrow: 'Launchpad',
    title: 'One launchpad for 1099 IT techs and teams hiring them',
    subtitle:
      'Technicians get step-by-step approval guides for field marketplaces and public bids; customers and service businesses get hiring readiness and government vendor setup.',
  };
}

/**
 * Annotate and sort Launchpad platforms relative to the viewer's role, state and skills.
 * @param {any[]} [sources]
 * @param {{ role?: string|null, state?: string|null, skills?: string[]|null }} [options]
 */
export function prioritizeLaunchpadSources(sources = [], { role = null, state = null, skills = [] } = {}) {
  const mode = normalizeLaunchpadMode(role);
  const userState = normalizeState(state);
  const skillList = Array.isArray(skills) ? skills : [];

  const decorated = sources.map((source) => {
    const aud = source?.onboarding?.audience || 'both';
    const region = source?.region || 'US';
    const regionMatch = Boolean(userState && (region === userState || (userState === 'VA' && region === 'Central VA')));
    const dcOnlyWarning = source?.id === 'dc-dslbd-cbe' && Boolean(userState && userState !== 'DC');
    const corpus = `${source?.name || ''} ${source?.fitForLeta || ''} ${(source?.onboarding?.steps || []).map((s) => `${s.title || ''} ${s.detail || ''}`).join(' ')}`;
    const skillMatch = skillList.some((sk) => SKILL_KEYWORDS[sk]?.test(corpus));

    let score = 0;
    if (dcOnlyWarning) score -= 50;
    if (regionMatch) score += 45;
    if (skillMatch) score += 12;

    if (mode === 'field_tech') {
      const idx = priorityIndex(TECH_PRIORITY_IDS, source.id);
      if (idx < 999) score += 35 - idx * 2;
      if (aud === 'technician' || aud === 'both') score += 10;
    } else if (mode === 'customer') {
      const idx = priorityIndex(CUSTOMER_PRIORITY_IDS, source.id);
      if (idx < 999) score += 35 - idx * 2;
      if (aud === 'business' || aud === 'both') score += 10;
    } else {
      const techIdx = priorityIndex(TECH_PRIORITY_IDS, source.id);
      const bizIdx = priorityIndex(CUSTOMER_PRIORITY_IDS, source.id);
      const best = Math.min(techIdx, bizIdx);
      if (best < 999) score += 28 - best;
      if (aud === 'both') score += 8;
    }

    let matchReason = null;
    if (dcOnlyWarning) matchReason = 'DC-based businesses only';
    else if (regionMatch) matchReason = `Matches ${userState}`;
    else if (aud === 'both') matchReason = 'Techs & businesses';
    else if (aud === 'business') matchReason = 'Businesses & buyers';
    else if (aud === 'technician') matchReason = '1099 Technicians';

    return {
      source,
      audience: aud,
      regionMatch,
      dcOnlyWarning,
      skillMatch,
      matchReason,
      score,
    };
  });

  decorated.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return String(a.source?.name || '').localeCompare(String(b.source?.name || ''));
  });

  // For guest/balanced views with no region filter, interleave tech & business highlights cleanly.
  if (mode === 'guest' && !userState) {
    const techQueue = [];
    const bizQueue = [];
    const bothQueue = [];
    for (const item of decorated) {
      if (item.audience === 'technician') techQueue.push(item);
      else if (item.audience === 'business') bizQueue.push(item);
      else bothQueue.push(item);
    }
    const balanced = [];
    for (let i = 0, max = Math.max(bothQueue.length, techQueue.length, bizQueue.length); i < max; i += 1) {
      const bItem = bothQueue[i];
      if (bItem) balanced.push(bItem);
      const tItem = techQueue[i];
      if (tItem) balanced.push(tItem);
      const zItem = bizQueue[i];
      if (zItem) balanced.push(zItem);
    }
    return balanced;
  }

  return decorated;
}

/**
 * Build interactive role-specific account milestones for signed-in users and balanced tracks for guests.
 * @param {{
 *   role?: string|null,
 *   profile?: Record<string, any>|null,
 *   entitlements?: Record<string, any>|null,
 *   stats?: { launchpadStarted?: number, launchpadApproved?: number, trackerCount?: number, appsCount?: number, alertsCount?: number, clientJobsCount?: number, importedJobsCount?: number, clientAppsCount?: number },
 *   techOpsSummary?: { readyCount?: number }|null,
 * }} [options]
 */
export function buildAccountChecklist({
  role = null,
  profile = null,
  entitlements = null,
  stats = {},
  techOpsSummary = null,
} = {}) {
  const mode = normalizeLaunchpadMode(role);

  if (mode === 'field_tech') {
    const hasProfileBasics = Boolean(
      String(profile?.displayName || '').trim() &&
      normalizeState(profile?.state) &&
      (String(profile?.phone || '').trim() || String(profile?.zip || '').trim())
    );
    const hasSkills = Array.isArray(profile?.skills) && profile.skills.length > 0;
    const readyCount = Number(techOpsSummary?.readyCount);
    const hasCompliance = Number.isFinite(readyCount)
      ? readyCount >= 2
      : Boolean(profile?.verified || (profile?.certifications || []).length > 0 || String(profile?.bio || '').trim().length >= 20);
    const hasLaunchpad = (stats.launchpadStarted || 0) > 0 || (stats.launchpadApproved || 0) > 0;
    const hasWorkActivity = ((stats.trackerCount || 0) + (stats.appsCount || 0) + (stats.alertsCount || 0)) > 0;

    const items = [
      {
        id: 'profile_area',
        title: 'Add contact phone, home state & ZIP',
        detail: 'Unlocks dispatch callbacks and local travel-radius job matching.',
        done: hasProfileBasics,
        actionLabel: 'Edit profile',
        webHref: '/app/tech/#profile',
        mobileRoute: 'profile',
      },
      {
        id: 'skills',
        title: 'Tag your field-IT specialties',
        detail: 'Select networking, cabling, POS, deskside, AV, or server skills.',
        done: hasSkills,
        actionLabel: 'Set skills',
        webHref: '/app/tech/#profile',
        mobileRoute: 'profile',
      },
      {
        id: 'compliance',
        title: 'Confirm W-9, COI & field readiness',
        detail: 'Check off tax, insurance & test gear before applying to enterprise tickets.',
        done: hasCompliance,
        actionLabel: 'Check readiness',
        webHref: '/app/tech/#profile',
        mobileRoute: 'readiness',
      },
      {
        id: 'launchpad_started',
        title: 'Start your first marketplace guide',
        detail: 'Begin Field Nation, WorkMarket, Barrister, or a regional buyer portal.',
        done: hasLaunchpad,
        actionLabel: 'Pick a platform',
        webHref: '#lp-tab-tech',
        mobileRoute: 'launchpad',
      },
      {
        id: 'active_hunt',
        title: 'Save a 1099 search or submit first bid',
        detail: 'Track applications or get matched alerts sent to your inbox.',
        done: hasWorkActivity,
        actionLabel: 'Browse gigs',
        webHref: '/jobs.html',
        mobileRoute: 'jobs',
      },
    ];

    const doneCount = items.filter((i) => i.done).length;
    return {
      mode,
      title: 'Your 1099 Technician Readiness',
      subtitle: `${doneCount} of ${items.length} Leta milestones complete`,
      doneCount,
      totalCount: items.length,
      items,
      balancedPreview: null,
    };
  }

  if (mode === 'customer') {
    const plans = activePlans(entitlements);
    const hasCompany = Boolean(
      (String(profile?.companyName || '').trim() || String(profile?.displayName || '').trim()) &&
      String(profile?.phone || '').trim()
    );
    const hasState = Boolean(normalizeState(profile?.state));
    const hasJobPosted = (stats.clientJobsCount || 0) > 0;
    const hasVendorOrImport = (stats.launchpadStarted || 0) > 0 || (stats.importedJobsCount || 0) > 0;
    const hasHiringFlow = (stats.clientAppsCount || 0) > 0 || plans.includes('business');

    const items = [
      {
        id: 'company_identity',
        title: 'Set company name & dispatch contact phone',
        detail: 'Shown to vetted technicians on your work orders and coordinated by Leta Ops.',
        done: hasCompany,
        actionLabel: 'Company profile',
        webHref: '/app/client/#profile',
        mobileRoute: 'profile',
      },
      {
        id: 'service_state',
        title: 'Set your primary service state',
        detail: 'Highlights matching state procurement & buyer portals automatically.',
        done: hasState,
        actionLabel: 'Set state',
        webHref: '/app/client/#profile',
        mobileRoute: 'profile',
      },
      {
        id: 'first_job',
        title: 'Draft or publish your first IT work order',
        detail: 'Post fixed, hourly, or contract dispatches in a couple of minutes.',
        done: hasJobPosted,
        actionLabel: 'Post a job',
        webHref: '/app/client/#post',
        mobileRoute: 'clientNew',
      },
      {
        id: 'vendor_or_import',
        title: 'Import existing tickets or start a buyer portal',
        detail: 'Paste work orders / CSVs or register on SAM.gov, eVA, GPR, SCBO, or eVP.',
        done: hasVendorOrImport,
        actionLabel: 'Import tickets',
        webHref: '/app/client/#import',
        mobileRoute: 'clientImport',
      },
      {
        id: 'hiring_flow',
        title: 'Review technician applicants or Business plan',
        detail: 'Shortlist & hire direct, or call (470) 252-6681 for managed dispatch.',
        done: hasHiringFlow,
        actionLabel: 'Applicants',
        webHref: '/app/client/#applicants',
        mobileRoute: 'applicants',
      },
    ];

    const doneCount = items.filter((i) => i.done).length;
    return {
      mode,
      title: 'Your Customer Hiring & Vendor Launchpad',
      subtitle: `${doneCount} of ${items.length} customer setup milestones complete`,
      doneCount,
      totalCount: items.length,
      items,
      balancedPreview: null,
    };
  }

  return {
    mode,
    title: mode === 'staff' ? 'Staff Launchpad Workspace' : 'Choose your Launchpad track',
    subtitle:
      mode === 'staff'
        ? 'Monitor tech platform checklists and business vendor registrations.'
        : 'Equal footing for independent 1099 techs and IT teams hiring contractors.',
    doneCount: 0,
    totalCount: 0,
    items: [],
    balancedPreview: {
      tech: {
        title: 'For 1099 Technicians',
        summary: 'Approve Field Nation, WorkMarket & Barrister profiles, verify W-9/COI readiness, and check true hourly take-home.',
        bullets: [
          'Step-by-step approval checklists & fee breakdowns',
          'W-9, GL COI, background/drug check & tool readiness',
          'Sync progress across phone and browser when signed in',
        ],
        ctaLabel: mode === 'staff' ? 'View tech portals' : 'Sign up as a Tech',
        webHref: mode === 'staff' ? '#lp-tab-tech' : '/auth/signup.html?role=field_tech',
      },
      customer: {
        title: 'For Customers & Service Businesses',
        summary: 'Post or import IT work orders in minutes, hire local vetted contractors, and onboard as a commercial or gov vendor.',
        bullets: [
          'Post a 1099 work order free or bulk-import existing tickets',
          'State & federal vendor guides (SAM.gov, eVA, GPR, SCBO, eVP, eMMA, DC OCP)',
          'Managed dispatch backup at (470) 252-6681 when crews are stretched',
        ],
        ctaLabel: mode === 'staff' ? 'View business portals' : 'Sign up as a Customer',
        webHref: mode === 'staff' ? '#lp-tab-business' : '/auth/signup.html?role=customer',
      },
    },
  };
}
