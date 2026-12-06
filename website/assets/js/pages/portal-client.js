/**
 * /app/client/ — client portal (signed-in `customer`; Leta staff may view).
 *
 * Routes (hash): overview · post[/jobId] · import · jobs · applicants[/jobId] · billing · support[/ticketId] · profile
 *
 * Writes to `jobs` and `applications` go ONLY through callables (clientSaveJobs, clientJobAction,
 * updateApplication). Direct writes: users/{uid} profile fields, support_tickets (+ messages),
 * users/{uid}/notifications read flags — all matching firestore.rules exactly.
 */
import {
  activePlans,
  APPLY_MODES,
  autoMapHeaders,
  buildAccountChecklist,
  createJob,
  FIELD_ALIASES,
  formatLocation,
  formatPay,
  formatPrice,
  importCsv,
  importJson,
  importText,
  isLoginWalledUrl,
  JOB_KIND_LABELS,
  JOB_KINDS,
  launchpadSources,
  limitFor,
  parseCsv,
  PLANS,
  prioritizeLaunchpadSources,
  safeUrl,
  skillLabel,
  SKILLS,
  sourceForUrl,
  truncate,
  US_STATES,
  validateJob,
} from '../core/index.js';
import { APP_CONFIG } from '../app-config.js';
import { jobFromDoc } from '../jobs-data.js';
import { authUrl, getFirebase, onSession, openBillingPortal, refreshSession, signOutUser, startCheckout } from '../session.js';
import { launchpad, launchpadProgress, LAUNCHPAD_STATUSES } from '../stores.js';
import {
  $,
  $$,
  accountFootHtml,
  confirmDialog,
  emptyHtml,
  esc,
  formatDate,
  friendlyError,
  gateHtml,
  hashRouter,
  icon,
  initTabs,
  isoDay,
  jobCardHtml,
  loadingHtml,
  mountAppShell,
  openModal,
  openSheet,
  pluralize,
  relativeTime,
  setBusy,
  skeletonCards,
  statusBadge,
  toast,
  toastError,
  toDate,
} from '../ui.js';

const ROUTES = ['overview', 'post', 'import', 'jobs', 'applicants', 'launchpad', 'billing', 'support', 'profile'];
const NAV = [
  { id: 'overview', label: 'Overview', short: 'Home', icon: 'i-home' },
  { id: 'post', label: 'Post a job', short: 'Post', icon: 'i-plus-square' },
  { id: 'jobs', label: 'My jobs', short: 'Jobs', icon: 'i-briefcase' },
  { id: 'applicants', label: 'Applicants', short: 'Applicants', icon: 'i-users' },
  { id: 'import', label: 'Import jobs', short: 'Import', icon: 'i-import' },
  { id: 'launchpad', label: 'Launchpad', icon: 'i-rocket' },
  { id: 'billing', label: 'Plan & billing', icon: 'i-receipt', section: 'Account' },
  { id: 'support', label: 'Support', icon: 'i-headset', section: 'Account' },
  { id: 'profile', label: 'Company profile', icon: 'i-settings', section: 'Account' },
];
const TITLES = { overview: 'Overview', post: 'Post a job', import: 'Import jobs', jobs: 'My jobs', applicants: 'Applicants', launchpad: 'Hiring & vendor launchpad', billing: 'Plan & billing', support: 'Support', profile: 'Company profile' };

const JOB_FILTERS = [
  ['all', 'All'],
  ['draft', 'Drafts'],
  ['pending_review', 'In review'],
  ['open', 'Open'],
  ['closed', 'Closed'],
  ['rejected', 'Needs changes'],
];
const ACTIVE = ['pending_review', 'open'];
const APP_FILTERS = [
  ['active', 'Active'],
  ['submitted', 'New'],
  ['shortlisted', 'Shortlisted'],
  ['hired', 'Hired'],
  ['declined', 'Declined'],
  ['withdrawn', 'Withdrawn'],
  ['all', 'All'],
];
/** Client-side transitions (mirror of the server's APPLICATION_TRANSITIONS.client). */
const APP_TRANSITIONS = {
  submitted: ['shortlisted', 'hired', 'declined'],
  shortlisted: ['hired', 'declined', 'submitted'],
  declined: ['shortlisted'],
};
const APP_ACTION_LABELS = { shortlisted: 'Shortlist', hired: 'Hire', declined: 'Decline', submitted: 'Move back to new' };
const TICKET_CATEGORIES = [
  ['job', 'A job post or applicant'],
  ['billing', 'Billing & plans'],
  ['account', 'My account'],
  ['technical', 'Something isn’t working'],
  ['compliance', 'Compliance / takedown'],
  ['other', 'Something else'],
];
const FIELD_LABELS = {
  title: 'Job title',
  description: 'Description / scope',
  externalId: 'Work order / reference #',
  externalUrl: 'Original link',
  address: 'Street address',
  city: 'City',
  state: 'State',
  zip: 'ZIP',
  location: 'Location (free text)',
  pay: 'Pay / rate',
  payType: 'Pay type',
  startDate: 'Start date',
  endDate: 'End date',
  estHours: 'Estimated hours',
  skills: 'Skills / category',
  requirements: 'Requirements',
  company: 'Company shown on the post',
};

const S = {
  session: null,
  uid: null,
  fb: null,
  shell: null,
  router: null,
  route: 'overview',
  param: null,
  unsubs: [],
  jobs: null,
  jobsErr: null,
  apps: null,
  appsErr: null,
  notes: null,
  tickets: null,
  ticketsErr: null,
  jobFilter: 'all',
  appFilter: 'active',
  appJob: '',
  wiz: null,
  imp: null,
  threadUnsub: null,
};

/* ------------------------------------------------------------------ helpers */

const isStaffViewer = () => S.session?.role === 'staff';
/** Staff can suspend client accounts (users/{uid}.accountStatus); callables then refuse writes. */
const isSuspended = () => !isStaffViewer() && S.session?.profile?.accountStatus === 'suspended';
const ent = () => S.session?.entitlements || null;
const plans = () => activePlans(ent());
const isBusiness = () => plans().includes('business');
const companyName = () => S.session?.profile?.companyName || '';
const displayName = () => S.session?.profile?.displayName || S.session?.user?.displayName || '';
const posterName = () => companyName() || displayName() || null;

/**
 * YYYY-MM-DD for <input type=date>. Date-only values ("2026-12-20", or UTC midnight from
 * importers) are calendar days — keep them as-is instead of shifting into the local zone.
 */
function dayValue(v) {
  if (typeof v === 'string') {
    const m = v.match(/^(\d{4}-\d{2}-\d{2})(?:T00:00(?::00(?:\.000)?)?Z)?$/);
    if (m) return m[1];
  }
  return isoDay(v);
}

function limitLabel(n) {
  return n === Infinity ? 'Unlimited' : String(n);
}

function listError(err, what) {
  const code = String(err?.code || '');
  const msg = String(err?.message || '');
  if (code.includes('failed-precondition') && /index/i.test(msg)) {
    return `Your ${what} list is still being set up on our side (a database index is building). Try again in a few minutes.`;
  }
  if (code.includes('permission-denied')) return `We couldn’t load your ${what}. Your account may still be finishing setup — reload in a moment, or contact support.`;
  return `We couldn’t load your ${what}. ${friendlyError(err)}`;
}

function callout(tone, iconName, title, body, extra = '') {
  return `<div class="callout callout--${tone}">${icon(iconName)}<div class="callout__body">${title ? `<p class="callout__title">${esc(title)}</p>` : ''}${body ? `<p>${esc(body)}</p>` : ''}${extra}</div></div>`;
}

function pageHeader(title, desc = '', actions = '') {
  return `<div class="page-header"><div><h2 class="page-header__title">${esc(title)}</h2>${desc ? `<p class="page-header__desc">${esc(desc)}</p>` : ''}</div>${actions ? `<div class="cluster cluster--sm">${actions}</div>` : ''}</div>`;
}

function isBoosted(job) {
  if (!job?.featured) return false;
  const until = toDate(job.featuredUntil);
  return !until || until > new Date();
}

/** Boost bought before approval: the webhook stores boostPendingDays; approval turns it into featuredUntil. */
function boostPending(job) {
  return Number(job?.boostPendingDays) > 0 && !isBoosted(job);
}

const BOOST_PENDING_TEXT = 'Boost starts when the job is approved';
/** Paid boost days are parked while a job isn't live (in review, draft, closed or expired). */
function boostPendingText(job) {
  return ['pending_review', 'draft'].includes(job?.status) ? BOOST_PENDING_TEXT : 'Boost resumes when the job is live again';
}

function boostBadge(job) {
  if (isBoosted(job)) return `<span class="badge badge--accent">${icon('i-star', 'icon--sm')}Boosted${job.featuredUntil ? ` until ${esc(formatDate(job.featuredUntil))}` : ''}</span>`;
  if (boostPending(job)) return `<span class="badge badge--warning">${icon('i-clock', 'icon--sm')}${boostPendingText(job)}</span>`;
  return '';
}

function jobsByStatus(status) {
  return (S.jobs || []).filter((j) => (status === 'all' ? true : status === 'closed' ? ['closed', 'filled'].includes(j.status) : j.status === status));
}

async function call(name, data) {
  const fb = S.fb || (await getFirebase());
  return fb.callable(name)(data);
}

function upsellBusinessHtml(reason = '') {
  return `<div class="callout callout--accent">${icon('i-sparkles')}<div class="callout__body">
    <p class="callout__title">Need more room? Business is ${esc(formatPrice(PLANS.client_business_monthly))}</p>
    <p>${reason ? `${esc(reason)} ` : ''}Business gives you unlimited active jobs and bulk import of up to 500 jobs at a time.</p>
    <div class="cluster cluster--sm mt-2"><button type="button" class="btn btn--primary btn--sm" data-act="checkout" data-plan="client_business_monthly">Upgrade to Business</button><a class="btn btn--ghost btn--sm" href="/pricing.html">Compare plans</a></div>
  </div></div>`;
}

async function checkout(planId, btn, extra = {}) {
  if (isStaffViewer()) {
    toast('Staff accounts can’t buy client plans.', { type: 'warning' });
    return;
  }
  setBusy(btn, true);
  try {
    await startCheckout(planId, extra);
  } catch (err) {
    toast(friendlyError(err, { context: 'checkout' }), { type: 'warning', timeout: 9000 });
    setBusy(btn, false);
  }
}

/** Fields the server reads from a draft (logic.clientDraftToJob). */
function toPayload(job, { includeId = true } = {}) {
  const pay = job.pay && job.pay.min != null ? { min: job.pay.min, max: job.pay.max ?? null, period: job.pay.period || 'job', currency: job.pay.currency || 'USD' } : undefined;
  const out = {
    title: job.title,
    summary: job.summary || undefined,
    description: job.description || undefined,
    kind: job.kind,
    workType: job.workType,
    skills: job.skills || [],
    location: { city: job.location?.city || null, state: job.location?.state || null, zip: job.location?.zip || null, remote: Boolean(job.location?.remote) },
    pay,
    schedule: {
      startDate: job.schedule?.startDate || null,
      endDate: job.schedule?.endDate || null,
      durationLabel: job.schedule?.durationLabel || null,
      estHours: job.schedule?.estHours || null,
    },
    expiresAt: job.expiresAt || null,
    requirements: job.requirements || [],
    poster: { name: job.poster?.name || posterName(), type: 'client' },
  };
  if (job.import) out.import = { label: job.import.label || null, originalExternalId: job.import.originalExternalId || null, originalUrl: job.import.originalUrl || null };
  if (includeId && typeof job.id === 'string' && /^leta-client__[A-Za-z0-9_-]{1,120}$/.test(job.id)) out.id = job.id;
  for (const k of Object.keys(out)) if (out[k] === undefined) delete out[k];
  return out;
}

/* ------------------------------------------------------------------ boot & guard */

function renderGate(opts) {
  document.getElementById('app').innerHTML = gateHtml(opts);
  const out = document.querySelector('[data-sign-out]');
  out?.addEventListener('click', () => signOutUser({ redirect: authUrl('signin', '/app/client/') }));
  document.querySelector('[data-reload]')?.addEventListener('click', () => window.location.reload());
  const retry = document.querySelector('[data-retry]');
  retry?.addEventListener('click', async (e) => {
    setBusy(e.currentTarget, true, 'Checking…');
    try {
      await refreshSession({ waitForRole: true });
    } catch {
      setBusy(e.currentTarget, false);
    }
  });
}

function teardown() {
  S.unsubs.forEach((u) => u());
  S.unsubs = [];
  S.threadUnsub?.();
  S.threadUnsub = null;
  S.jobs = null;
  S.apps = null;
  S.notes = null;
  S.tickets = null;
  S.ticketsLoading = false;
  S.wiz = null;
  S.imp = null;
  S.shell = null;
  S.uid = null;
}

onSession((session) => {
  S.session = session;
  const next = `/app/client/${window.location.hash}`;
  if (!session.available) {
    teardown();
    renderGate({ iconName: 'i-wifi-off', title: 'Can’t reach Leta right now', text: 'We couldn’t load sign-in. Check your connection (or any content blocker) and reload the page.', actions: '<button type="button" class="btn btn--primary" data-reload>Reload</button>' });
    return;
  }
  if (!session.user) {
    teardown();
    renderGate({
      iconName: 'i-briefcase',
      title: 'Sign in to your client portal',
      text: 'Post IT field-service jobs, import work orders from other platforms and review technician applicants.',
      actions: `<a class="btn btn--primary" href="${esc(authUrl('signin', next))}">Sign in</a><a class="btn btn--secondary" href="${esc(authUrl('signup', next, { role: 'customer' }))}">Create a client account</a>`,
    });
    return;
  }
  const role = session.role;
  if (role !== 'customer' && role !== 'staff') {
    teardown();
    if (role === 'field_tech') {
      renderGate({
        iconName: 'i-users',
        title: 'This is the client portal',
        text: 'You’re signed in with a technician account. Clients post and manage jobs here — your work lives in the technician portal.',
        actions: '<a class="btn btn--primary" href="/app/tech/">Go to my technician portal</a><button type="button" class="btn btn--secondary" data-sign-out>Sign in with another account</button>',
      });
    } else if (!role) {
      renderGate({
        iconName: 'i-clock',
        title: 'Finishing your account setup…',
        text: 'Your account was created but its client access isn’t active yet. This usually takes a few seconds.',
        actions: '<button type="button" class="btn btn--primary" data-retry>Check again</button><button type="button" class="btn btn--ghost" data-sign-out>Sign out</button>',
      });
    } else {
      renderGate({
        iconName: 'i-lock',
        title: 'This area is for Leta clients',
        text: 'Your account doesn’t have access to the client portal. Sign in with the account you use to post jobs.',
        actions: '<a class="btn btn--primary" href="/">Back to Leta</a><button type="button" class="btn btn--secondary" data-sign-out>Sign in with another account</button>',
      });
    }
    return;
  }
  if (S.uid !== session.uid || !S.shell) {
    teardown();
    S.uid = session.uid;
    mount();
  } else {
    // Profile / entitlements changed (e.g. after checkout) — refresh read-only views.
    refreshAccountBits();
  }
});

function mount() {
  const root = document.getElementById('app');
  S.shell = mountAppShell(root, {
    nav: NAV,
    tabs: ['overview', 'post', 'jobs', 'applicants', 'import'],
    title: 'Client portal',
    label: 'Client portal',
    sidebarFoot: accountFootHtml(S.session),
    actions: `<a class="btn btn--ghost btn--sm hide-sm" href="/jobs.html">${icon('i-search')}<span>Public board</span></a>
      <a class="btn btn--primary btn--sm hide-sm" href="#post" data-topbar-post>${icon('i-plus')}Post a job</a>
      <button type="button" class="btn btn--ghost btn--icon client-more" data-act="more-nav" aria-label="All sections" aria-haspopup="dialog">${icon('i-more')}</button>`,
  });
  // Account banner (suspension) lives outside the routed content so every view shows it.
  const banner = document.createElement('div');
  banner.className = 'app-shell__content';
  banner.setAttribute('data-account-banner', '');
  S.shell.main.before(banner);
  applyAccountState();
  // #app survives gate ↔ shell swaps, so delegate once per page load.
  if (!S.wired) {
    S.wired = true;
    root.addEventListener('click', onClick);
    root.addEventListener('input', onInput);
    root.addEventListener('change', onChange);
    root.addEventListener('submit', onSubmit);
  }
  subscribeData();
  if (!S.router) S.router = hashRouter(ROUTES, 'overview', onRoute);
  else {
    const { route, param } = S.router.current();
    onRoute(route, param);
  }
}

function onRoute(route, param) {
  if (!S.shell) return; // gate is showing
  if (!['overview', 'billing'].includes(route)) S.checkout = null;
  S.route = route;
  S.param = param;
  S.shell.setActive(route);
  S.shell.setTitle(TITLES[route] || 'Client portal');
  render();
  S.shell.main.parentElement.focus({ preventScroll: true });
  window.scrollTo(0, 0);
}

const CONTACT_URL = '/contact.html';

function suspendedHtml() {
  return `<div class="callout callout--danger" role="alert">${icon('i-lock')}<div class="callout__body">
    <p class="callout__title">Your account is suspended</p>
    <p>Posting and importing jobs are turned off. You can still see your jobs and applicants. Contact support to sort this out.</p>
    <div class="cluster cluster--sm mt-2"><a class="btn btn--secondary btn--sm" href="${CONTACT_URL}">Contact support</a></div>
  </div></div>`;
}

/** Sync the suspension banner and the top-bar "Post a job" button with the current profile. */
function applyAccountState() {
  S.suspended = isSuspended();
  const banner = document.querySelector('[data-account-banner]');
  if (banner) {
    banner.innerHTML = S.suspended ? suspendedHtml() : '';
    banner.classList.toggle('mb-4', S.suspended);
  }
  const post = document.querySelector('[data-topbar-post]');
  if (post) post.hidden = S.suspended;
}

/** "Post a job" / "Import" buttons for headers and empty states — none while suspended. */
function createActions({ size = 'btn--sm', importLabel = 'Import' } = {}) {
  if (isSuspended()) return '';
  return `<a class="btn btn--secondary ${size}" href="#import">${icon('i-import')}${esc(importLabel)}</a><a class="btn btn--primary ${size}" href="#post" data-new-job>${icon('i-plus')}Post a job</a>`;
}

function suspendedBlockHtml(title, what) {
  return `${pageHeader(title)}${emptyHtml({ iconName: 'i-lock', title: `${what} is turned off`, text: 'Your account is suspended, so you can’t post or import jobs right now. Contact support and we’ll help you get back up and running.', actions: `<a class="btn btn--primary btn--sm" href="${CONTACT_URL}">Contact support</a><a class="btn btn--secondary btn--sm" href="#jobs">View my jobs</a>` })}`;
}

function onSignOutClick(e) {
  if (!S.shell || !e.target.closest('[data-sign-out]')) return false;
  signOutUser({ redirect: '/' });
  return true;
}

async function subscribeData() {
  S.unsubs.push(launchpad.subscribe(() => dataChanged('launchpad')));
  let fb;
  try {
    fb = await getFirebase();
  } catch (err) {
    S.jobsErr = err;
    S.appsErr = err;
    render();
    return;
  }
  S.fb = fb;
  const uid = S.uid;
  const live = (q, onData, onErr) => {
    try {
      S.unsubs.push(fb.onSnapshot(q, onData, onErr));
    } catch (err) {
      onErr(err);
    }
  };
  live(
    fb.query(fb.collection(fb.db, 'jobs'), fb.where('clientId', '==', uid), fb.orderBy('postedAt', 'desc'), fb.limit(500)),
    (snap) => {
      S.jobs = snap.docs.map(jobFromDoc);
      S.jobsErr = null;
      dataChanged('jobs');
    },
    (err) => {
      console.warn('[client] jobs', err);
      S.jobs = [];
      S.jobsErr = err;
      dataChanged('jobs');
    },
  );
  live(
    fb.query(fb.collection(fb.db, 'applications'), fb.where('clientId', '==', uid), fb.orderBy('createdAt', 'desc'), fb.limit(500)),
    (snap) => {
      S.apps = snap.docs.map((d) => ({ ...d.data({ serverTimestamps: 'estimate' }), id: d.id }));
      S.appsErr = null;
      dataChanged('apps');
    },
    (err) => {
      console.warn('[client] applications', err);
      S.apps = [];
      S.appsErr = err;
      dataChanged('apps');
    },
  );
  live(
    fb.query(fb.collection(fb.db, 'users', uid, 'notifications'), fb.orderBy('createdAt', 'desc'), fb.limit(20)),
    (snap) => {
      S.notes = snap.docs.map((d) => ({ ...d.data({ serverTimestamps: 'estimate' }), id: d.id }));
      dataChanged('notes');
    },
    () => {
      S.notes = [];
      dataChanged('notes');
    },
  );
}

function dataChanged(kind) {
  if (!S.shell) return;
  const newApps = (S.apps || []).filter((a) => a.status === 'submitted').length;
  S.shell.setBadge('applicants', newApps || null);
  S.shell.setBadge('jobs', (S.jobs || []).filter((j) => j.status === 'rejected').length || null);
  // Never re-render views that hold unsaved form input.
  if (['post', 'import', 'support', 'profile'].includes(S.route)) {
    // …except the "loading this job" placeholder of #post/<id>.
    if (S.route === 'post' && kind === 'jobs' && S.param && S.wiz?.editingId !== S.param) render();
    return;
  }
  if (S.route === 'billing' && kind !== 'jobs') return;
  render();
}

function refreshAccountBits() {
  if (!S.shell) return;
  const foot = document.querySelector('.app-shell__sidebar-foot');
  if (foot) foot.innerHTML = accountFootHtml(S.session);
  const wasSuspended = S.suspended;
  applyAccountState();
  // Suspension toggled: every view's actions change (and post/import lock or unlock).
  if (wasSuspended !== S.suspended) render();
  else if (['overview', 'billing', 'launchpad'].includes(S.route)) render();
}

/* ------------------------------------------------------------------ render dispatch */

function render() {
  if (!S.shell) return;
  const main = S.shell.main;
  if (S.route !== 'support' || !S.param) {
    S.threadUnsub?.();
    S.threadUnsub = null;
  }
  switch (S.route) {
    case 'post':
      return renderPost(main);
    case 'import':
      return renderImport(main);
    case 'jobs':
      return renderJobs(main);
    case 'applicants':
      return renderApplicants(main);
    case 'launchpad':
      return renderLaunchpad(main);
    case 'billing':
      return renderBilling(main);
    case 'support':
      return S.param ? renderThread(main, S.param) : renderSupport(main);
    case 'profile':
      return renderProfile(main);
    default:
      return renderOverview(main);
  }
}

/* ------------------------------------------------------------------ overview */

/** @param {boolean} [inStack] already inside a .stack (spacing comes from its gap) */
function staffNotice(inStack = false) {
  if (!isStaffViewer()) return '';
  const html = callout('info', 'i-shield', 'Viewing as Leta staff', 'You’re seeing the client portal with your own staff account. Lists show jobs posted from this account only.');
  return inStack ? html : `<div class="mb-4">${html}</div>`;
}

/** Stripe return (?checkout=success|cancelled&plan=…) — read once, then cleaned from the URL. */
(() => {
  const sp = new URLSearchParams(window.location.search);
  const status = sp.get('checkout');
  if (!status) return;
  S.checkout = { status, plan: PLANS[sp.get('plan')] || null };
  history.replaceState(null, '', `${window.location.pathname}${window.location.hash}`);
})();

function checkoutNotice() {
  const c = S.checkout;
  if (!c) return '';
  if (c.status === 'success') return callout('success', 'i-check-circle', 'Payment received', `${c.plan ? `${c.plan.name} is` : 'Your purchase is'} being activated — it can take a minute to show up here.`);
  return callout('info', 'i-info', 'Checkout cancelled', 'No charge was made.');
}

function renderOverview(main) {
  const jobs = S.jobs;
  const apps = S.apps;
  const name = companyName() || displayName();
  const loading = jobs === null || apps === null;
  const active = (jobs || []).filter((j) => ACTIVE.includes(j.status));
  const drafts = (jobs || []).filter((j) => j.status === 'draft');
  const fresh = (apps || []).filter((a) => a.status === 'submitted');
  const activeLimit = limitFor(ent(), 'clientActiveJobs');
  const planName = isBusiness() ? 'Business' : 'Post free';
  const notes = (S.notes || []).slice(0, 6);
  const unread = notes.filter((n) => !n.read).length;

  main.innerHTML = `
    ${pageHeader(name ? `Welcome, ${name}` : 'Welcome to Leta', 'Post jobs, import work orders and hire vetted IT field technicians.', createActions())}
    <div class="stack">
      ${checkoutNotice()}
      ${staffNotice(true)}
      ${!companyName() && !isStaffViewer() ? callout('accent', 'i-building', 'Add your company name', 'It appears on your job posts so technicians know who they’re working for.', '<a class="btn btn--secondary btn--sm mt-2" href="#profile">Add company name</a>') : ''}
      ${S.jobsErr ? callout('danger', 'i-alert', '', listError(S.jobsErr, 'jobs')) : ''}
      <div class="stat-row client-stats" ${loading ? 'aria-busy="true"' : ''}>
        <div class="stat"><p class="stat__label">Active jobs</p><p class="stat__value">${loading ? '—' : active.length}</p><p class="stat__meta">${esc(limitLabel(activeLimit))} allowed on ${esc(planName)}</p></div>
        <div class="stat"><p class="stat__label">Drafts</p><p class="stat__value">${loading ? '—' : drafts.length}</p><p class="stat__meta"><a href="#jobs" data-filter-jobs="draft">Review drafts</a></p></div>
        <div class="stat ${fresh.length ? 'stat--accent' : ''}"><p class="stat__label">New applicants</p><p class="stat__value">${loading ? '—' : fresh.length}</p><p class="stat__meta"><a href="#applicants">Review applicants</a></p></div>
        <div class="stat"><p class="stat__label">Plan</p><p class="stat__value text-lg">${esc(planName)}</p><p class="stat__meta"><a href="#billing">${isBusiness() ? 'Manage billing' : 'See Business'}</a></p></div>
      </div>
      <div class="portal-grid portal-grid--main-side">
        <section class="card" aria-labelledby="ov-jobs">
          <div class="cluster cluster--between"><h3 class="card__title" id="ov-jobs">Your jobs</h3><a class="link-arrow text-sm" href="#jobs">All jobs</a></div>
          ${loading ? loadingHtml('Loading your jobs…') : S.jobsErr ? '<p class="text-sm text-muted">Your jobs can’t be shown right now.</p>' : !jobs.length
            ? emptyHtml({ iconName: 'i-briefcase', title: 'No jobs yet', text: 'Post your first job in a couple of minutes, or import work orders you already have on another platform.', actions: createActions({ importLabel: 'Import jobs' }) })
            : `<ul class="list-plain">${jobs.slice(0, 5).map((j) => `<li class="row-card">
                <div class="row-card__main"><a class="fw-600" href="#post/${encodeURIComponent(j.id)}">${esc(j.title)}</a>
                <span class="text-xs text-muted">${esc(formatLocation(j.location))} · ${esc(formatPay(j.pay))}${j.applicantCount ? ` · ${pluralize(j.applicantCount, 'applicant')}` : ''}</span></div>
                ${statusBadge(j.status)}</li>`).join('')}</ul>`}
        </section>
        <section class="card" aria-labelledby="ov-notes">
          <div class="cluster cluster--between"><h3 class="card__title" id="ov-notes">Notifications${unread ? ` <span class="badge badge--accent">${unread} new</span>` : ''}</h3>
          ${unread ? '<button type="button" class="btn btn--ghost btn--sm" data-act="read-all">Mark all read</button>' : ''}</div>
          ${S.notes === null ? loadingHtml('Loading…') : !notes.length ? '<p class="text-sm text-muted">You’re all caught up. We’ll notify you here when technicians apply or a job is reviewed.</p>'
            : `<ul class="list-plain">${notes.map((n) => `<li class="stack stack--xs">
                <a class="text-sm ${n.read ? '' : 'fw-700'}" href="${esc(safeLocal(n.url) || (String(n.type || '').startsWith('job.') ? '#jobs' : '#applicants'))}" data-act="note" data-id="${esc(n.id)}">${esc(n.title || 'Update')}</a>
                ${n.body ? `<span class="text-xs text-soft">${esc(truncate(n.body, 140))}</span>` : ''}
                <span class="text-xs text-muted">${esc(relativeTime(n.createdAt))}</span></li>`).join('')}</ul>`}
        </section>
      </div>
      ${fresh.length ? `<section class="card" aria-labelledby="ov-apps"><div class="cluster cluster--between"><h3 class="card__title" id="ov-apps">New applicants</h3><a class="link-arrow text-sm" href="#applicants">Review all</a></div>
        <ul class="list-plain">${fresh.slice(0, 4).map((a) => `<li class="row-card"><div class="row-card__main"><span class="fw-600">${esc(a.techName || 'Technician')}</span><span class="text-xs text-muted">${esc(a.jobTitle || '')} · ${esc(relativeTime(a.createdAt))}</span></div><a class="btn btn--secondary btn--sm" href="#applicants/${encodeURIComponent(a.jobId || '')}">Review</a></li>`).join('')}</ul></section>` : ''}
      ${(() => {
        const cl = clientChecklist();
        const lp = clientLaunchpadSummary();
        return `<section class="card stack" aria-labelledby="ov-lp">
          <div class="cluster cluster--between"><h3 class="card__title" id="ov-lp">Hiring &amp; vendor launchpad</h3><a class="link-arrow text-sm" href="#launchpad">Open launchpad</a></div>
          <p class="text-sm text-soft">${cl.doneCount} of ${cl.totalCount} hiring milestones complete · ${lp.counts.approved} vendor portal${lp.counts.approved === 1 ? '' : 's'} approved.</p>
          <div><a class="btn btn--secondary btn--sm" href="#launchpad">${icon('i-rocket')}Review checklist &amp; portals</a></div>
        </section>`;
      })()}
    </div>`;
}

const LP_LABEL = Object.fromEntries(LAUNCHPAD_STATUSES.map((s) => [s.id, s.label]));
const LP_TONE = { not_started: 'neutral', in_progress: 'info', approved: 'success', blocked: 'danger' };

function clientPortalHref(webHref) {
  return String(webHref || '').startsWith('/app/client/#') ? `#${webHref.split('#')[1]}` : webHref;
}

function clientLaunchpadSummary() {
  const userState = S.session?.profile?.state || null;
  const ranked = prioritizeLaunchpadSources(launchpadSources({ audience: 'business' }), { role: 'customer', state: userState });
  const counts = { approved: 0, in_progress: 0, blocked: 0, not_started: 0 };
  const started = [];
  for (const entry of ranked) {
    const p = launchpadProgress(entry.source.id);
    const begun = p.status !== 'not_started' || p.stepsDone.length > 0;
    const st = begun && p.status === 'not_started' ? 'in_progress' : p.status;
    counts[st] = (counts[st] || 0) + 1;
    if (begun) started.push({ ...entry, p, status: st });
  }
  return { ranked, counts, started };
}

function clientChecklist() {
  const jobs = S.jobs || [];
  const apps = S.apps || [];
  const lp = clientLaunchpadSummary();
  return buildAccountChecklist({
    role: 'customer',
    profile: S.session?.profile || null,
    entitlements: ent(),
    stats: {
      clientJobsCount: jobs.length,
      importedJobsCount: jobs.filter((j) => j.import).length,
      clientAppsCount: apps.length,
      launchpadStarted: lp.started.length,
      launchpadApproved: lp.counts.approved,
    },
  });
}

function renderLaunchpad(main) {
  const cl = clientChecklist();
  const lp = clientLaunchpadSummary();
  const userState = S.session?.profile?.state || null;
  const pct = cl.totalCount ? Math.round((cl.doneCount / cl.totalCount) * 100) : 0;
  const suggestions = lp.ranked.filter((e) => !lp.started.some((x) => x.source.id === e.source.id)).slice(0, 6);

  main.innerHTML = `
    ${pageHeader('Hiring & vendor launchpad', 'Get set up to hire 1099 IT technicians on Leta and register on public/prime buyer portals.', `<a class="btn btn--primary btn--sm" href="/launchpad.html?for=business">${icon('i-rocket')}Open full directory</a>`)}
    <div class="stack">
      <div class="stat-row client-stats">
        <div class="stat"><p class="stat__label">Hiring setup</p><p class="stat__value">${cl.doneCount}/${cl.totalCount}</p><p class="stat__meta">${pct}% ready to dispatch</p></div>
        <div class="stat"><p class="stat__label">Portals approved</p><p class="stat__value">${lp.counts.approved}</p><p class="stat__meta">${lp.counts.in_progress} in progress</p></div>
        <div class="stat"><p class="stat__label">Blocked</p><p class="stat__value">${lp.counts.blocked}</p></div>
        <div class="stat"><p class="stat__label">Business portals</p><p class="stat__value">${lp.ranked.length}</p><p class="stat__meta">${userState ? `Prioritized for ${esc(userState)}` : '<a href="#profile">Set company state</a>'}</p></div>
      </div>

      <section class="card stack" aria-labelledby="clp-ready-h">
        <div class="cluster cluster--between"><h3 class="card__title" id="clp-ready-h">${esc(cl.title)}</h3><span class="badge badge--accent">${cl.doneCount}/${cl.totalCount} complete</span></div>
        <div class="progress" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100" aria-label="Hiring readiness progress"><span class="progress__bar" style="--value:${pct}%"></span></div>
        <ul class="lp-checklist">
          ${cl.items.map((item) => `
            <li class="lp-checklist__item">
              <div class="stack stack--xs" style="min-width:0">
                <span class="text-sm fw-600">${item.done ? '✓ ' : ''}${esc(item.title)}</span>
                <span class="text-xs text-muted">${esc(item.detail)}</span>
              </div>
              ${item.done ? '<span class="badge badge--success">Done</span>' : `<a class="btn btn--secondary btn--sm" href="${esc(clientPortalHref(item.webHref))}">${esc(item.actionLabel)}</a>`}
            </li>
          `).join('')}
        </ul>
      </section>

      <section class="card stack" aria-labelledby="clp-started">
        <div class="cluster cluster--between"><h3 class="card__title" id="clp-started">Your vendor &amp; buyer portals</h3><a class="link-arrow text-sm" href="/launchpad.html?for=business">Browse all ${lp.ranked.length}</a></div>
        ${!launchpad.loaded ? loadingHtml('Loading…') : lp.started.length
          ? `<ul class="list-plain">${lp.started.map(({ source: s, p, status, regionMatch, matchReason }) => {
              const steps = s.onboarding?.steps || [];
              const done = p.stepsDone.filter((i) => i < steps.length).length;
              const sPct = steps.length ? Math.round((done / steps.length) * 100) : 0;
              return `<li class="stack stack--xs">
                <div class="cluster cluster--between">
                  <div class="cluster cluster--xs"><a class="fw-600" href="/launchpad.html?for=business#${encodeURIComponent(s.id)}">${esc(s.name)}</a>${regionMatch ? `<span class="badge badge--accent">${esc(matchReason)}</span>` : ''}</div>
                  <span class="badge badge--${LP_TONE[status] || 'neutral'}">${esc(LP_LABEL[status] || status)}</span>
                </div>
                <div class="progress" role="progressbar" aria-valuenow="${sPct}" aria-valuemin="0" aria-valuemax="100" aria-label="${esc(s.name)}"><span class="progress__bar" style="--value:${sPct}%"></span></div>
                <p class="progress-label text-xs text-muted"><span>${done}/${steps.length} steps</span></p>
              </li>`;
            }).join('')}</ul>`
          : '<p class="text-sm text-muted">You haven’t started a business portal checklist yet. Start SAM.gov, your state procurement portal, or Field Nation below.</p>'}
      </section>

      ${suggestions.length ? `<section class="card stack" aria-labelledby="clp-next">
        <h3 class="card__title" id="clp-next">Recommended for ${userState ? esc(userState) : 'your business'}</h3>
        <ul class="list-plain">${suggestions.map(({ source: s, regionMatch, matchReason }) => `<li class="row-card">
          <div class="row-card__main">
            <div class="cluster cluster--xs"><a class="fw-600" href="/launchpad.html?for=business#${encodeURIComponent(s.id)}">${esc(s.name)}</a>${regionMatch ? `<span class="badge badge--accent">${esc(matchReason)}</span>` : ''}</div>
            <span class="text-xs text-muted">${pluralize((s.onboarding?.steps || []).length, 'step')}${s.onboarding?.typicalApprovalTime ? ` · approval ${esc(s.onboarding.typicalApprovalTime)}` : ''}</span>
          </div>
          <a class="btn btn--secondary btn--sm" href="/launchpad.html?for=business#${encodeURIComponent(s.id)}">Start</a>
        </li>`).join('')}</ul>
      </section>` : ''}

      <div class="callout callout--info">${icon('i-phone')}<div class="callout__body">
        <p class="callout__title">Need managed dispatch backup?</p>
        <p>Call Leta Operations at <a href="tel:+14702526681">(470) 252-6681</a> or email <a href="mailto:support@leta.repair">support@leta.repair</a> and our 3-person ops team can help source technicians across GA, SC, NC, VA, MD, and DC.</p>
      </div></div>
    </div>`;
}

function safeLocal(url) {
  if (typeof url !== 'string') return null;
  if (url.startsWith('/') && !url.startsWith('//')) return url;
  return null;
}

/* ------------------------------------------------------------------ post wizard */

const WIZ_STEPS = ['Basics', 'Location & schedule', 'Pay & requirements', 'Preview'];

function emptyWizard() {
  return {
    step: 1,
    maxStep: 1,
    editingId: null,
    editingStatus: null,
    boost: false,
    result: null,
    d: {
      title: '',
      kind: 'gig',
      skills: [],
      description: '',
      workType: 'onsite',
      city: '',
      state: '',
      zip: '',
      startDate: '',
      endDate: '',
      durationLabel: '',
      estHours: '',
      payType: 'fixed',
      payMin: '',
      payMax: '',
      rangePeriod: 'hour',
      expiresAt: '',
      requirements: '',
    },
  };
}

function wizardFromJob(job) {
  const w = emptyWizard();
  const p = job.pay || {};
  let payType = 'none';
  if (p.min != null) {
    if (p.max != null) payType = 'range';
    else if (p.period === 'hour') payType = 'hourly';
    else if (p.period === 'day') payType = 'daily';
    else payType = 'fixed';
  }
  w.editingId = job.id;
  w.editingStatus = job.status;
  w.maxStep = 4;
  w.d = {
    title: job.title || '',
    kind: JOB_KINDS.includes(job.kind) ? job.kind : 'gig',
    skills: [...(job.skills || [])],
    description: job.description || job.summary || '',
    workType: job.workType || 'onsite',
    city: job.location?.city || '',
    state: job.location?.state || '',
    zip: job.location?.zip || '',
    startDate: dayValue(job.schedule?.startDate),
    endDate: dayValue(job.schedule?.endDate),
    durationLabel: job.schedule?.durationLabel || '',
    estHours: job.schedule?.estHours ?? '',
    payType,
    payMin: p.min ?? '',
    payMax: p.max ?? '',
    rangePeriod: p.period === 'job' ? 'job' : 'hour',
    expiresAt: dayValue(job.expiresAt),
    requirements: (job.requirements || []).join('\n'),
  };
  return w;
}

function wizardDraft() {
  const d = S.wiz.d;
  const period = { hourly: 'hour', fixed: 'job', daily: 'day', range: d.rangePeriod }[d.payType];
  const min = d.payMin === '' ? null : Number(d.payMin);
  const max = d.payType === 'range' && d.payMax !== '' ? Number(d.payMax) : null;
  const dayIso = (v, end = false) => (v ? new Date(`${v}T${end ? '23:59:59' : '09:00:00'}`).toISOString() : null);
  return {
    ...(S.wiz.editingId ? { id: S.wiz.editingId } : {}),
    title: d.title.trim(),
    description: d.description.trim(),
    kind: d.kind,
    workType: d.workType,
    skills: d.skills,
    location: { city: d.city.trim() || null, state: d.state || null, zip: d.zip.trim() || null, remote: d.workType === 'remote' },
    pay: d.payType !== 'none' && min != null && Number.isFinite(min) ? { min, max: Number.isFinite(max) ? max : null, period, currency: 'USD' } : undefined,
    payText: d.payType === 'none' ? 'Pay to be discussed' : undefined,
    schedule: { startDate: dayIso(d.startDate), endDate: dayIso(d.endDate, true), durationLabel: d.durationLabel.trim() || null, estHours: d.estHours === '' ? null : Number(d.estHours) },
    expiresAt: dayIso(d.expiresAt, true),
    requirements: d.requirements.split('\n').map((s) => s.replace(/^[-•*\s]+/, '').trim()).filter(Boolean).slice(0, 20),
    poster: { name: posterName(), type: 'client' },
  };
}

function previewJob() {
  const draft = wizardDraft();
  const job = createJob({ ...draft, sourceId: 'leta-client', sourceName: 'Leta', sourceCategory: 'leta', status: 'draft', applyMode: APPLY_MODES.LETA, visibility: 'public' });
  if (draft.pay === undefined) job.pay = { type: 'unknown', min: null, max: null, currency: 'USD', period: null };
  job.id = S.wiz.editingId || 'preview';
  return job;
}

/** Validate one step; returns { field: message } */
function stepErrors(step) {
  const d = S.wiz.d;
  const e = {};
  if (step === 1) {
    if (d.title.trim().length < 4) e.title = 'Give the job a title (at least 4 characters).';
    else if (d.title.trim().length > 160) e.title = 'Keep the title under 160 characters.';
    if (d.description.trim().length < 20) e.description = 'Describe the scope in at least a sentence or two (20+ characters).';
    if (!JOB_KINDS.includes(d.kind)) e.kind = 'Choose the type of work.';
  }
  if (step === 2) {
    if (d.workType !== 'remote') {
      if (!d.city.trim()) e.city = 'Enter the city where the work happens.';
      if (!d.state) e.state = 'Choose a state.';
    }
    if (d.zip && !/^\d{5}$/.test(d.zip.trim())) e.zip = 'Use a 5-digit ZIP.';
    if (d.startDate && d.endDate && d.endDate < d.startDate) e.endDate = 'The end date is before the start date.';
    if (d.estHours !== '' && (!(Number(d.estHours) > 0) || Number(d.estHours) > 2000)) e.estHours = 'Enter hours between 0.5 and 2000.';
  }
  if (step === 3) {
    if (d.payType !== 'none') {
      const min = Number(d.payMin);
      if (d.payMin === '' || !Number.isFinite(min) || min <= 0) e.payMin = 'Enter the pay amount.';
      else if (min > 10000000) e.payMin = 'That amount is too large.';
      if (d.payType === 'range') {
        const max = Number(d.payMax);
        if (d.payMax === '' || !Number.isFinite(max)) e.payMax = 'Enter the top of the range.';
        else if (max < min) e.payMax = 'The maximum must be at least the minimum.';
      }
    }
    if (d.expiresAt && d.expiresAt < isoDay(new Date())) e.expiresAt = 'Pick a date in the future.';
  }
  return e;
}

function field({ id, label, control, help = '', optional = false, full = false, error = '' }) {
  return `<div class="field${full ? ' field--full' : ''}${error ? ' is-invalid' : ''}" data-field="${esc(id)}">
    <label class="field__label" for="wz-${esc(id)}">${esc(label)}${optional ? ' <span class="field__optional">(optional)</span>' : ''}</label>
    ${control}
    ${help ? `<p class="field__help" id="wz-${esc(id)}-help">${esc(help)}</p>` : ''}
    <p class="field__error" id="wz-${esc(id)}-err">${esc(error)}</p>
  </div>`;
}

function ctl(id, attrs = '', extraDescribed = true) {
  return `id="wz-${id}" name="${id}" data-wz="${id}" aria-describedby="${extraDescribed ? `wz-${id}-help ` : ''}wz-${id}-err" ${attrs}`;
}

function renderPost(main) {
  if (isSuspended()) {
    main.innerHTML = suspendedBlockHtml(S.param ? 'Edit job' : 'Post a job', 'Posting');
    return;
  }
  if (S.param && (!S.wiz || S.wiz.editingId !== S.param)) {
    if (S.jobs === null) {
      main.innerHTML = `${pageHeader('Edit job')}${loadingHtml('Loading the job…')}`;
      return;
    }
    const job = S.jobs.find((j) => j.id === S.param);
    if (!job) {
      main.innerHTML = `${pageHeader('Edit job')}${emptyHtml({ iconName: 'i-alert', title: 'Job not found', text: 'It may have been deleted, or it belongs to another account.', actions: '<a class="btn btn--primary btn--sm" href="#jobs">Back to my jobs</a>' })}`;
      return;
    }
    if (!['draft', 'pending_review', 'rejected', 'open', 'closed'].includes(job.status)) {
      main.innerHTML = `${pageHeader('Edit job')}${callout('warning', 'i-info', 'This job can’t be edited', `It’s ${String(job.status).replace(/_/g, ' ')}. Post a new job instead.`)}`;
      return;
    }
    S.wiz = wizardFromJob(job);
  }
  if (!S.param && (!S.wiz || S.wiz.editingId)) S.wiz = emptyWizard();
  const w = S.wiz;
  const editing = Boolean(w.editingId);
  main.innerHTML = `
    ${pageHeader(editing ? 'Edit job' : 'Post a job', editing ? 'Changes to a live job go back through a quick review before they’re public.' : 'Four short steps. Leta reviews new posts before they go live — usually within one business day.', editing ? '<a class="btn btn--ghost btn--sm" href="#jobs">Cancel</a>' : '')}
    ${staffNotice()}
    <p class="text-sm text-soft mb-2" aria-live="polite">Step ${w.step} of ${WIZ_STEPS.length} · ${esc(WIZ_STEPS[w.step - 1])}</p>
    <ol class="wizard-steps client-wizard" aria-label="Steps">
      ${WIZ_STEPS.map((label, i) => {
        const n = i + 1;
        const current = n === w.step;
        const state = current ? 'active' : n < w.step ? 'done' : 'todo';
        const text = `${state === 'done' ? '<span class="visually-hidden">Completed: </span>' : ''}${esc(label)}`;
        return `<li data-state="${state}" ${current ? 'aria-current="step"' : ''}>${!current && n <= w.maxStep
          ? `<button type="button" data-act="wiz-go" data-step="${n}" aria-label="Step ${n}: ${esc(label)}${state === 'done' ? ' (completed)' : ''}">${text}</button>`
          : `<span>${text}</span>`}</li>`;
      }).join('')}
    </ol>
    <form class="card card--pad-lg form" data-form="wizard" novalidate>
      <div class="stack" data-wiz-body>${wizardStepHtml(w.step, {})}</div>
    </form>`;
}

function wizardStepHtml(step, errors) {
  const d = S.wiz.d;
  const w = S.wiz;
  if (step === 1) {
    return `<h3 class="h4">Basics</h3>
      <div class="form-grid">
        ${field({ id: 'title', label: 'Job title', full: true, help: 'Be specific: “Install 6 Wi-Fi access points at a medical office”.', error: errors.title, control: `<input class="input" type="text" maxlength="160" value="${esc(d.title)}" ${ctl('title', `required ${errors.title ? 'aria-invalid="true"' : ''}`)} />` })}
        ${field({ id: 'kind', label: 'Type of work', error: errors.kind, help: 'Work orders are short visits; contracts run weeks.', control: `<select class="select" ${ctl('kind')}>${JOB_KINDS.filter((k) => k !== 'bid' || d.kind === 'bid').map((k) => `<option value="${k}" ${d.kind === k ? 'selected' : ''}>${esc(JOB_KIND_LABELS[k])}</option>`).join('')}</select>` })}
        <fieldset class="field field--full fieldset">
          <legend>Skills needed <span class="field__optional">(pick any)</span></legend>
          <div class="chip-list" role="group" aria-label="Skills">
            ${SKILLS.map((s) => `<button type="button" class="chip chip--sm" data-act="wiz-skill" data-skill="${esc(s.id)}" aria-pressed="${d.skills.includes(s.id)}">${esc(s.label)}</button>`).join('')}
          </div>
        </fieldset>
        ${field({ id: 'description', label: 'Scope of work', full: true, help: 'What needs doing, equipment on site, who the tech meets, and how you define “done”.', error: errors.description, control: `<textarea class="textarea" rows="6" maxlength="12000" ${ctl('description', errors.description ? 'aria-invalid="true"' : '')}>${esc(d.description)}</textarea>` })}
      </div>
      ${wizardNav(1)}`;
  }
  if (step === 2) {
    const remote = d.workType === 'remote';
    return `<h3 class="h4">Location & schedule</h3>
      <div class="form-grid">
        <fieldset class="field field--full fieldset">
          <legend>Where is the work?</legend>
          <div class="check-group check-group--grid">
            ${[['onsite', 'On site'], ['hybrid', 'On site + remote'], ['remote', 'Fully remote']].map(([v, l]) => `<label class="check check--card"><input type="radio" name="workType" data-wz="workType" value="${v}" ${d.workType === v ? 'checked' : ''} /><span class="check__text">${esc(l)}</span></label>`).join('')}
          </div>
        </fieldset>
        ${field({ id: 'city', label: 'City', optional: remote, error: errors.city, control: `<input class="input" type="text" maxlength="80" autocomplete="address-level2" value="${esc(d.city)}" ${ctl('city', errors.city ? 'aria-invalid="true"' : '', false)} />` })}
        ${field({ id: 'state', label: 'State', optional: remote, error: errors.state, control: `<select class="select" ${ctl('state', errors.state ? 'aria-invalid="true"' : '', false)}><option value="">Choose…</option>${Object.entries(US_STATES).map(([code, name]) => `<option value="${code}" ${d.state === code ? 'selected' : ''}>${esc(name)}</option>`).join('')}</select>` })}
        ${field({ id: 'zip', label: 'ZIP', optional: true, help: 'Only the city and state are shown publicly.', error: errors.zip, control: `<input class="input" type="text" inputmode="numeric" maxlength="5" autocomplete="postal-code" value="${esc(d.zip)}" ${ctl('zip', errors.zip ? 'aria-invalid="true"' : '')} />` })}
        ${field({ id: 'estHours', label: 'Estimated hours on site', optional: true, help: 'Helps techs judge the pay.', error: errors.estHours, control: `<input class="input" type="number" min="0.5" step="0.5" max="2000" value="${esc(d.estHours)}" ${ctl('estHours', errors.estHours ? 'aria-invalid="true"' : '')} />` })}
        ${field({ id: 'startDate', label: 'Start date', optional: true, control: `<input class="input" type="date" value="${esc(d.startDate)}" ${ctl('startDate', '', false)} />` })}
        ${field({ id: 'endDate', label: 'End date', optional: true, error: errors.endDate, control: `<input class="input" type="date" value="${esc(d.endDate)}" ${ctl('endDate', errors.endDate ? 'aria-invalid="true"' : '', false)} />` })}
        ${field({ id: 'durationLabel', label: 'Duration or timing', optional: true, full: true, help: 'For example “Same day”, “2 days”, “3 months, renewable”.', control: `<input class="input" type="text" maxlength="80" value="${esc(d.durationLabel)}" ${ctl('durationLabel')} />` })}
      </div>
      ${wizardNav(2)}`;
  }
  if (step === 3) {
    const showAmount = d.payType !== 'none';
    const unit = { hourly: '/hr', fixed: 'total', daily: '/day', range: d.rangePeriod === 'job' ? 'total' : '/hr' }[d.payType] || '';
    return `<h3 class="h4">Pay & requirements</h3>
      <div class="form-grid">
        <fieldset class="field field--full fieldset">
          <legend>How do you pay?</legend>
          <div class="check-group check-group--grid">
            ${[['fixed', 'Fixed price'], ['hourly', 'Hourly'], ['daily', 'Day rate'], ['range', 'Range'], ['none', 'Discuss with tech']].map(([v, l]) => `<label class="check check--card"><input type="radio" name="payType" data-wz="payType" value="${v}" ${d.payType === v ? 'checked' : ''} /><span class="check__text">${esc(l)}</span></label>`).join('')}
          </div>
        </fieldset>
        ${showAmount ? field({ id: 'payMin', label: d.payType === 'range' ? 'From' : 'Amount', error: errors.payMin, control: `<div class="input-group"><span class="input-group__addon">$</span><input class="input" type="number" inputmode="decimal" min="1" step="1" value="${esc(d.payMin)}" ${ctl('payMin', errors.payMin ? 'aria-invalid="true"' : '', false)} /><span class="input-group__addon">${esc(unit)}</span></div>` }) : ''}
        ${d.payType === 'range' ? field({ id: 'payMax', label: 'To', error: errors.payMax, control: `<div class="input-group"><span class="input-group__addon">$</span><input class="input" type="number" inputmode="decimal" min="1" step="1" value="${esc(d.payMax)}" ${ctl('payMax', errors.payMax ? 'aria-invalid="true"' : '', false)} /><span class="input-group__addon">${esc(unit)}</span></div>` })
          + field({ id: 'rangePeriod', label: 'Range is', control: `<select class="select" ${ctl('rangePeriod', '', false)}><option value="hour" ${d.rangePeriod === 'hour' ? 'selected' : ''}>Per hour</option><option value="job" ${d.rangePeriod === 'job' ? 'selected' : ''}>For the whole job</option></select>` }) : ''}
        ${!showAmount ? `<p class="field--full text-sm text-muted">Posts with a clear rate get noticeably more applicants. You can still agree the final rate with each tech.</p>` : ''}
        ${field({ id: 'expiresAt', label: 'Stop accepting applications on', optional: true, error: errors.expiresAt, help: 'Leave blank to keep it open until you close it.', control: `<input class="input" type="date" min="${isoDay(new Date())}" value="${esc(d.expiresAt)}" ${ctl('expiresAt', errors.expiresAt ? 'aria-invalid="true"' : '')} />` })}
        ${field({ id: 'requirements', label: 'Requirements', optional: true, full: true, help: 'One per line — certifications, tools, background check, dress code…', control: `<textarea class="textarea" rows="5" maxlength="3000" placeholder="Background check within 12 months&#10;Own ladder and hand tools" ${ctl('requirements')}>${esc(d.requirements)}</textarea>` })}
      </div>
      ${wizardNav(3)}`;
  }
  // step 4: preview
  const job = previewJob();
  const { ok, errors: vErrors } = validateJob(job);
  const editingLive = w.editingStatus && ['open', 'pending_review'].includes(w.editingStatus);
  const boostable = !isStaffViewer();
  const result = w.result;
  return `<h3 class="h4">Preview</h3>
    <p class="text-sm text-soft">This is how your job appears on the Leta board. Applicants apply inside Leta and show up in your portal.</p>
    <div style="max-width:36rem">${jobCardHtml(job, { preview: true })}</div>
    ${job.requirements.length ? `<div class="stack stack--xs"><p class="fw-600 text-sm">Requirements</p><ul class="list-check text-sm">${job.requirements.map((r) => `<li>${esc(r)}</li>`).join('')}</ul></div>` : ''}
    ${!ok ? callout('danger', 'i-alert', 'Fix these before saving', vErrors.join(' · ')) : ''}
    ${result?.error ? callout('warning', 'i-info', 'Saved with a note', result.error) : ''}
    ${result?.limit ? upsellBusinessHtml() : ''}
    ${boostable ? `<label class="check check--card"><input type="checkbox" data-wz="boost" ${w.boost ? 'checked' : ''} />
      <span class="check__text"><strong>Boost this job — ${esc(formatPrice(PLANS.client_boost))}</strong><span class="check__hint">Featured at the top of the board and in matching alerts for ${PLANS.client_boost.boostDays} days, counted from when the job is approved. You’ll pay on the next screen after submitting.</span></span></label>` : ''}
    <div class="form-actions">
      <button type="button" class="btn btn--ghost" data-act="wiz-back">Back</button>
      <span class="toolbar__spacer"></span>
      <button type="button" class="btn btn--secondary" data-act="wiz-save" data-publish="false" ${ok ? '' : 'disabled'}>${editingLive ? 'Unpublish & save as draft' : 'Save draft'}</button>
      <button type="button" class="btn btn--primary" data-act="wiz-save" data-publish="true" ${ok ? '' : 'disabled'}>${editingLive ? 'Save & resubmit' : 'Submit for review'}</button>
    </div>`;
}

function wizardNav(step) {
  return `<div class="form-actions mt-4">
    ${step > 1 ? '<button type="button" class="btn btn--ghost" data-act="wiz-back">Back</button>' : '<a class="btn btn--ghost" href="#overview">Cancel</a>'}
    <span class="toolbar__spacer"></span>
    <button type="submit" class="btn btn--primary">${step === 3 ? 'Preview' : 'Next'}${icon('i-arrow-right')}</button>
  </div>`;
}

function wizardGo(step, { validate = true } = {}) {
  const w = S.wiz;
  if (validate && step > w.step) {
    for (let s = w.step; s < step; s += 1) {
      const errs = stepErrors(s);
      if (Object.keys(errs).length) {
        w.step = s;
        renderPost(S.shell.main);
        const body = $('[data-wiz-body]', S.shell.main);
        body.innerHTML = wizardStepHtml(s, errs);
        const first = body.querySelector('[aria-invalid="true"]');
        first?.focus();
        toast('Check the highlighted fields.', { type: 'warning', timeout: 3500 });
        return;
      }
    }
  }
  w.step = Math.min(4, Math.max(1, step));
  w.maxStep = Math.max(w.maxStep || 1, w.step);
  w.result = null;
  renderPost(S.shell.main);
  $('[data-wiz-body] h3', S.shell.main)?.setAttribute('tabindex', '-1');
  $('[data-wiz-body] h3', S.shell.main)?.focus();
}

async function wizardSave(btn, publish) {
  if (isSuspended()) return void render();
  const w = S.wiz;
  const draft = wizardDraft();
  const payload = toPayload({ ...previewJob(), ...draft, pay: draft.pay, id: w.editingId || undefined }, { includeId: Boolean(w.editingId) });
  if (draft.pay === undefined) {
    delete payload.pay;
    payload.payText = 'Pay to be discussed';
  }
  for (const b of $$('[data-act="wiz-save"]', S.shell.main)) b.disabled = true;
  setBusy(btn, true);
  try {
    const res = await call('clientSaveJobs', { jobs: [payload], publish });
    const saved = res?.saved?.[0];
    const err = res?.errors?.[0];
    if (!saved) {
      throw Object.assign(new Error(err?.message || 'The job couldn’t be saved.'), { code: 'invalid-argument' });
    }
    const limitHit = Boolean(err && /draft/i.test(err.message) && publish);
    if (limitHit) {
      w.editingId = saved.id;
      w.editingStatus = saved.status;
      w.result = { error: err.message, limit: true };
      renderPost(S.shell.main);
      return;
    }
    toast(saved.status === 'draft' ? 'Draft saved.' : saved.status === 'open' ? 'Your job is live.' : 'Submitted for review — we’ll notify you when it’s live.', { type: 'success' });
    const wantsBoost = w.boost && ['open', 'pending_review'].includes(saved.status);
    S.wiz = null;
    if (wantsBoost) {
      await checkout('client_boost', null, { jobId: saved.id });
      S.router.go('jobs');
      return;
    }
    S.jobFilter = 'all';
    S.router.go('jobs');
  } catch (err) {
    toastError(err);
    for (const b of $$('[data-act="wiz-save"]', S.shell.main)) b.disabled = false;
    setBusy(btn, false);
  }
}

/* ------------------------------------------------------------------ import */

function emptyImport() {
  return { tab: 'paste', paste: '', csv: null, json: null, url: '', drafts: [], notes: [], result: null, urlBusy: false, seq: 0 };
}

function importLimit() {
  return limitFor(ent(), 'importRowsPerBatch');
}

function renderImport(main) {
  if (isSuspended()) {
    main.innerHTML = suspendedBlockHtml('Import jobs', 'Importing');
    return;
  }
  if (!S.imp) S.imp = emptyImport();
  const imp = S.imp;
  const tabs = [['paste', 'Paste text', 'i-clipboard'], ['csv', 'CSV file', 'i-file'], ['json', 'JSON', 'i-file']];
  if (APP_CONFIG.aggregatorApiUrl) tabs.push(['url', 'From a link', 'i-link']);
  if (!tabs.some(([id]) => id === imp.tab)) imp.tab = 'paste';
  main.innerHTML = `
    ${pageHeader('Import jobs', 'Recreate work orders you already have on another platform. Files are read in your browser — nothing is uploaded until you save.', `<span class="badge badge--neutral">Up to ${esc(limitLabel(importLimit()))} jobs per import</span>`)}
    ${staffNotice()}
    <div class="stack">
      <div class="tabs">
        <div class="tabs__list" role="tablist" aria-label="Import source">
          ${tabs.map(([id, label, ic]) => `<button type="button" class="tabs__tab" role="tab" id="imp-tab-${id}" data-tab="${id}" aria-controls="imp-panel-${id}" aria-selected="${imp.tab === id}" ${imp.tab === id ? '' : 'tabindex="-1"'}>${icon(ic)}${esc(label)}</button>`).join('')}
        </div>
        ${tabs.map(([id]) => `<div class="tabs__panel" role="tabpanel" id="imp-panel-${id}" aria-labelledby="imp-tab-${id}" tabindex="0" ${imp.tab === id ? '' : 'hidden'}>${importPanelHtml(id)}</div>`).join('')}
      </div>
      <section class="stack client-drafts" data-drafts aria-labelledby="drafts-title">${draftsHtml()}</section>
    </div>`;
  initTabs(main.querySelector('.tabs'), {
    onChange: (id) => {
      imp.tab = id;
    },
  });
}

function importPanelHtml(id) {
  const imp = S.imp;
  if (id === 'paste') {
    return `<form class="form" data-form="paste">
      ${imp.pasteNotice ? imp.pasteNotice : ''}
      <div class="field">
        <label class="field__label" for="imp-paste">Paste one work order</label>
        <textarea class="textarea" id="imp-paste" rows="8" maxlength="12000" data-imp="paste" aria-describedby="imp-paste-help" placeholder="Replace 2 POS terminals&#10;$180 flat, about 2 hours&#10;Lynchburg, VA 24502&#10;Background check required">${esc(imp.paste)}</textarea>
        <p class="field__help" id="imp-paste-help">Copy the text of a work order from any platform (including ones Leta can’t open, like Field Nation or WorkMarket). We pull out the title, pay, hours, location and requirements for you to review.</p>
      </div>
      <div class="form-actions"><button type="submit" class="btn btn--primary">${icon('i-plus')}Create draft</button></div>
    </form>`;
  }
  if (id === 'csv') {
    const csv = imp.csv;
    return `<div class="stack">
      <label class="dropzone" data-dropzone>
        <input class="dropzone__input" type="file" accept=".csv,.tsv,.txt,text/csv" data-imp-file="csv" />
        <svg class="icon icon--xl dropzone__icon" aria-hidden="true"><use href="/assets/img/icons.svg#i-upload" /></svg>
        <span class="dropzone__title">Drop a CSV export here</span>
        <span class="dropzone__hint">or click to browse · Field Nation, WorkMarket, ServiceChannel or any spreadsheet · max 2 MB</span>
        <span class="dropzone__files" data-dropzone-files>${csv ? esc(csv.fileName) : ''}</span>
      </label>
      ${csv ? mappingHtml() : '<p class="text-sm text-muted">The first row must be column headers. We match common header names automatically and you can fix the mapping below.</p>'}
    </div>`;
  }
  if (id === 'json') {
    return `<div class="stack">
      <label class="dropzone" data-dropzone>
        <input class="dropzone__input" type="file" accept=".json,application/json,application/ld+json" data-imp-file="json" />
        <svg class="icon icon--xl dropzone__icon" aria-hidden="true"><use href="/assets/img/icons.svg#i-upload" /></svg>
        <span class="dropzone__title">Drop a JSON file here</span>
        <span class="dropzone__hint">An array of jobs, { "jobs": [...] }, or schema.org JobPosting (JSON-LD) · max 2 MB</span>
        <span class="dropzone__files" data-dropzone-files>${imp.json ? esc(imp.json.fileName) : ''}</span>
      </label>
      ${imp.json?.errors?.length ? callout('warning', 'i-alert', 'Some records were skipped', imp.json.errors.slice(0, 5).map((e) => e.message).join(' · ')) : ''}
    </div>`;
  }
  // url
  return `<form class="form" data-form="url">
    <div class="field">
      <label class="field__label" for="imp-url">Public job page link</label>
      <div class="input-group"><span class="input-group__icon">${icon('i-link')}</span><input class="input" id="imp-url" type="url" inputmode="url" placeholder="https://careers.example.com/jobs/123" value="${esc(imp.url)}" data-imp="url" aria-describedby="imp-url-help" /></div>
      <p class="field__help" id="imp-url-help">We read public pages only (for example your own careers page). For login-only platforms, paste the work order text instead.</p>
    </div>
    <div class="form-actions"><button type="submit" class="btn btn--primary" ${imp.urlBusy ? 'aria-busy="true" disabled' : ''}>${icon('i-download')}Fetch job</button></div>
  </form>`;
}

function mappingHtml() {
  const csv = S.imp.csv;
  const sample = csv.rows[0] || [];
  const options = (field) => `<option value="">— Not in my file —</option>${csv.headers.map((h, i) => `<option value="${i}" ${csv.mapping[field] === i ? 'selected' : ''}>${esc(h || `Column ${i + 1}`)}</option>`).join('')}`;
  const fields = Object.keys(FIELD_ALIASES);
  const matched = fields.filter((f) => csv.mapping[f] != null).length;
  const usedCols = new Set(Object.values(csv.mapping));
  const unused = csv.headers.map((h, i) => (usedCols.has(i) ? null : h || `Column ${i + 1}`)).filter(Boolean);
  return `<details class="stack stack--sm client-map" data-map-details ${csv.mapOpen ? 'open' : ''}>
    <summary class="cluster cluster--between"><span class="h4 fw-700">Match your columns</span><span class="text-sm text-muted">${esc(`${matched} of ${fields.length} fields matched`)} · ${esc(pluralize(csv.rows.length, 'row'))}</span></summary>
    ${csv.mapping.title == null ? callout('warning', 'i-alert', 'Choose the column with the job title', 'Rows without a title are skipped.') : ''}
    <div class="table-wrap"><table class="table table--stack map-table">
      <thead><tr><th scope="col">Leta field</th><th scope="col">Column in your file</th><th scope="col">First row</th></tr></thead>
      <tbody>${Object.keys(FIELD_ALIASES).map((f) => {
        const idx = csv.mapping[f];
        const val = idx != null ? sample[idx] : '';
        return `<tr><th scope="row" data-label="Leta field">${esc(FIELD_LABELS[f] || f)}${f === 'title' ? ' <span class="field__required" aria-hidden="true">*</span>' : ''}</th>
          <td data-label="Column"><label class="visually-hidden" for="map-${f}">Column for ${esc(FIELD_LABELS[f] || f)}</label><select class="select select--sm" id="map-${f}" data-map="${f}">${options(f)}</select></td>
          <td data-label="First row" class="text-sm text-soft break-anywhere" data-sample="${f}">${val ? esc(truncate(val, 80)) : '<span class="text-muted">—</span>'}</td></tr>`;
      }).join('')}</tbody>
    </table></div>
    ${csv.mapping.company != null ? `<p class="text-xs text-soft">${icon('i-info', 'icon--sm')} The “${esc(csv.headers[csv.mapping.company] || 'company')}” column is shown publicly as the poster of each job. Choose “Not in my file” to post under ${esc(posterName() || 'your company name')} instead.</p>` : ''}
    ${unused.length ? `<p class="text-xs text-muted">Not used: ${esc(unused.join(', '))}</p>` : ''}
  </details>`;
}

function addDrafts(drafts, origin, { replaceOrigin = false } = {}) {
  const imp = S.imp;
  if (replaceOrigin) imp.drafts = imp.drafts.filter((d) => d.origin !== origin);
  const existing = new Set(imp.drafts.map((d) => d.job.id));
  let added = 0;
  for (const job of drafts) {
    if (existing.has(job.id)) continue;
    existing.add(job.id);
    job.clientId = S.uid;
    if (!job.poster?.name && posterName()) job.poster = { ...(job.poster || {}), name: posterName(), type: 'client' };
    imp.drafts.push({ key: `d${(imp.seq += 1)}`, job, include: true, origin });
    added += 1;
  }
  imp.result = null;
  return added;
}

function draftsHtml() {
  const imp = S.imp;
  const rows = imp.drafts;
  const limit = importLimit();
  const selected = rows.filter((r) => r.include);
  const valid = selected.filter((r) => validateJob(r.job).ok);
  const over = valid.length > limit;
  const result = imp.result;
  const head = `<div class="cluster cluster--between"><h3 class="h4" id="drafts-title">Drafts to review${rows.length ? ` <span class="badge badge--neutral">${rows.length}</span>` : ''}</h3>
    ${rows.length ? '<button type="button" class="btn btn--ghost btn--sm" data-act="imp-clear">Clear all</button>' : ''}</div>`;
  const resultHtml = result ? `${callout(result.errors.length ? 'warning' : 'success', result.errors.length ? 'i-info' : 'i-check-circle', result.title, result.body)}
    ${result.errors.length ? `<ul class="text-sm stack stack--xs">${result.errors.slice(0, 10).map((e) => `<li><strong>${esc(e.title)}</strong>: ${esc(e.message)}</li>`).join('')}</ul>` : ''}
    ${result.limit ? upsellBusinessHtml() : ''}
    ${result.saved ? '<div><a class="btn btn--secondary btn--sm" href="#jobs">Go to my jobs</a></div>' : ''}` : '';
  if (!rows.length) {
    return `${head}${resultHtml}${result ? '' : '<p class="text-sm text-muted">Drafts you create from text, files or links appear here so you can check them before saving.</p>'}`;
  }
  return `${head}${resultHtml}
    <div class="table-wrap"><table class="table table--stack drafts-table">
      <thead><tr><th scope="col"><span class="visually-hidden">Include</span></th><th scope="col" data-col="title">Title</th><th scope="col" data-col="loc">Location</th><th scope="col" data-col="pay">Pay</th><th scope="col" data-col="kind">Type</th><th scope="col" data-col="start">Starts</th><th scope="col" data-col="check">Check</th><th scope="col"><span class="visually-hidden">Remove</span></th></tr></thead>
      <tbody>${rows.map((r) => draftRowHtml(r)).join('')}</tbody>
    </table></div>
    ${over ? callout('warning', 'i-info', `Your plan imports up to ${limitLabel(limit)} jobs at a time`, `Only the first ${limit} selected jobs will be saved in this batch — save again for the rest${isBusiness() ? '' : ', or upgrade to Business to import up to 500 at once'}.`) : ''}
    <div class="form-actions">
      <p class="text-sm text-soft" data-imp-summary>${esc(`${valid.length} of ${rows.length} ready`)}${selected.length !== valid.length ? ` · ${esc(pluralize(selected.length - valid.length, 'needs', 'need'))} fixes` : ''}</p>
      <span class="toolbar__spacer"></span>
      <button type="button" class="btn btn--secondary" data-act="imp-save" data-publish="false" ${valid.length ? '' : 'disabled'}>Save as drafts</button>
      <button type="button" class="btn btn--primary" data-act="imp-save" data-publish="true" ${valid.length ? '' : 'disabled'}>Submit for review</button>
    </div>`;
}

function draftRowHtml(r) {
  const j = r.job;
  const v = validateJob(j);
  const id = r.key;
  const period = j.pay?.period || 'job';
  return `<tr data-row="${id}">
    <td data-label="Include"><label class="check"><input type="checkbox" data-row-field="include" ${r.include ? 'checked' : ''} /><span class="visually-hidden">Include ${esc(j.title)}</span></label></td>
    <td data-label="Title"><label class="visually-hidden" for="${id}-title">Title</label><input class="input input--sm" id="${id}-title" maxlength="160" value="${esc(j.title)}" data-row-field="title" ${!j.title || j.title.length < 4 ? 'aria-invalid="true"' : ''} />
      ${rowMeta(j)}</td>
    <td data-label="Location"><div class="client-pair"><label class="visually-hidden" for="${id}-city">City</label><input class="input input--sm" id="${id}-city" maxlength="80" placeholder="City" value="${esc(j.location?.city || '')}" data-row-field="city" />
      <label class="visually-hidden" for="${id}-state">State</label><select class="select select--sm client-pair__fixed" id="${id}-state" data-row-field="state"><option value="">—</option>${Object.keys(US_STATES).map((c) => `<option ${j.location?.state === c ? 'selected' : ''}>${c}</option>`).join('')}</select></div></td>
    <td data-label="Pay"><div class="client-pair"><label class="visually-hidden" for="${id}-pay">Pay amount</label><input class="input input--sm" id="${id}-pay" type="number" min="0" step="1" placeholder="$" value="${j.pay?.min ?? ''}" data-row-field="payMin" />
      <label class="visually-hidden" for="${id}-period">Pay period</label><select class="select select--sm client-pair__fixed" id="${id}-period" data-row-field="payPeriod">${[['hour', '/hr'], ['job', 'flat'], ['day', '/day']].map(([p, l]) => `<option value="${p}" ${period === p ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
      ${j.pay?.max != null ? `<span class="text-xs text-muted">up to $${esc(j.pay.max)}</span>` : ''}</td>
    <td data-label="Type"><label class="visually-hidden" for="${id}-kind">Type</label><select class="select select--sm" id="${id}-kind" data-row-field="kind">${JOB_KINDS.map((k) => `<option value="${k}" ${j.kind === k ? 'selected' : ''}>${esc(JOB_KIND_LABELS[k])}</option>`).join('')}</select></td>
    <td data-label="Starts"><label class="visually-hidden" for="${id}-start">Start date</label><input class="input input--sm" id="${id}-start" type="date" value="${esc(dayValue(j.schedule?.startDate))}" data-row-field="startDate" /></td>
    <td data-label="Check" data-row-check>${rowCheckHtml(v)}</td>
    <td data-label=""><button type="button" class="btn btn--ghost btn--icon btn--sm" data-act="imp-remove" aria-label="Remove ${esc(j.title || 'draft')}">${icon('i-x')}</button></td>
  </tr>`;
}

function rowMeta(j) {
  const bits = [];
  if (j.import?.originalExternalId) bits.push(`Ref ${j.import.originalExternalId}`);
  if (j.poster?.name && j.poster.name !== posterName()) bits.push(`Posted as ${j.poster.name}`);
  return bits.length ? `<span class="text-xs text-muted">${esc(bits.join(' · '))}</span>` : '';
}

function rowCheckHtml(v) {
  return v.ok ? '<span class="badge badge--success">Ready</span>' : `<span class="badge badge--danger" title="${esc(v.errors.join('; '))}">Fix</span><span class="text-xs text-danger">${esc(v.errors[0])}</span>`;
}

function updateDraftRow(row, fieldName, value) {
  const r = S.imp.drafts.find((d) => d.key === row.dataset.row);
  if (!r) return;
  const j = r.job;
  switch (fieldName) {
    case 'include':
      r.include = value;
      break;
    case 'title':
      j.title = String(value).trim().slice(0, 160);
      break;
    case 'city':
      j.location = { ...j.location, city: String(value).trim() || null };
      break;
    case 'state':
      j.location = { ...j.location, state: value || null };
      break;
    case 'kind':
      j.kind = value;
      break;
    case 'startDate':
      j.schedule = { ...j.schedule, startDate: value ? new Date(`${value}T09:00:00`).toISOString() : null };
      break;
    case 'payMin':
    case 'payPeriod': {
      const min = fieldName === 'payMin' ? (value === '' ? null : Number(value)) : j.pay?.min ?? null;
      const period = fieldName === 'payPeriod' ? value : j.pay?.period || 'job';
      if (min == null || !Number.isFinite(min)) j.pay = { type: 'unknown', min: null, max: null, currency: 'USD', period: null };
      else {
        const max = j.pay?.max != null && j.pay.max > min ? j.pay.max : null;
        j.pay = { type: max != null ? 'range' : period === 'hour' ? 'hourly' : 'fixed', min, max, currency: 'USD', period };
      }
      break;
    }
    default:
      break;
  }
  const check = row.querySelector('[data-row-check]');
  if (check) check.innerHTML = rowCheckHtml(validateJob(j));
  const titleInput = row.querySelector('[data-row-field="title"]');
  if (titleInput) titleInput.toggleAttribute('aria-invalid', !j.title || j.title.length < 4);
  refreshDraftFooter();
}

function refreshDraftFooter() {
  const imp = S.imp;
  const selected = imp.drafts.filter((r) => r.include);
  const valid = selected.filter((r) => validateJob(r.job).ok);
  const sum = $('[data-imp-summary]', S.shell.main);
  if (sum) sum.textContent = `${valid.length} of ${imp.drafts.length} ready${selected.length !== valid.length ? ` · ${selected.length - valid.length} need fixes` : ''}`;
  for (const b of $$('[data-act="imp-save"]', S.shell.main)) b.disabled = !valid.length;
}

function rerenderDrafts() {
  const box = $('[data-drafts]', S.shell.main);
  if (box) box.innerHTML = draftsHtml();
}

function rerenderPanel(id) {
  const panel = $(`#imp-panel-${id}`, S.shell.main);
  if (panel) panel.innerHTML = importPanelHtml(id);
}

async function readFile(input) {
  const file = input.files?.[0];
  if (!file) return null;
  if (file.size > 2_000_000) {
    toast('That file is larger than 2 MB. Split it into smaller files.', { type: 'warning' });
    input.value = '';
    return null;
  }
  return { name: file.name, text: await file.text() };
}

async function onCsvFile(input) {
  const f = await readFile(input);
  if (!f) return;
  const rows = parseCsv(f.text);
  if (rows.length < 2) {
    toast('We need a header row and at least one job row.', { type: 'warning' });
    return;
  }
  const [headers, ...body] = rows;
  const { mapping } = autoMapHeaders(headers);
  // Phones: keep the long mapping list folded once the title column is found.
  const mapOpen = mapping.title == null || window.matchMedia('(min-width: 768px)').matches;
  S.imp.csv = { fileName: f.name, text: f.text, headers, rows: body, mapping, mapOpen };
  applyCsvMapping();
  rerenderPanel('csv');
}

function applyCsvMapping() {
  const csv = S.imp.csv;
  const res = importCsv(csv.text, { mapping: csv.mapping, clientId: S.uid, sourceLabel: `CSV: ${csv.fileName}` });
  const n = addDrafts(res.drafts, 'csv', { replaceOrigin: true });
  csv.errors = res.errors;
  rerenderDrafts();
  const skipped = res.errors.filter((e) => e.row).length;
  return { n, skipped };
}

async function onJsonFile(input) {
  const f = await readFile(input);
  if (!f) return;
  const res = importJson(f.text, { clientId: S.uid, sourceLabel: `JSON: ${f.name}` });
  S.imp.json = { fileName: f.name, errors: res.errors };
  const n = addDrafts(res.drafts, 'json');
  rerenderPanel('json');
  rerenderDrafts();
  if (n) toast(`${pluralize(n, 'draft')} added from ${f.name}.`, { type: 'success' });
  else if (!res.errors.length) toast('No new jobs found in that file.', { type: 'warning' });
}

function onPaste(form) {
  const text = S.imp.paste.trim();
  if (text.length < 10) {
    toast('Paste the text of a work order first.', { type: 'warning' });
    form.querySelector('textarea')?.focus();
    return;
  }
  const res = importText(text, { clientId: S.uid });
  if (!res.drafts.length) {
    toast(res.errors[0]?.message || 'We couldn’t read a job from that text.', { type: 'warning' });
    return;
  }
  const added = addDrafts(res.drafts, 'paste');
  S.imp.paste = '';
  S.imp.pasteNotice = '';
  rerenderPanel('paste');
  rerenderDrafts();
  const missing = res.parsed?.missing || [];
  toast(added ? `Draft created${missing.length ? ` — add the ${missing.filter((m) => m !== 'distance').join(' and ') || 'details'} below` : ''}.` : 'That job is already in your drafts.', { type: added ? 'success' : 'info' });
}

async function onUrl(form) {
  const imp = S.imp;
  const url = safeUrl(imp.url.trim());
  if (!url) {
    toast('Enter a full link starting with https://', { type: 'warning' });
    return;
  }
  const switchToPaste = (message) => {
    const src = sourceForUrl(url);
    imp.pasteNotice = callout('info', 'i-lock', `${src?.name || 'That platform'} requires a login`, message || 'Leta never signs in to other platforms for you. Open the work order, copy its text and paste it here instead.');
    imp.tab = 'paste';
    renderImport(S.shell.main);
    $('#imp-paste', S.shell.main)?.focus();
  };
  if (isLoginWalledUrl(url)) {
    switchToPaste();
    return;
  }
  const btn = form.querySelector('button[type="submit"]');
  setBusy(btn, true);
  try {
    const fb = S.fb || (await getFirebase());
    const token = await fb.auth.currentUser.getIdToken();
    const resp = await fetch(`${APP_CONFIG.aggregatorApiUrl.replace(/\/$/, '')}/v1/import/url`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ url }),
    });
    let body = null;
    try {
      body = await resp.json();
    } catch {
      body = null;
    }
    if (resp.status === 422 && body?.code === 'login_walled') {
      switchToPaste(body.message);
      return;
    }
    if (!resp.ok) throw Object.assign(new Error(body?.message || `The link couldn’t be imported (error ${resp.status}).`), { code: 'invalid-argument' });
    const drafts = (Array.isArray(body?.drafts) ? body.drafts : []).map((d) => {
      const job = createJob({ ...d, sourceId: 'leta-client', sourceName: 'Leta', status: 'draft', applyMode: APPLY_MODES.LETA, externalUrl: null });
      job.import = { label: 'Link import', originalExternalId: d.externalId || null, originalUrl: url };
      return job;
    });
    const n = addDrafts(drafts, 'url');
    imp.url = '';
    rerenderPanel('url');
    rerenderDrafts();
    if (body?.warnings?.length) toast(body.warnings.slice(0, 2).join(' '), { type: 'warning', timeout: 8000 });
    toast(n ? `${pluralize(n, 'draft')} added from the link.` : 'No job found on that page.', { type: n ? 'success' : 'warning' });
  } catch (err) {
    toastError(err);
  } finally {
    if (btn.isConnected) setBusy(btn, false);
  }
}

async function importSave(btn, publish) {
  if (isSuspended()) return void render();
  const imp = S.imp;
  const limit = importLimit();
  const ready = imp.drafts.filter((r) => r.include && validateJob(r.job).ok).slice(0, limit === Infinity ? 500 : limit);
  if (!ready.length) return;
  if (publish) {
    const activeLimit = limitFor(ent(), 'clientActiveJobs');
    const activeNow = (S.jobs || []).filter((j) => ACTIVE.includes(j.status)).length;
    if (activeLimit !== Infinity && activeNow + ready.length > activeLimit) {
      const ok = await confirmDialog({
        title: 'Some jobs will stay as drafts',
        message: `Your plan allows ${activeLimit} active job${activeLimit === 1 ? '' : 's'} (you have ${activeNow}). Jobs over the limit are saved as drafts you can publish later. Continue?`,
        confirmLabel: 'Continue',
      });
      if (!ok) return;
    }
  }
  for (const b of $$('[data-act="imp-save"]', S.shell.main)) b.disabled = true;
  setBusy(btn, true, publish ? 'Submitting…' : 'Saving…');
  try {
    const res = await call('clientSaveJobs', { jobs: ready.map((r) => toPayload(r.job)), publish });
    const saved = res?.saved || [];
    const errors = res?.errors || [];
    const savedKeys = new Set(saved.map((s) => ready[s.index]?.key).filter(Boolean));
    // Rows that were saved (even as drafts with a limit note) leave the table.
    imp.drafts = imp.drafts.filter((r) => !savedKeys.has(r.key));
    const counts = saved.reduce((acc, s) => ({ ...acc, [s.status]: (acc[s.status] || 0) + 1 }), {});
    const parts = [];
    if (counts.pending_review) parts.push(`${counts.pending_review} submitted for review`);
    if (counts.open) parts.push(`${counts.open} live`);
    if (counts.draft) parts.push(`${counts.draft} saved as draft${counts.draft === 1 ? '' : 's'}`);
    const limitHit = errors.some((e) => /active job|upgrade to business/i.test(e.message));
    imp.result = {
      saved: saved.length,
      title: saved.length ? `Saved ${pluralize(saved.length, 'job')}` : 'Nothing was saved',
      body: parts.join(' · ') || 'Check the notes below and try again.',
      errors: errors.map((e) => ({ title: ready[e.index]?.job.title || `Row ${e.index + 1}`, message: e.message })),
      limit: limitHit && !isBusiness(),
    };
    // Unsaved error rows stay in the table, flagged.
    rerenderDrafts();
    $('[data-drafts]', S.shell.main)?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    if (saved.length) toast(imp.result.title, { type: 'success' });
  } catch (err) {
    if (String(err?.code || '').includes('resource-exhausted')) {
      imp.result = { saved: 0, title: 'Too many jobs in one batch', body: friendlyError(err), errors: [], limit: !isBusiness() };
      rerenderDrafts();
    } else toastError(err);
  } finally {
    if (btn.isConnected) setBusy(btn, false);
    refreshDraftFooter();
  }
}

/* ------------------------------------------------------------------ my jobs */

function jobActionsHtml(j) {
  const a = [];
  const btn = (act, label, tone = 'ghost') => `<button type="button" class="btn btn--${tone} btn--sm" data-act="job" data-job-action="${act}" data-id="${esc(j.id)}">${esc(label)}</button>`;
  if (j.status === 'open') a.push(`<a class="btn btn--ghost btn--sm" href="/jobs.html#job=${encodeURIComponent(j.id)}" target="_blank" rel="noopener">View on board</a>`);
  if (j.applicantCount || (S.apps || []).some((x) => x.jobId === j.id)) a.push(`<a class="btn btn--secondary btn--sm" href="#applicants/${encodeURIComponent(j.id)}">Applicants${j.applicantCount ? ` (${j.applicantCount})` : ''}</a>`);
  const locked = isSuspended(); // no edits, publishing, reopening or boosts while suspended
  if (!locked && ['draft', 'pending_review', 'rejected', 'open', 'closed'].includes(j.status)) a.push(`<a class="btn btn--ghost btn--sm" href="#post/${encodeURIComponent(j.id)}">Edit</a>`);
  if (!locked && ['draft', 'rejected'].includes(j.status)) a.push(btn('publish', j.status === 'rejected' ? 'Resubmit' : 'Submit for review', 'primary'));
  if (ACTIVE.includes(j.status) && !isBoosted(j) && !boostPending(j) && !isStaffViewer() && !isSuspended()) a.push(`<button type="button" class="btn btn--secondary btn--sm" data-act="boost" data-id="${esc(j.id)}">${icon('i-zap')}Boost</button>`);
  if (ACTIVE.includes(j.status)) a.push(btn('close', 'Close'));
  if (!locked && ['closed', 'filled'].includes(j.status)) a.push(btn('reopen', 'Reopen', 'secondary'));
  if (j.status === 'draft') a.push(btn('delete', 'Delete', 'ghost'));
  return a.join('');
}

function renderJobs(main) {
  const jobs = S.jobs;
  const counts = Object.fromEntries(JOB_FILTERS.map(([id]) => [id, jobsByStatus(id).length]));
  const list = jobs ? jobsByStatus(S.jobFilter) : null;
  main.innerHTML = `
    ${pageHeader('My jobs', 'Everything you’ve posted or imported. New and edited posts are reviewed by Leta before they go live.', createActions())}
    ${staffNotice()}
    <div class="stack">
      <div class="chip-scroller" role="group" aria-label="Filter by status">
        ${JOB_FILTERS.map(([id, label]) => `<button type="button" class="chip chip--sm" data-act="job-filter" data-filter="${id}" aria-pressed="${S.jobFilter === id}">${esc(label)} <span class="chip__count">${jobs && !S.jobsErr ? counts[id] : '–'}</span></button>`).join('')}
      </div>
      ${S.jobsErr ? callout('danger', 'i-alert', '', listError(S.jobsErr, 'jobs')) : ''}
      ${S.jobsErr ? '' : list === null ? `<div aria-busy="true">${skeletonCards(3)}</div>`
        : !list.length ? emptyHtml({ iconName: 'i-briefcase', title: S.jobFilter === 'all' ? 'No jobs yet' : 'Nothing here', text: S.jobFilter === 'all' ? 'Post a job or import the work orders you already have.' : 'No jobs with this status.', actions: S.jobFilter === 'all' ? createActions({ importLabel: 'Import jobs' }) : '' })
        : `<ul class="list-plain">${list.map((j) => `<li class="card card--pad-sm">
            <div class="row-card">
              <div class="row-card__main">
                <div class="cluster cluster--sm">${statusBadge(j.status)}${boostBadge(j)}${j.import?.label ? `<span class="badge badge--neutral">${esc(truncate(j.import.label, 40))}</span>` : ''}</div>
                <h3 class="fw-700">${esc(j.title)}</h3>
                <p class="text-sm text-soft">${esc(formatLocation(j.location))} · ${esc(formatPay(j.pay))} · ${esc(JOB_KIND_LABELS[j.kind] || j.kind)}</p>
                <p class="text-xs text-muted">${j.status === 'open' ? `Live since ${esc(formatDate(j.postedAt))}` : j.updatedAt ? `Updated ${esc(relativeTime(j.updatedAt))}` : ''}${j.applicantCount ? ` · ${esc(pluralize(j.applicantCount, 'applicant'))}` : ''}</p>
                ${j.status === 'rejected' && j.moderation?.reason ? callout('warning', 'i-info', 'Changes requested', j.moderation.reason) : ''}
                ${j.status === 'pending_review' ? '<p class="text-xs text-muted">In review — usually within one business day.</p>' : ''}
              </div>
            </div>
            <div class="row-card__actions">${jobActionsHtml(j)}</div>
          </li>`).join('')}</ul>`}
    </div>`;
}

async function jobAction(btn) {
  const { id } = btn.dataset;
  const action = btn.dataset.jobAction;
  const job = (S.jobs || []).find((j) => j.id === id);
  if (!job) return;
  if (action === 'delete' && !(await confirmDialog({ title: 'Delete this draft?', message: `“${job.title}” will be permanently deleted.`, confirmLabel: 'Delete draft', danger: true }))) return;
  if (action === 'close' && !(await confirmDialog({ title: 'Close this job?', message: 'It will be removed from the board and stop accepting applications. You can reopen it later.', confirmLabel: 'Close job' }))) return;
  setBusy(btn, true);
  try {
    const res = await call('clientJobAction', { id, action });
    const msg = { publish: res?.status === 'open' ? 'Your job is live.' : 'Submitted for review.', close: 'Job closed.', reopen: res?.status === 'open' ? 'Job reopened.' : 'Reopened — back in review.', delete: 'Draft deleted.' }[action];
    toast(msg || 'Done.', { type: 'success' });
  } catch (err) {
    const code = String(err?.code || '');
    if (code.includes('resource-exhausted') && !isBusiness()) {
      const dlg = openModal({ title: 'Active job limit reached', body: `<p>${esc(friendlyError(err))}</p>${upsellBusinessHtml()}`, foot: '<button type="button" class="btn btn--ghost" data-close>Not now</button>' });
      dlg.body.addEventListener('click', (e) => {
        const b = e.target.closest('[data-act="checkout"]');
        if (b) checkout(b.dataset.plan, b);
      });
    } else toastError(err);
    if (btn.isConnected) setBusy(btn, false);
  }
}

function boostDialog(jobId) {
  const job = (S.jobs || []).find((j) => j.id === jobId);
  if (!job) return;
  const plan = PLANS.client_boost;
  const dlg = openModal({
    title: 'Boost this job',
    body: `<p><strong>${esc(job.title)}</strong></p>
      <ul class="list-check text-sm"><li>Pinned at the top of matching searches on the Leta board</li><li>Highlighted in technicians’ saved-search alerts</li><li>Featured for ${plan.boostDays} days — one-time ${esc(formatPrice(plan))}</li></ul>
      ${job.status === 'pending_review' ? `<p class="text-sm text-muted">Your job is still in review. ${BOOST_PENDING_TEXT} — the ${plan.boostDays} days don’t start until then.</p>` : ''}`,
    foot: `<button type="button" class="btn btn--ghost" data-close>Cancel</button><button type="button" class="btn btn--primary" data-go>Continue to payment · ${esc(formatPrice(plan))}</button>`,
  });
  dlg.foot.querySelector('[data-go]').addEventListener('click', (e) => checkout('client_boost', e.currentTarget, { jobId }));
}

/* ------------------------------------------------------------------ applicants */

function renderApplicants(main) {
  const apps = S.apps;
  const jobFilter = S.param || '';
  if (jobFilter !== S.appJob) {
    // Arriving from a specific job shows everyone who applied to it.
    S.appJob = jobFilter;
    if (jobFilter) S.appFilter = 'all';
  }
  const jobOptions = [...new Map((apps || []).map((a) => [a.jobId, a.jobTitle || a.jobId])).entries()];
  const filtered = (apps || []).filter((a) => (!S.appJob || a.jobId === S.appJob) && (S.appFilter === 'all' ? true : S.appFilter === 'active' ? ['submitted', 'shortlisted'].includes(a.status) : a.status === S.appFilter));
  main.innerHTML = `
    ${pageHeader('Applicants', 'Compare skills, certifications, home base and verification status. Shortlist, hire or decline — technicians are notified automatically.')}
    ${staffNotice()}
    <div class="stack">
      <div class="stack stack--sm">
        <label class="visually-hidden" for="app-job">Job</label>
        <select class="select select--sm" id="app-job" data-app-job style="max-width:24rem">
          <option value="">All jobs</option>
          ${jobOptions.map(([id, title]) => `<option value="${esc(id)}" ${S.appJob === id ? 'selected' : ''}>${esc(truncate(title, 60))}</option>`).join('')}
        </select>
        <div class="chip-scroller" role="group" aria-label="Filter by status">
          ${APP_FILTERS.map(([id, label]) => `<button type="button" class="chip chip--sm" data-act="app-filter" data-filter="${id}" aria-pressed="${S.appFilter === id}">${esc(label)}</button>`).join('')}
        </div>
      </div>
      ${S.appsErr ? callout('danger', 'i-alert', '', listError(S.appsErr, 'applicants')) : ''}
      ${S.appsErr ? '' : apps === null ? `<div aria-busy="true">${skeletonCards(2)}</div>`
        : !filtered.length ? emptyHtml({ iconName: 'i-users', title: apps.length ? 'No applicants match' : 'No applicants yet', text: apps.length ? 'Try another job or status.' : 'When technicians apply to your live jobs, they appear here. Boosting a job puts it in front of more techs.', actions: apps.length ? '' : '<a class="btn btn--secondary btn--sm" href="#jobs">Go to my jobs</a>' })
        : `<ul class="list-plain">${filtered.map(applicantHtml).join('')}</ul>`}
    </div>`;
}

function applicantHtml(a) {
  const next = APP_TRANSITIONS[a.status] || [];
  const job = (S.jobs || []).find((j) => j.id === a.jobId);
  const rateUnit = job?.pay?.period === 'hour' ? '/hr' : '';
  const city = typeof a.techCity === 'string' ? a.techCity.trim() : '';
  const state = typeof a.techState === 'string' ? a.techState.trim() : '';
  const homeBase = city && state ? `${city}, ${state}` : city || state;
  const certs = (Array.isArray(a.techCertifications) ? a.techCertifications : []).filter((c) => typeof c === 'string' && c.trim()).slice(0, 20);
  const skills = Array.isArray(a.techSkills) ? a.techSkills.slice(0, 8) : [];
  return `<li class="card card--pad-sm">
    <div class="row-card">
      <div class="row-card__main">
        <div class="cluster cluster--sm">
          <span class="avatar avatar--sm" aria-hidden="true">${esc((a.techName || '?').split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase())}</span>
          <strong>${esc(a.techName || 'Technician')}</strong>
          ${statusBadge(a.status)}
          ${a.techVerified ? `<span class="badge badge--success">${icon('i-check-circle', 'icon--sm')}Leta Verified</span>` : ''}
          ${a.techPro ? '<span class="badge badge--accent">Pro</span>' : ''}
        </div>
        <p class="text-sm text-soft">Applied to <a href="#jobs">${esc(a.jobTitle || 'your job')}</a> · ${esc(relativeTime(a.createdAt))}</p>
        <dl class="kv">
          <dt>Home base</dt><dd>${esc(homeBase || 'Not provided')}</dd>
          <dt>Rate</dt><dd>${a.rate != null ? `$${esc(a.rate)}${rateUnit}` : 'Accepts posted pay'}</dd>
          <dt>Availability</dt><dd>${esc(a.availability || '—')}</dd>
        </dl>
        ${a.note ? `<p class="text-sm pre-line">${esc(a.note)}</p>` : ''}
        ${skills.length ? `<ul class="chip-list" aria-label="Skills">${skills.map((s) => `<li class="chip chip--sm chip--static">${esc(skillLabel(s))}</li>`).join('')}</ul>` : ''}
        ${certs.length ? `<div class="stack stack--xs"><p class="text-xs text-muted">Certifications</p><ul class="chip-list" aria-label="Certifications">${certs.map((c) => `<li class="chip chip--sm chip--static">${icon('i-shield', 'icon--sm')}${esc(truncate(c.trim(), 60))}</li>`).join('')}</ul></div>` : ''}
      </div>
    </div>
    ${next.length ? `<div class="row-card__actions">${next.map((st) => `<button type="button" class="btn ${st === 'hired' ? 'btn--primary' : st === 'shortlisted' ? 'btn--secondary' : 'btn--ghost'} btn--sm" data-act="app-status" data-id="${esc(a.id)}" data-status="${st}">${esc(APP_ACTION_LABELS[st])}</button>`).join('')}</div>` : ''}
  </li>`;
}

async function appStatus(btn) {
  const { id, status } = btn.dataset;
  const app = (S.apps || []).find((a) => a.id === id);
  if (status === 'hired' && !(await confirmDialog({ title: `Hire ${app?.techName || 'this technician'}?`, message: 'They’ll be notified right away. Coordinate schedule and site details with them directly.', confirmLabel: 'Hire' }))) return;
  if (status === 'declined' && !(await confirmDialog({ title: 'Decline this applicant?', message: 'They’ll get a polite notification. You can shortlist them again later.', confirmLabel: 'Decline' }))) return;
  setBusy(btn, true);
  try {
    await call('updateApplication', { applicationId: id, status });
    toast({ shortlisted: 'Added to your shortlist.', hired: 'Hired — they’ve been notified.', declined: 'Applicant declined.', submitted: 'Moved back to new.' }[status] || 'Updated.', { type: 'success' });
  } catch (err) {
    toastError(err);
    if (btn.isConnected) setBusy(btn, false);
  }
}

/* ------------------------------------------------------------------ billing */

function renderBilling(main) {
  const e = ent();
  const business = isBusiness();
  // Job docs are the source of truth (featuredUntil / boostPendingDays); entitlement add-ons fill in
  // boosts whose job isn't loaded.
  const boostedJobs = (S.jobs || []).filter((j) => isBoosted(j) || boostPending(j));
  const boosts = [
    ...boostedJobs.map((j) => ({ title: j.title, when: boostPending(j) ? boostPendingText(j) : j.featuredUntil ? `until ${formatDate(j.featuredUntil)}` : 'Active' })),
    ...(e?.addOns || [])
      .filter((a) => a?.plan === 'boost' && (!a.until || new Date(a.until) > new Date()) && !(S.jobs || []).some((j) => j.id === a.jobId))
      .map((a) => ({ title: a.jobId || 'Job', when: a.until ? `until ${formatDate(a.until)}` : 'Active' })),
  ];
  const status = e?.status;
  const biz = PLANS.client_business_monthly;
  const boost = PLANS.client_boost;
  main.innerHTML = `
    ${pageHeader('Plan & billing', 'Simple pricing: post for free, upgrade when you hire at volume.')}
    <div class="stack">
      ${checkoutNotice()}
      ${staffNotice(true)}
      ${e?.plan === 'business' && !business ? callout('warning', 'i-alert', 'Your Business plan isn’t active', `Status: ${status || 'unknown'}. Update your payment method to keep unlimited postings.`) : ''}
      <div class="pricing">
        <article class="price-card${business ? '' : ' price-card--featured'}">
          ${business ? '' : '<span class="price-card__ribbon">Current plan</span>'}
          <h3 class="price-card__name">${esc(PLANS.client_free.name)}</h3>
          <p class="price-card__price"><span class="price-card__amount">$0</span></p>
          <ul class="price-card__features"><li>${limitFor(null, 'clientActiveJobs')} active job at a time</li><li>Import up to ${limitFor(null, 'importRowsPerBatch')} jobs per batch</li><li>Applicants, shortlists and hiring</li></ul>
        </article>
        <article class="price-card${business ? ' price-card--featured' : ''}">
          ${business ? '<span class="price-card__ribbon">Current plan</span>' : ''}
          <h3 class="price-card__name">${esc(biz.name)}</h3>
          <p class="price-card__price"><span class="price-card__amount">$${biz.price}</span><span class="price-card__period">/month</span></p>
          <ul class="price-card__features"><li>Unlimited active jobs</li><li>Bulk import up to 500 jobs at a time</li><li>Priority review</li><li class="text-muted">Team seats (coming soon)</li></ul>
          <div class="price-card__cta">${business
            ? '<button type="button" class="btn btn--secondary" data-act="portal">Manage billing</button>'
            : '<button type="button" class="btn btn--primary" data-act="checkout" data-plan="client_business_monthly">Upgrade to Business</button>'}</div>
          ${business && e?.currentPeriodEnd ? `<p class="price-card__note">Renews ${esc(formatDate(e.currentPeriodEnd, { month: 'short', day: 'numeric', year: 'numeric' }))}</p>` : ''}
        </article>
        <article class="price-card">
          <h3 class="price-card__name">${esc(boost.name)}</h3>
          <p class="price-card__price"><span class="price-card__amount">$${boost.price}</span><span class="price-card__period">/job</span></p>
          <ul class="price-card__features"><li>Top of matching searches for ${boost.boostDays} days</li><li>Highlighted in techs’ alerts</li><li>One-time payment, no subscription</li></ul>
          <div class="price-card__cta"><a class="btn btn--secondary" href="#jobs">Boost a job</a></div>
        </article>
      </div>
      ${boosts.length ? `<section class="card"><h3 class="card__title">Boosts</h3><ul class="list-plain">${boosts.map((b) => `<li class="row-card"><span>${esc(b.title)}</span><span class="text-sm text-muted">${esc(b.when)}</span></li>`).join('')}</ul></section>` : ''}
      ${e?.stripeCustomerId && !business ? '<div><button type="button" class="btn btn--ghost btn--sm" data-act="portal">View invoices & receipts</button></div>' : ''}
      <p class="text-xs text-muted">Payments are processed by Stripe. Leta never sees your full card number.</p>
    </div>`;
}

/* ------------------------------------------------------------------ support */

function loadTickets() {
  if (S.ticketsLoading) return;
  S.ticketsLoading = true;
  (async () => {
    try {
      const fb = S.fb || (await getFirebase());
      const unsub = fb.onSnapshot(
        fb.query(fb.collection(fb.db, 'support_tickets'), fb.where('requesterId', '==', S.uid), fb.orderBy('createdAt', 'desc'), fb.limit(50)),
        (snap) => {
          S.tickets = snap.docs.map((d) => ({ ...d.data({ serverTimestamps: 'estimate' }), id: d.id }));
          S.ticketsErr = null;
          if (S.route === 'support' && !S.param) renderTicketList();
        },
        (err) => {
          S.tickets = [];
          S.ticketsErr = err;
          if (S.route === 'support' && !S.param) renderTicketList();
        },
      );
      S.unsubs.push(unsub);
    } catch (err) {
      S.tickets = [];
      S.ticketsErr = err;
      if (S.route === 'support' && !S.param) renderTicketList();
    }
  })();
}

function renderSupport(main) {
  loadTickets();
  const jobs = S.jobs || [];
  main.innerHTML = `
    ${pageHeader('Support', 'Questions about a post, an applicant or billing? We usually reply within one business day.')}
    <div class="portal-grid portal-grid--main-side">
      <section class="card" aria-labelledby="tk-list-title"><h3 class="card__title" id="tk-list-title">Your requests</h3><div data-ticket-list>${loadingHtml('Loading…')}</div></section>
      <section class="card" aria-labelledby="tk-new-title">
        <h3 class="card__title" id="tk-new-title">New request</h3>
        <form class="form" data-form="ticket" novalidate>
          <div class="field"><label class="field__label" for="tk-subject">Subject</label><input class="input" id="tk-subject" name="subject" maxlength="200" required /></div>
          <div class="field"><label class="field__label" for="tk-category">Topic</label><select class="select" id="tk-category" name="category">${TICKET_CATEGORIES.map(([v, l]) => `<option value="${v}">${esc(l)}</option>`).join('')}</select></div>
          ${jobs.length ? `<div class="field"><label class="field__label" for="tk-job">Related job <span class="field__optional">(optional)</span></label><select class="select" id="tk-job" name="jobId"><option value="">None</option>${jobs.slice(0, 100).map((j) => `<option value="${esc(j.id)}">${esc(truncate(j.title, 60))}</option>`).join('')}</select></div>` : ''}
          <div class="field"><label class="field__label" for="tk-body">How can we help?</label><textarea class="textarea" id="tk-body" name="body" rows="5" maxlength="5000" required></textarea></div>
          <p class="field__error" data-ticket-error role="alert"></p>
          <div class="form-actions"><button type="submit" class="btn btn--primary">Send request</button></div>
        </form>
      </section>
    </div>`;
  if (S.tickets) renderTicketList();
}

function renderTicketList() {
  const box = $('[data-ticket-list]', S.shell?.main || document);
  if (!box) return;
  if (S.ticketsErr) {
    box.innerHTML = callout('danger', 'i-alert', '', listError(S.ticketsErr, 'support requests'));
    return;
  }
  if (!S.tickets?.length) {
    box.innerHTML = '<p class="text-sm text-muted">No requests yet. Send one with the form and it will show up here.</p>';
    return;
  }
  box.innerHTML = `<ul class="list-plain">${S.tickets.map((t) => `<li class="row-card">
    <div class="row-card__main"><a class="fw-600" href="#support/${encodeURIComponent(t.id)}">${esc(t.subject || 'Request')}</a><span class="text-xs text-muted">${esc((TICKET_CATEGORIES.find(([v]) => v === t.category) || [null, t.category])[1] || '')} · ${esc(relativeTime(t.updatedAt || t.createdAt))}</span></div>
    ${statusBadge(t.status)}</li>`).join('')}</ul>`;
}

async function submitTicket(form) {
  const fd = new FormData(form);
  const subject = String(fd.get('subject') || '').trim();
  const body = String(fd.get('body') || '').trim();
  const err = form.querySelector('[data-ticket-error]');
  err.classList.remove('is-visible');
  if (subject.length < 3 || body.length < 10) {
    err.textContent = 'Add a short subject and a few words about what you need.';
    err.classList.add('is-visible');
    return;
  }
  const btn = form.querySelector('button[type="submit"]');
  setBusy(btn, true);
  try {
    const fb = S.fb || (await getFirebase());
    const category = TICKET_CATEGORIES.some(([v]) => v === fd.get('category')) ? String(fd.get('category')) : 'other';
    const doc = {
      requesterId: S.uid,
      requesterRole: S.session.role === 'staff' ? 'staff' : 'customer',
      requesterEmail: S.session.user.email || '',
      subject: subject.slice(0, 200),
      body: body.slice(0, 5000),
      category,
      status: 'open',
      priority: 'normal',
      createdAt: fb.serverTimestamp(),
      updatedAt: fb.serverTimestamp(),
    };
    const jobId = String(fd.get('jobId') || '');
    if (jobId) doc.jobId = jobId;
    const ref = await fb.addDoc(fb.collection(fb.db, 'support_tickets'), doc);
    form.reset();
    toast('Request sent. We’ll reply here and by email.', { type: 'success' });
    S.router.go('support', ref.id);
  } catch (e) {
    err.textContent = friendlyError(e);
    err.classList.add('is-visible');
  } finally {
    if (btn.isConnected) setBusy(btn, false);
  }
}

function renderThread(main, ticketId) {
  main.innerHTML = `${pageHeader('Support request', '', '<a class="btn btn--ghost btn--sm" href="#support">All requests</a>')}<div data-thread>${loadingHtml('Loading conversation…')}</div>`;
  S.threadUnsub?.();
  let ticket = null;
  let messages = null;
  let failed = null;
  const draw = () => {
    const box = $('[data-thread]', main);
    if (!box || S.route !== 'support' || S.param !== ticketId) return;
    if (failed) {
      box.innerHTML = callout('danger', 'i-alert', 'We couldn’t open this request', friendlyError(failed));
      return;
    }
    if (!ticket || messages === null) return;
    const draft = box.querySelector('textarea')?.value || '';
    box.innerHTML = `<div class="stack">
      <div class="card card--pad-sm">
        <div class="cluster cluster--between"><h3 class="h4">${esc(ticket.subject || 'Request')}</h3>${statusBadge(ticket.status)}</div>
        <p class="text-xs text-muted">Opened ${esc(formatDate(ticket.createdAt))} · ${esc((TICKET_CATEGORIES.find(([v]) => v === ticket.category) || [null, ticket.category])[1] || '')}</p>
        <p class="text-sm pre-line mt-2">${esc(ticket.body || '')}</p>
      </div>
      <div class="thread" aria-live="polite">${messages.length ? messages.map((m) => `<div class="thread__msg${m.senderId === S.uid ? ' thread__msg--mine' : ''}"><p class="text-xs text-muted">${m.senderId === S.uid ? 'You' : 'Leta support'} ·${esc(relativeTime(m.createdAt))}</p><p class="pre-line">${esc(m.body)}</p></div>`).join('') : '<p class="text-sm text-muted">No replies yet. We’ll answer here.</p>'}</div>
      <form class="form" data-form="reply" novalidate>
        <div class="field"><label class="field__label" for="tk-reply">Reply</label><textarea class="textarea" id="tk-reply" name="body" rows="3" maxlength="5000">${esc(draft)}</textarea></div>
        <div class="form-actions">
          <button type="submit" class="btn btn--primary">Send</button>
          <span class="toolbar__spacer"></span>
          ${ticket.status === 'resolved' ? '<button type="button" class="btn btn--ghost btn--sm" data-act="ticket-status" data-status="open">Reopen request</button>' : '<button type="button" class="btn btn--ghost btn--sm" data-act="ticket-status" data-status="resolved">Mark as resolved</button>'}
        </div>
      </form>
    </div>`;
  };
  (async () => {
    try {
      const fb = S.fb || (await getFirebase());
      const u1 = fb.onSnapshot(fb.doc(fb.db, 'support_tickets', ticketId), (snap) => {
        ticket = snap.exists() ? { ...snap.data({ serverTimestamps: 'estimate' }), id: snap.id } : null;
        if (!ticket) failed = { code: 'not-found', message: 'This request no longer exists.' };
        draw();
      }, (e) => {
        failed = e;
        draw();
      });
      const u2 = fb.onSnapshot(fb.query(fb.collection(fb.db, 'support_tickets', ticketId, 'messages'), fb.orderBy('createdAt', 'asc'), fb.limit(200)), (snap) => {
        messages = snap.docs.map((d) => ({ ...d.data({ serverTimestamps: 'estimate' }), id: d.id }));
        draw();
      }, (e) => {
        failed = e;
        draw();
      });
      S.threadUnsub = () => {
        u1();
        u2();
      };
    } catch (e) {
      failed = e;
      draw();
    }
  })();
}

async function sendReply(form) {
  const body = String(new FormData(form).get('body') || '').trim();
  if (!body) return;
  const btn = form.querySelector('button[type="submit"]');
  setBusy(btn, true);
  try {
    const fb = S.fb || (await getFirebase());
    await fb.addDoc(fb.collection(fb.db, 'support_tickets', S.param, 'messages'), { senderId: S.uid, senderRole: 'requester', body: body.slice(0, 5000), createdAt: fb.serverTimestamp() });
    form.reset();
  } catch (e) {
    toastError(e);
  } finally {
    if (btn.isConnected) setBusy(btn, false);
  }
}

async function ticketStatus(btn) {
  setBusy(btn, true);
  try {
    const fb = S.fb || (await getFirebase());
    await fb.updateDoc(fb.doc(fb.db, 'support_tickets', S.param), { status: btn.dataset.status, updatedAt: fb.serverTimestamp() });
    toast(btn.dataset.status === 'resolved' ? 'Marked as resolved.' : 'Request reopened.', { type: 'success' });
  } catch (e) {
    toastError(e);
    if (btn.isConnected) setBusy(btn, false);
  }
}

/* ------------------------------------------------------------------ profile */

function renderProfile(main) {
  const p = S.session?.profile || {};
  const stateOpts = ['<option value="">Not set</option>']
    .concat(Object.entries(US_STATES).sort((a, b) => a[1].localeCompare(b[1])).map(([code, name]) => `<option value="${esc(code)}" ${p.state === code ? 'selected' : ''}>${esc(name)} (${esc(code)})</option>`))
    .join('');
  main.innerHTML = `
    ${pageHeader('Company profile', 'Shown to technicians on your job posts and applications.')}
    ${staffNotice()}
    <form class="card card--pad-lg form" data-form="profile" novalidate style="max-width:40rem">
      <div class="form-grid">
        <div class="field field--full"><label class="field__label" for="pf-company">Company name</label><input class="input" id="pf-company" name="companyName" maxlength="120" autocomplete="organization" value="${esc(p.companyName || '')}" aria-describedby="pf-company-help" /><p class="field__help" id="pf-company-help">Appears as the poster on your jobs. Leave blank to use your name.</p></div>
        <div class="field"><label class="field__label" for="pf-name">Your name</label><input class="input" id="pf-name" name="displayName" maxlength="120" autocomplete="name" value="${esc(p.displayName || S.session?.user?.displayName || '')}" /></div>
        <div class="field"><label class="field__label" for="pf-phone">Phone <span class="field__optional">(optional)</span></label><input class="input" id="pf-phone" name="phone" type="tel" maxlength="30" autocomplete="tel" value="${esc(p.phone || '')}" aria-describedby="pf-phone-help" /><p class="field__help" id="pf-phone-help">Not shown on your posts — only you and Leta staff can see it.</p></div>
        <div class="field"><label class="field__label" for="pf-state">Primary service state <span class="field__optional">(optional)</span></label><select class="select" id="pf-state" name="state">${stateOpts}</select></div>
        <div class="field field--full"><span class="field__label">Email</span><p class="text-sm">${esc(S.session?.user?.email || '')} ${S.session?.emailVerified ? '<span class="badge badge--success">Verified</span>' : '<span class="badge badge--warning">Not verified</span>'}</p></div>
        <p class="field__error field--full" data-profile-error role="alert"></p>
        <div class="form-actions"><button type="submit" class="btn btn--primary">Save profile</button></div>
      </div>
    </form>`;
}

async function saveProfile(form) {
  const fd = new FormData(form);
  const err = form.querySelector('[data-profile-error]');
  err.classList.remove('is-visible');
  const displayNameVal = String(fd.get('displayName') || '').trim().slice(0, 120);
  if (!displayNameVal) {
    err.textContent = 'Enter your name.';
    err.classList.add('is-visible');
    return;
  }
  const btn = form.querySelector('button[type="submit"]');
  setBusy(btn, true);
  try {
    const fb = S.fb || (await getFirebase());
    // Only non-protected profile fields (firestore.rules protectedUserFields()).
    await fb.updateDoc(fb.doc(fb.db, 'users', S.uid), {
      companyName: String(fd.get('companyName') || '').trim().slice(0, 120),
      displayName: displayNameVal,
      phone: String(fd.get('phone') || '').trim().slice(0, 30),
      state: String(fd.get('state') || '').trim() || null,
      updatedAt: fb.serverTimestamp(),
    });
    toast('Profile saved.', { type: 'success' });
  } catch (e) {
    err.textContent = String(e?.code || '').includes('not-found') ? 'Your profile record is missing. Contact support and we’ll fix it.' : friendlyError(e);
    err.classList.add('is-visible');
  } finally {
    if (btn.isConnected) setBusy(btn, false);
  }
}

/* ------------------------------------------------------------------ event delegation */

function moreNav() {
  const sheet = openSheet({
    title: 'Client portal',
    body: `<nav aria-label="All sections"><ul class="drawer__nav">${NAV.map((n) => `<li><a class="drawer__link" href="#${n.id}" ${S.route === n.id ? 'aria-current="page"' : ''}>${icon(n.icon)}${esc(n.label)}</a></li>`).join('')}
      <li><a class="drawer__link" href="/jobs.html">${icon('i-search')}Public job board</a></li>
      <li><button type="button" class="drawer__link" data-sign-out style="width:100%;border:0;background:none;text-align:left;cursor:pointer">${icon('i-log-in')}Sign out</button></li></ul></nav>`,
  });
  sheet.body.addEventListener('click', (e) => {
    if (e.target.closest('a[href]')) sheet.close();
    if (e.target.closest('[data-sign-out]')) signOutUser({ redirect: '/' });
  });
}

function onClick(e) {
  if (onSignOutClick(e)) return;
  const el = e.target.closest('[data-act]');
  const filterLink = e.target.closest('[data-filter-jobs]');
  if (filterLink) S.jobFilter = filterLink.dataset.filterJobs;
  if (!el) return;
  const act = el.dataset.act;
  switch (act) {
    case 'more-nav':
      moreNav();
      break;
    case 'wiz-go':
      wizardGo(Number(el.dataset.step), { validate: Number(el.dataset.step) > S.wiz.step });
      break;
    case 'wiz-back':
      wizardGo(S.wiz.step - 1, { validate: false });
      break;
    case 'wiz-skill': {
      const id = el.dataset.skill;
      const set = new Set(S.wiz.d.skills);
      if (set.has(id)) set.delete(id);
      else set.add(id);
      S.wiz.d.skills = [...set];
      el.setAttribute('aria-pressed', String(set.has(id)));
      break;
    }
    case 'wiz-save':
      wizardSave(el, el.dataset.publish === 'true');
      break;
    case 'imp-remove': {
      const row = el.closest('[data-row]');
      S.imp.drafts = S.imp.drafts.filter((d) => d.key !== row.dataset.row);
      rerenderDrafts();
      break;
    }
    case 'imp-clear':
      confirmDialog({ title: 'Clear all drafts?', message: 'Drafts that haven’t been saved will be discarded.', confirmLabel: 'Clear', danger: true }).then((ok) => {
        if (!ok) return;
        S.imp.drafts = [];
        S.imp.result = null;
        rerenderDrafts();
      });
      break;
    case 'imp-save':
      importSave(el, el.dataset.publish === 'true');
      break;
    case 'job-filter':
      S.jobFilter = el.dataset.filter;
      renderJobs(S.shell.main);
      S.shell.main.querySelector(`[data-filter="${CSS.escape(S.jobFilter)}"]`)?.focus();
      break;
    case 'job':
      jobAction(el);
      break;
    case 'boost':
      boostDialog(el.dataset.id);
      break;
    case 'app-filter':
      S.appFilter = el.dataset.filter;
      renderApplicants(S.shell.main);
      S.shell.main.querySelector(`[data-act="app-filter"][data-filter="${CSS.escape(S.appFilter)}"]`)?.focus();
      break;
    case 'app-status':
      appStatus(el);
      break;
    case 'checkout':
      checkout(el.dataset.plan, el);
      break;
    case 'portal':
      setBusy(el, true);
      openBillingPortal().catch((err) => {
        toast(friendlyError(err, { context: 'billing' }), { type: 'warning', timeout: 8000 });
        setBusy(el, false);
      });
      break;
    case 'ticket-status':
      ticketStatus(el);
      break;
    case 'note':
      markRead([el.dataset.id]);
      break;
    case 'read-all':
      markRead((S.notes || []).filter((n) => !n.read).map((n) => n.id));
      break;
    default:
      break;
  }
}

async function markRead(ids) {
  if (!ids.length) return;
  try {
    const fb = S.fb || (await getFirebase());
    await Promise.all(ids.map((id) => fb.updateDoc(fb.doc(fb.db, 'users', S.uid, 'notifications', id), { read: true, readAt: fb.serverTimestamp() })));
  } catch (err) {
    console.warn('[client] mark read', err);
  }
}

function onInput(e) {
  const t = e.target;
  if (t.dataset.wz && S.wiz && t.type !== 'radio' && t.type !== 'checkbox') {
    S.wiz.d[t.dataset.wz] = t.value;
    const f = t.closest('.field.is-invalid');
    if (f) {
      f.classList.remove('is-invalid');
      t.removeAttribute('aria-invalid');
    }
  } else if (t.dataset.imp === 'paste') S.imp.paste = t.value;
  else if (t.dataset.imp === 'url') S.imp.url = t.value;
}

function onChange(e) {
  const t = e.target;
  if (t.dataset.wz && S.wiz) {
    if (t.dataset.wz === 'boost') S.wiz.boost = t.checked;
    else if (t.type === 'radio') {
      S.wiz.d[t.dataset.wz] = t.value;
      // Pay type / work type change the visible fields.
      if (['payType', 'workType'].includes(t.dataset.wz)) {
        $('[data-wiz-body]', S.shell.main).innerHTML = wizardStepHtml(S.wiz.step, {});
        S.shell.main.querySelector(`[data-wz="${t.dataset.wz}"][value="${CSS.escape(t.value)}"]`)?.focus();
      }
    } else {
      S.wiz.d[t.dataset.wz] = t.value;
      if (t.dataset.wz === 'rangePeriod') {
        $('[data-wiz-body]', S.shell.main).innerHTML = wizardStepHtml(S.wiz.step, {});
        $('#wz-rangePeriod', S.shell.main)?.focus();
      }
    }
    return;
  }
  if (t.dataset.impFile === 'csv') return void onCsvFile(t);
  if (t.dataset.impFile === 'json') return void onJsonFile(t);
  if (t.dataset.map) {
    const csv = S.imp.csv;
    const val = t.value === '' ? null : Number(t.value);
    // One column per field: clear any other field that used this column.
    if (val != null) for (const [f, i] of Object.entries(csv.mapping)) if (i === val && f !== t.dataset.map) delete csv.mapping[f];
    if (val == null) delete csv.mapping[t.dataset.map];
    else csv.mapping[t.dataset.map] = val;
    csv.mapOpen = true;
    const { n } = applyCsvMapping();
    rerenderPanel('csv');
    $(`#map-${CSS.escape(t.dataset.map)}`, S.shell.main)?.focus();
    toast(`Re-mapped — ${pluralize(n, 'draft')} from ${csv.fileName}.`, { timeout: 2500 });
    return;
  }
  if (t.dataset.rowField) {
    updateDraftRow(t.closest('[data-row]'), t.dataset.rowField, t.type === 'checkbox' ? t.checked : t.value);
    return;
  }
  if (t.matches('[data-app-job]')) {
    // Keep the hash in sync without triggering a route change.
    S.param = t.value || null;
    history.replaceState(null, '', t.value ? `#applicants/${encodeURIComponent(t.value)}` : '#applicants');
    renderApplicants(S.shell.main);
    $('[data-app-job]', S.shell.main)?.focus();
  }
}

function onSubmit(e) {
  const form = e.target.closest('form[data-form]');
  if (!form) return;
  e.preventDefault();
  switch (form.dataset.form) {
    case 'wizard':
      wizardGo(S.wiz.step + 1);
      break;
    case 'paste':
      onPaste(form);
      break;
    case 'url':
      onUrl(form);
      break;
    case 'ticket':
      submitTicket(form);
      break;
    case 'reply':
      sendReply(form);
      break;
    case 'profile':
      saveProfile(form);
      break;
    default:
      break;
  }
}
