/**
 * /app/tech/ — technician portal (signed-in `field_tech`; Leta staff may view).
 *
 * Routes (hash): overview · tracker · applications · saved · launchpad · alerts · profile · billing
 *
 * Writes (all matching firestore.rules):
 *   users/{uid}                     owner profile fields only (displayName, phone, zip, state, skills,
 *                                   radiusMiles, bio, updatedAt) — never role/plan/verified/…
 *   users/{uid}/{tracker,savedJobs,launchpad,alerts}   via stores.js
 *   users/{uid}/notifications/{id}  read/readAt only, or delete
 *   applications                    only through the `updateApplication` callable (withdraw)
 */
import {
  activePlans,
  buildAccountChecklist,
  describeQuery,
  emptyQuery,
  formatPrice,
  launchpadSources,
  limitFor,
  matchJob,
  paramsFromQuery,
  PLANS,
  prioritizeLaunchpadSources,
  safeUrl,
  SKILLS,
  SOURCES,
  truncate,
  US_STATES,
} from '../core/index.js';
import { loadJobs } from '../jobs-data.js';
import { authUrl, getFirebase, onSession, openBillingPortal, refreshSession, signOutUser, startCheckout } from '../session.js';
import {
  alertQuota,
  alerts,
  launchpad,
  launchpadProgress,
  LAUNCHPAD_STATUSES,
  savedJobs,
  toggleSavedJob,
  tracker,
  trackerQuota,
  TRACKER_STATUSES,
} from '../stores.js';
import {
  accountFootHtml,
  confirmDialog,
  emptyHtml,
  esc,
  externalLinkAttrs,
  formatDate,
  formatMoney,
  friendlyError,
  gateHtml,
  hashRouter,
  icon,
  jobCardHtml,
  loadingHtml,
  mountAppShell,
  openModal,
  openSheet,
  pluralize,
  relativeTime,
  setBusy,
  statusBadge,
  toast,
  toastError,
  toDate,
} from '../ui.js';

const ROUTES = ['overview', 'tracker', 'applications', 'saved', 'launchpad', 'alerts', 'profile', 'billing'];
const NAV = [
  { id: 'overview', label: 'Overview', short: 'Home', icon: 'i-home' },
  { id: 'tracker', label: 'Tracker', icon: 'i-list' },
  { id: 'applications', label: 'Applications', short: 'Applied', icon: 'i-briefcase' },
  { id: 'saved', label: 'Saved jobs', short: 'Saved', icon: 'i-bookmark' },
  { id: 'launchpad', label: 'Launchpad', icon: 'i-rocket' },
  { id: 'alerts', label: 'Alerts & notifications', short: 'Alerts', icon: 'i-bell' },
  { id: 'profile', label: 'Profile & skills', icon: 'i-user', section: 'Account' },
  { id: 'billing', label: 'Plan & billing', icon: 'i-receipt', section: 'Account' },
];
const TITLES = {
  overview: 'Overview',
  tracker: 'Application tracker',
  applications: 'Leta applications',
  saved: 'Saved jobs',
  launchpad: 'Launchpad progress',
  alerts: 'Alerts & notifications',
  profile: 'Profile & skills',
  billing: 'Plan & billing',
};
/** Which data changes re-render which route (forms are never re-rendered under the user). */
const ROUTE_DATA = {
  overview: ['apps', 'notes', 'jobs', 'tracker', 'saved', 'launchpad', 'session'],
  tracker: ['tracker', 'session'],
  applications: ['apps'],
  saved: ['saved', 'jobs'],
  launchpad: ['launchpad'],
  alerts: ['alerts', 'notes', 'session'],
  billing: ['session'],
  profile: [],
};

const ACTIVE_TRACKER = ['interested', 'registering', 'applied', 'interviewing'];
const ACTIVE_APPS = ['submitted', 'shortlisted'];
const TRACKER_LABEL = Object.fromEntries(TRACKER_STATUSES.map((s) => [s.id, s.label]));
const TRACKER_TONE = { interested: 'neutral', registering: 'info', applied: 'accent', interviewing: 'warning', won: 'success', lost: 'neutral', withdrawn: 'neutral' };
const LP_LABEL = Object.fromEntries(LAUNCHPAD_STATUSES.map((s) => [s.id, s.label]));
const LP_TONE = { not_started: 'neutral', in_progress: 'info', approved: 'success', blocked: 'danger' };
const APP_FILTERS = [
  ['active', 'Active'],
  ['hired', 'Hired'],
  ['closed', 'Closed'],
  ['all', 'All'],
];
const RADIUS_OPTIONS = [10, 25, 50, 100, 250];
const VIEW_KEY = 'leta:tracker:view';

const S = {
  session: null,
  uid: null,
  fb: null,
  shell: null,
  router: null,
  route: 'overview',
  param: null,
  unsubs: [],
  storeUnsubs: [],
  apps: null,
  appsErr: null,
  notes: null,
  jobs: null,
  jobsSample: false,
  jobsErr: null,
  jobsLoading: false,
  trackerView: readPref(VIEW_KEY, 'list'),
  trackerFilter: 'active',
  appFilter: 'active',
  checkout: null,
  wired: false,
};

/* ------------------------------------------------------------------ helpers */

function readPref(key, fallback) {
  try {
    return localStorage.getItem(key) || fallback;
  } catch {
    return fallback;
  }
}

function writePref(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* private mode */
  }
}

const isStaffViewer = () => S.session?.role === 'staff';
const ent = () => S.session?.entitlements || null;
const isPro = () => activePlans(ent()).includes('pro');
const profile = () => S.session?.profile || {};
const displayName = () => profile().displayName || S.session?.user?.displayName || '';
const firstName = () => displayName().trim().split(/\s+/)[0] || '';
const isVerified = () => profile().verified === true || ent()?.verified === true;

function limitLabel(n) {
  return n === Infinity ? 'unlimited' : String(n);
}

/** "2026-12-20" (calendar day, as written by the jobs board) → local Date; else any date-ish. */
function dayDate(v) {
  if (typeof v === 'string') {
    const m = v.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  }
  return toDate(v);
}

function dayInput(v) {
  const d = dayDate(v);
  if (!d) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** 'overdue' | 'today' | 'soon' (≤ 2 days) | null — only for items still in play. */
function followUpState(item) {
  if (!item.followUpAt || !ACTIVE_TRACKER.includes(item.status || 'interested')) return null;
  const d = dayDate(item.followUpAt);
  if (!d) return null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const days = Math.round((d - today) / 864e5);
  if (days < 0) return 'overdue';
  if (days === 0) return 'today';
  if (days <= 2) return 'soon';
  return null;
}

function followUpBadge(item) {
  const st = followUpState(item);
  const label = formatDate(dayDate(item.followUpAt));
  if (st === 'overdue') return `<span class="badge badge--danger">Follow up overdue · ${esc(label)}</span>`;
  if (st === 'today') return '<span class="badge badge--warning">Follow up today</span>';
  if (st === 'soon') return `<span class="badge badge--warning">Follow up ${esc(label)}</span>`;
  return item.followUpAt ? `<span class="text-xs text-muted">Follow up ${esc(label)}</span>` : '';
}

function callout(tone, iconName, title, body, extra = '') {
  return `<div class="callout callout--${tone}">${icon(iconName)}<div class="callout__body">${title ? `<p class="callout__title">${esc(title)}</p>` : ''}${body ? `<p>${esc(body)}</p>` : ''}${extra}</div></div>`;
}

function pageHeader(title, desc = '', actions = '') {
  return `<div class="page-header"><div><h2 class="page-header__title">${esc(title)}</h2>${desc ? `<p class="page-header__desc">${esc(desc)}</p>` : ''}</div>${actions ? `<div class="cluster cluster--sm">${actions}</div>` : ''}</div>`;
}

function listError(err, what) {
  const code = String(err?.code || '');
  const msg = String(err?.message || '');
  if (code.includes('failed-precondition') && /index/i.test(msg)) {
    return `Your ${what} are still being set up on our side (a database index is building). Try again in a few minutes.`;
  }
  if (code.includes('permission-denied')) return `We couldn’t load your ${what}. Your account may still be finishing setup — reload in a moment, or contact support.`;
  return `We couldn’t load your ${what}. ${friendlyError(err)}`;
}

/** Same-origin path or in-page hash only (notification links are server-written but keep it tight). */
function safeLocal(url) {
  if (typeof url !== 'string') return null;
  if (url.startsWith('#')) return url;
  if (url.startsWith('/') && !url.startsWith('//') && !url.includes('\\')) return url;
  return null;
}

function staffNotice() {
  if (!isStaffViewer()) return '';
  return callout('info', 'i-shield', 'Viewing as Leta staff', 'You’re seeing the technician portal with your own staff account. Lists show data saved by this account only.');
}

/** users/{uid}.accountStatus is staff-set; when suspended, applyToJob refuses with permission-denied. */
function suspendedNotice() {
  if (profile().accountStatus !== 'suspended') return '';
  return callout('danger', 'i-lock', 'Your account is suspended', 'You can browse jobs, but applying through Leta is paused. Contact support to find out more or to restore access.', '<div class="cluster cluster--sm mt-2"><a class="btn btn--secondary btn--sm" href="/contact.html">Contact support</a></div>');
}

function upsellProHtml(reason) {
  const pro = PLANS.tech_pro_monthly;
  return `<div class="callout callout--accent">${icon('i-sparkles')}<div class="callout__body">
    <p class="callout__title">Go Pro for ${esc(formatPrice(pro))}</p>
    <p>${reason ? `${esc(reason)} ` : ''}Pro gives you an unlimited tracker, up to ${limitFor({ plan: 'pro', status: 'active' }, 'savedSearches')} saved searches with alerts when new matches are found (checked several times a day), and saved calculator history.</p>
    <div class="cluster cluster--sm mt-2"><button type="button" class="btn btn--primary btn--sm" data-act="checkout" data-plan="tech_pro_monthly">Upgrade to Pro</button><a class="btn btn--ghost btn--sm" href="#billing">See plans</a></div>
  </div></div>`;
}

async function checkout(planId, btn) {
  if (isStaffViewer()) {
    toast('Staff accounts can’t buy technician plans.', { type: 'warning' });
    return;
  }
  setBusy(btn, true);
  try {
    await startCheckout(planId);
  } catch (err) {
    toast(friendlyError(err, { context: 'checkout' }), { type: 'warning', timeout: 9000 });
    if (btn.isConnected) setBusy(btn, false);
  }
}

async function billingPortal(btn) {
  setBusy(btn, true);
  try {
    await openBillingPortal();
  } catch (err) {
    toast(friendlyError(err, { context: 'billing' }), { type: 'warning', timeout: 9000 });
    if (btn.isConnected) setBusy(btn, false);
  }
}

/* ------------------------------------------------------------------ Stripe return */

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

/* ------------------------------------------------------------------ boot & guard */

function renderGate(opts) {
  document.getElementById('app').innerHTML = gateHtml(opts);
  document.querySelector('[data-sign-out]')?.addEventListener('click', () => signOutUser({ redirect: authUrl('signin', '/app/tech/') }));
  document.querySelector('[data-reload]')?.addEventListener('click', () => window.location.reload());
  document.querySelector('[data-retry]')?.addEventListener('click', async (e) => {
    setBusy(e.currentTarget, true, 'Checking…');
    try {
      await refreshSession({ waitForRole: true });
    } catch {
      /* gate re-renders via onSession either way */
    }
    if (e.currentTarget?.isConnected) setBusy(e.currentTarget, false);
  });
}

function teardown() {
  S.unsubs.forEach((u) => u());
  S.unsubs = [];
  S.storeUnsubs.forEach((u) => u());
  S.storeUnsubs = [];
  S.apps = null;
  S.appsErr = null;
  S.notes = null;
  S.shell = null;
  S.uid = null;
}

onSession((session) => {
  S.session = session;
  const next = `/app/tech/${window.location.hash}`;
  if (!session.available) {
    teardown();
    renderGate({ iconName: 'i-wifi-off', title: 'Can’t reach Leta right now', text: 'We couldn’t load sign-in. Check your connection (or any content blocker) and reload the page.', actions: '<button type="button" class="btn btn--primary" data-reload>Reload</button>' });
    return;
  }
  if (!session.user) {
    teardown();
    renderGate({
      iconName: 'i-wrench',
      title: 'Sign in to your technician portal',
      text: 'Track applications across every platform, keep your Launchpad progress and get alerts for new IT field work.',
      actions: `<a class="btn btn--primary" href="${esc(authUrl('signin', next))}">Sign in</a><a class="btn btn--secondary" href="${esc(authUrl('signup', next, { role: 'field_tech' }))}">Create a free account</a>`,
    });
    return;
  }
  const role = session.role;
  if (role !== 'field_tech' && role !== 'staff') {
    teardown();
    if (role === 'customer') {
      renderGate({
        iconName: 'i-briefcase',
        title: 'This is the technician portal',
        text: 'You’re signed in with a client account. Post and manage jobs in the client portal.',
        actions: '<a class="btn btn--primary" href="/app/client/">Go to my client portal</a><button type="button" class="btn btn--secondary" data-sign-out>Sign in with another account</button>',
      });
    } else if (role === 'staff_inactive') {
      renderGate({
        iconName: 'i-lock',
        title: 'Your staff access is inactive',
        text: 'This staff account has been deactivated. Contact a Leta administrator if you think this is a mistake.',
        actions: '<a class="btn btn--primary" href="/">Back to Leta</a><button type="button" class="btn btn--secondary" data-sign-out>Sign out</button>',
      });
    } else if (!role && !session.profile) {
      renderGate({
        iconName: 'i-clock',
        title: 'Finishing your account setup…',
        text: 'Your account was created but its technician access isn’t active yet. This usually takes a few seconds.',
        actions: `<button type="button" class="btn btn--primary" data-retry>Check again</button><a class="btn btn--secondary" href="${esc(authUrl('signup', next, { complete: '1', role: 'field_tech' }))}">Finish setup</a><button type="button" class="btn btn--ghost" data-sign-out>Sign out</button>`,
      });
    } else {
      renderGate({
        iconName: 'i-lock',
        title: 'This area is for Leta technicians',
        text: 'Your account doesn’t have access to the technician portal. Sign in with the account you use to find work.',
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
    const foot = document.querySelector('.app-shell__sidebar-foot');
    if (foot) foot.innerHTML = accountFootHtml(session);
    dataChanged('session');
  }
});

window.addEventListener('leta:guest-data-migrated', (e) => {
  const n = e.detail?.count || 0;
  if (n) toast(`We moved ${pluralize(n, 'item')} you saved on this device into your account.`, { type: 'success' });
});

function mount() {
  const root = document.getElementById('app');
  S.shell = mountAppShell(root, {
    nav: NAV,
    tabs: ['overview', 'tracker', 'applications', 'saved', 'launchpad'],
    title: 'Technician portal',
    label: 'Technician portal',
    sidebarFoot: accountFootHtml(S.session),
    actions: `<a class="btn btn--ghost btn--sm hide-sm" href="/calculator.html">${icon('i-calculator')}<span>Calculator</span></a>
      <a class="btn btn--primary btn--sm hide-sm" href="/jobs.html">${icon('i-search')}Find work</a>
      <button type="button" class="btn btn--ghost btn--icon tech-more" data-act="more-nav" aria-label="All sections" aria-haspopup="dialog">${icon('i-more')}</button>`,
  });
  if (!S.wired) {
    S.wired = true;
    root.addEventListener('click', onClick);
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
  if (!S.shell) return;
  if (!['overview', 'billing'].includes(route)) S.checkout = null;
  S.route = route;
  S.param = param;
  S.shell.setActive(route);
  S.shell.setTitle(TITLES[route] || 'Technician portal');
  render();
  S.shell.main.parentElement.focus({ preventScroll: true });
  window.scrollTo(0, 0);
}

async function subscribeData() {
  const changed = (kind) => () => dataChanged(kind);
  S.storeUnsubs.push(tracker.subscribe(changed('tracker')), savedJobs.subscribe(changed('saved')), launchpad.subscribe(changed('launchpad')), alerts.subscribe(changed('alerts')));
  loadRecommended();

  let fb;
  try {
    fb = await getFirebase();
  } catch (err) {
    S.apps = [];
    S.appsErr = err;
    S.notes = [];
    dataChanged('apps');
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
    fb.query(fb.collection(fb.db, 'applications'), fb.where('techId', '==', uid), fb.orderBy('createdAt', 'desc'), fb.limit(200)),
    (snap) => {
      S.apps = snap.docs.map((d) => ({ ...d.data({ serverTimestamps: 'estimate' }), id: d.id }));
      S.appsErr = null;
      dataChanged('apps');
    },
    (err) => {
      console.warn('[tech] applications', err);
      S.apps = [];
      S.appsErr = err;
      dataChanged('apps');
    },
  );
  live(
    fb.query(fb.collection(fb.db, 'users', uid, 'notifications'), fb.orderBy('createdAt', 'desc'), fb.limit(30)),
    (snap) => {
      S.notes = snap.docs.map((d) => ({ ...d.data({ serverTimestamps: 'estimate' }), id: d.id }));
      dataChanged('notes');
    },
    (err) => {
      console.warn('[tech] notifications', err);
      S.notes = [];
      dataChanged('notes');
    },
  );
}

async function loadRecommended({ force = false } = {}) {
  if (S.jobsLoading) return;
  S.jobsLoading = true;
  try {
    const { jobs, sample, error } = await loadJobs({ force });
    S.jobs = jobs || [];
    S.jobsSample = Boolean(sample);
    S.jobsErr = error || null;
  } catch (err) {
    S.jobs = [];
    S.jobsErr = err;
  } finally {
    S.jobsLoading = false;
  }
  dataChanged('jobs');
}

function updateBadges() {
  if (!S.shell) return;
  const due = tracker.list().filter((t) => ['overdue', 'today'].includes(followUpState(t))).length;
  S.shell.setBadge('tracker', due || null);
  S.shell.setBadge('alerts', (S.notes || []).filter((n) => !n.read).length || null);
}

function dataChanged(kind) {
  if (!S.shell) return;
  updateBadges();
  if ((ROUTE_DATA[S.route] || []).includes(kind)) render();
}

/* ------------------------------------------------------------------ render dispatch */

function render() {
  if (!S.shell) return;
  const main = S.shell.main;
  // Keep keyboard focus on the same control across live re-renders (e.g. a status select).
  const active = document.activeElement;
  const focusKey = main.contains(active) ? active.closest('[data-fk]')?.dataset.fk : null;
  switch (S.route) {
    case 'tracker':
      renderTracker(main);
      break;
    case 'applications':
      renderApplications(main);
      break;
    case 'saved':
      renderSaved(main);
      break;
    case 'launchpad':
      renderLaunchpad(main);
      break;
    case 'alerts':
      renderAlerts(main);
      break;
    case 'profile':
      renderProfile(main);
      break;
    case 'billing':
      renderBilling(main);
      break;
    default:
      renderOverview(main);
  }
  if (focusKey) main.querySelector(`[data-fk="${CSS.escape(focusKey)}"]`)?.focus({ preventScroll: true });
}

/* ------------------------------------------------------------------ overview */

function recommendedJobs(n = 6) {
  const jobs = S.jobs || [];
  const p = profile();
  const skills = Array.isArray(p.skills) ? p.skills : [];
  const states = p.state ? [p.state] : [];
  if (!skills.length && !states.length) return { list: jobs.slice(0, n), query: null };
  const query = { ...emptyQuery(), skills, states, remote: states.length > 0 };
  const scored = jobs
    .filter((j) => matchJob(j, query))
    .map((j) => ({ j, s: (j.skills || []).filter((s) => skills.includes(s)).length + (states.includes(j.location?.state) ? 1 : 0) }))
    .sort((a, b) => b.s - a.s || (toDate(b.j.postedAt)?.getTime() || 0) - (toDate(a.j.postedAt)?.getTime() || 0));
  if (!scored.length) return { list: jobs.slice(0, n), query, fallback: true };
  return { list: scored.slice(0, n).map((x) => x.j), query };
}

function launchpadSummary() {
  const p = profile();
  const ranked = prioritizeLaunchpadSources(launchpadSources({ audience: 'technician' }), {
    role: 'field_tech',
    state: p.state || null,
    skills: p.skills || [],
  });
  const counts = { approved: 0, in_progress: 0, blocked: 0, not_started: 0 };
  const started = [];
  for (const entry of ranked) {
    const lp = launchpadProgress(entry.source.id);
    const begun = lp.status !== 'not_started' || lp.stepsDone.length > 0;
    counts[begun && lp.status === 'not_started' ? 'in_progress' : lp.status] += 1;
    if (begun) started.push({ s: entry.source, p: lp, regionMatch: entry.regionMatch, matchReason: entry.matchReason });
  }
  return { sources: ranked.map((r) => r.source), ranked, counts, started };
}

function techPortalHref(webHref) {
  return String(webHref || '').startsWith('/app/tech/#') ? `#${webHref.split('#')[1]}` : webHref;
}

function techChecklist() {
  const lp = launchpadSummary();
  return buildAccountChecklist({
    role: 'field_tech',
    profile: profile(),
    entitlements: ent(),
    stats: {
      launchpadStarted: lp.started.length,
      launchpadApproved: lp.counts.approved,
      trackerCount: tracker.size,
      appsCount: (S.apps || []).length,
      alertsCount: alerts.size,
    },
  });
}

function notificationsListHtml(notes, { withDelete = false } = {}) {
  return `<ul class="list-plain">${notes.map((n) => {
    const href = safeLocal(n.url) || (String(n.type || '').startsWith('application.') ? '#applications' : '#overview');
    return `<li class="row-card">
      <div class="row-card__main">
        <a class="text-sm ${n.read ? '' : 'fw-700'}" href="${esc(href)}" data-act="note" data-id="${esc(n.id)}">${n.read ? '' : '<span class="visually-hidden">Unread: </span>'}${esc(n.title || 'Update')}</a>
        ${n.body ? `<span class="text-xs text-soft">${esc(truncate(n.body, 160))}</span>` : ''}
        <span class="text-xs text-muted">${esc(relativeTime(n.createdAt))}</span>
      </div>
      ${withDelete ? `<div class="row-card__actions">${n.read ? '' : `<button type="button" class="btn btn--ghost btn--sm" data-act="note-read" data-id="${esc(n.id)}" data-fk="nr-${esc(n.id)}">Mark read</button>`}<button type="button" class="btn btn--ghost btn--sm btn--icon" data-act="note-delete" data-id="${esc(n.id)}" aria-label="Delete notification: ${esc(n.title || 'Update')}">${icon('i-x')}</button></div>` : ''}
    </li>`;
  }).join('')}</ul>`;
}

function renderOverview(main) {
  const p = profile();
  const name = firstName();
  const items = tracker.list();
  const activeItems = items.filter((t) => ACTIVE_TRACKER.includes(t.status || 'interested'));
  const quota = trackerQuota(ent());
  const apps = S.apps;
  const activeApps = (apps || []).filter((a) => ACTIVE_APPS.includes(a.status));
  const lp = launchpadSummary();
  const due = items.filter((t) => followUpState(t)).sort((a, b) => (dayDate(a.followUpAt) || 0) - (dayDate(b.followUpAt) || 0));
  const notes = (S.notes || []).slice(0, 6);
  const unread = (S.notes || []).filter((n) => !n.read).length;
  const rec = S.jobs ? recommendedJobs(6) : null;
  const needsProfile = !isStaffViewer() && (!(p.skills || []).length || !p.state);
  const browseHref = rec?.query ? `/jobs.html?${paramsFromQuery(rec.query)}` : '/jobs.html';

  main.innerHTML = `
    ${pageHeader(name ? `Welcome back, ${name}` : 'Welcome to Leta', 'Your jobs, applications and platform onboarding in one place.', `<a class="btn btn--secondary btn--sm show-sm-only" href="/calculator.html">${icon('i-calculator')}Check a ticket</a><a class="btn btn--primary btn--sm show-sm-only" href="/jobs.html">${icon('i-search')}Find work</a>`)}
    <div class="stack">
      ${checkoutNotice()}
      ${staffNotice()}
      ${suspendedNotice()}
      ${S.session?.emailVerified === false && !isStaffViewer() ? callout('warning', 'i-mail', 'Confirm your email', `We sent a link to ${S.session.user?.email || 'your inbox'}. Confirming keeps your account recoverable.`, '<div class="cluster cluster--sm mt-2"><button type="button" class="btn btn--secondary btn--sm" data-act="resend-verify">Resend email</button></div>') : ''}
      ${needsProfile ? callout('accent', 'i-target', 'Get better job matches', 'Add your skills and home state so we can recommend work that fits.', '<div class="cluster cluster--sm mt-2"><a class="btn btn--secondary btn--sm" href="#profile">Complete your profile</a></div>') : ''}
      <div class="stat-row tech-stats">
        <div class="stat"><p class="stat__label">Tracking</p><p class="stat__value">${activeItems.length}</p><p class="stat__meta">${quota.limit === Infinity ? `${items.length} total` : `${quota.used} of ${quota.limit} slots used`}</p></div>
        <div class="stat ${activeApps.length ? 'stat--accent' : ''}"><p class="stat__label">Leta applications</p><p class="stat__value">${apps === null ? '—' : activeApps.length}</p><p class="stat__meta"><a href="#applications">${apps === null ? 'Loading…' : 'View applications'}</a></p></div>
        <div class="stat"><p class="stat__label">Platforms approved</p><p class="stat__value">${lp.counts.approved}</p><p class="stat__meta">${lp.counts.in_progress ? `${lp.counts.in_progress} in progress` : '<a href="/launchpad.html">Start onboarding</a>'}</p></div>
        <div class="stat"><p class="stat__label">Saved jobs</p><p class="stat__value">${savedJobs.size}</p><p class="stat__meta"><a href="#saved">Open saved</a></p></div>
      </div>

      <section class="card stack" aria-labelledby="ov-rec">
        <div class="cluster cluster--between">
          <h3 class="card__title" id="ov-rec">${rec?.query && !rec.fallback ? 'Recommended for you' : 'New on Leta'}</h3>
          <a class="link-arrow text-sm" href="${esc(browseHref)}">${rec?.query && !rec.fallback ? 'All matches' : 'Browse all jobs'}</a>
        </div>
        ${rec?.fallback ? '<p class="text-sm text-muted">No open jobs match your skills and state right now — here’s what’s new instead.</p>' : ''}
        ${S.jobsSample ? '<p class="text-xs text-muted">Showing sample listings while the live feed connects.</p>' : ''}
        ${rec === null ? loadingHtml('Finding jobs for you…')
          : !rec.list.length ? emptyHtml({ iconName: 'i-search', title: 'No jobs to show yet', text: S.jobsErr ? 'We couldn’t load the job feed. Try again in a moment.' : 'New work is added throughout the day.', actions: '<a class="btn btn--primary btn--sm" href="/jobs.html">Open the job board</a>' })
          : `<ul class="job-list job-list--grid tech-jobs">${rec.list.map((j) => `<li>${jobCardHtml(j, { saved: savedJobs.has(j.id), compact: true, heading: 'h4' })}</li>`).join('')}</ul>`}
      </section>

      <div class="portal-grid portal-grid--2">
        <section class="card stack" aria-labelledby="ov-due">
          <div class="cluster cluster--between"><h3 class="card__title" id="ov-due">Follow-ups</h3><a class="link-arrow text-sm" href="#tracker">Tracker</a></div>
          ${!due.length
            ? `<p class="text-sm text-muted">${items.length ? 'Nothing due in the next two days.' : 'Add jobs you apply to on any platform and we’ll remind you when to follow up.'}</p>`
            : `<ul class="list-plain">${due.slice(0, 5).map((t) => `<li class="row-card"><div class="row-card__main"><span class="fw-600">${esc(t.title || 'Untitled')}</span><span class="text-xs text-muted">${esc(t.sourceName || '')}</span></div>${followUpBadge(t)}</li>`).join('')}</ul>`}
        </section>
        <section class="card stack" aria-labelledby="ov-notes">
          <div class="cluster cluster--between"><h3 class="card__title" id="ov-notes">Notifications${unread ? ` <span class="badge badge--accent">${unread} new</span>` : ''}</h3>
            ${unread ? '<button type="button" class="btn btn--ghost btn--sm" data-act="read-all">Mark all read</button>' : '<a class="link-arrow text-sm" href="#alerts">All</a>'}</div>
          ${S.notes === null ? loadingHtml('Loading…') : !notes.length ? '<p class="text-sm text-muted">You’re all caught up. Application updates and job alerts show up here.</p>' : notificationsListHtml(notes)}
        </section>
      </div>

      <section class="card stack" aria-labelledby="ov-lp">
        <div class="cluster cluster--between"><h3 class="card__title" id="ov-lp">Launchpad</h3><a class="link-arrow text-sm" href="#launchpad">Your progress</a></div>
        ${(() => {
          const cl = techChecklist();
          return `<p class="text-xs text-soft">${cl.doneCount}/${cl.totalCount} Leta readiness milestones complete · ${lp.counts.approved} platform${lp.counts.approved === 1 ? '' : 's'} approved</p>`;
        })()}
        ${lp.started.length ? launchpadRowsHtml(lp.started.slice(0, 4)) : `<p class="text-sm text-muted">Get approved on the platforms that send IT field work — Leta walks you through each signup.</p><div><a class="btn btn--secondary btn--sm" href="/launchpad.html">${icon('i-rocket')}Open Launchpad</a></div>`}
      </section>
    </div>`;
}

/* ------------------------------------------------------------------ tracker */

function trackerItems() {
  const all = tracker.list();
  const f = S.trackerFilter;
  if (f === 'all') return all;
  if (f === 'active') return all.filter((t) => ACTIVE_TRACKER.includes(t.status || 'interested'));
  if (f === 'due') return all.filter((t) => followUpState(t));
  return all.filter((t) => (t.status || 'interested') === f);
}

function statusSelectHtml(t, ctx) {
  const id = `ts-${ctx}-${t.id}`;
  return `<label class="visually-hidden" for="${esc(id)}">Status for ${esc(t.title || 'item')}</label>
    <select class="select select--sm" id="${esc(id)}" data-act="tracker-status" data-id="${esc(t.id)}" data-fk="${esc(id)}">
      ${TRACKER_STATUSES.map((s) => `<option value="${s.id}" ${s.id === (t.status || 'interested') ? 'selected' : ''}>${esc(s.label)}</option>`).join('')}
    </select>`;
}

function calcSummaryHtml(calc) {
  if (!calc || calc.effectiveHourly == null) return '';
  const tone = calc.verdict === 'take' ? 'success' : calc.verdict === 'pass' ? 'danger' : 'warning';
  const label = calc.verdict === 'take' ? 'Worth it' : calc.verdict === 'pass' ? 'Pass' : 'Negotiate';
  return `<span class="text-xs">${esc(formatMoney(calc.effectiveHourly))}/hr effective${calc.netAfterTax != null ? ` · ${esc(formatMoney(calc.netAfterTax, { cents: false }))} net` : ''}</span> <span class="badge badge--${tone}">${esc(label)}</span>`;
}

function trackerTitleHtml(t) {
  const url = safeUrl(t.url);
  if (url) return `<a class="fw-600" ${externalLinkAttrs(url)}>${esc(t.title || 'Untitled')}<span class="visually-hidden"> (opens ${esc(t.sourceName || 'source')} in a new tab)</span> ${icon('i-external', 'icon--sm')}</a>`;
  if (t.jobId) return `<a class="fw-600" href="/jobs.html#job=${encodeURIComponent(t.jobId)}">${esc(t.title || 'Untitled')}</a>`;
  return `<span class="fw-600">${esc(t.title || 'Untitled')}</span>`;
}

function trackerRowHtml(t) {
  return `<li class="row-card tracker-row">
    <div class="row-card__main">
      ${trackerTitleHtml(t)}
      <span class="text-xs text-muted">${esc(t.sourceName || 'Direct')} · updated ${esc(relativeTime(t.updatedAt || t.createdAt))}</span>
      ${calcSummaryHtml(t.calc) ? `<span>${calcSummaryHtml(t.calc)}</span>` : ''}
      ${t.notes ? `<span class="text-xs text-soft pre-line">${esc(truncate(t.notes, 200))}</span>` : ''}
      ${followUpBadge(t) ? `<span>${followUpBadge(t)}</span>` : ''}
    </div>
    <div class="row-card__actions">
      ${statusSelectHtml(t, 'l')}
      <button type="button" class="btn btn--ghost btn--sm" data-act="tracker-edit" data-id="${esc(t.id)}" data-fk="te-${esc(t.id)}">Edit<span class="visually-hidden">: ${esc(t.title || 'item')}</span></button>
      <button type="button" class="btn btn--ghost btn--sm btn--icon" data-act="tracker-delete" data-id="${esc(t.id)}" aria-label="Delete ${esc(t.title || 'item')}">${icon('i-x')}</button>
    </div>
  </li>`;
}

function trackerBoardHtml(items) {
  return `<div class="board tracker-board" role="list" aria-label="Tracker board">${TRACKER_STATUSES.map((s) => {
    const col = items.filter((t) => (t.status || 'interested') === s.id);
    return `<section class="board__col" role="listitem" aria-labelledby="col-${s.id}">
      <h3 class="board__title" id="col-${s.id}"><span>${esc(s.label)}</span><span class="badge badge--neutral">${col.length}</span></h3>
      ${col.length ? `<ul class="list-plain">${col.map((t) => `<li class="card card--flat tracker-card stack stack--xs">
        ${trackerTitleHtml(t)}
        <span class="text-xs text-muted">${esc(t.sourceName || 'Direct')}</span>
        ${calcSummaryHtml(t.calc) ? `<span>${calcSummaryHtml(t.calc)}</span>` : ''}
        ${followUpBadge(t) ? `<span>${followUpBadge(t)}</span>` : ''}
        <div class="cluster cluster--sm">${statusSelectHtml(t, 'b')}<button type="button" class="btn btn--ghost btn--sm" data-act="tracker-edit" data-id="${esc(t.id)}" data-fk="tbe-${esc(t.id)}">Edit<span class="visually-hidden">: ${esc(t.title || 'item')}</span></button></div>
      </li>`).join('')}</ul>` : '<p class="text-xs text-muted">Nothing here.</p>'}
    </section>`;
  }).join('')}</div>`;
}

function renderTracker(main) {
  const all = tracker.list();
  const quota = trackerQuota(ent());
  const full = quota.remaining <= 0;
  const view = S.trackerView === 'board' ? 'board' : 'list';
  const items = view === 'board' ? all : trackerItems();
  const filters = [['active', 'In play'], ['due', 'Follow-ups due'], ...TRACKER_STATUSES.filter((s) => !ACTIVE_TRACKER.includes(s.id)).map((s) => [s.id, s.label]), ['all', 'All']];
  main.innerHTML = `
    ${pageHeader('Application tracker', 'Every job you’re pursuing — on Leta or any other platform — with follow-up reminders.', `<button type="button" class="btn btn--primary btn--sm" data-act="tracker-add" ${full ? 'aria-describedby="tracker-quota"' : ''}>${icon('i-plus')}Add a job</button>`)}
    <div class="stack">
      ${staffNotice()}
      ${tracker.degraded ? callout('warning', 'i-wifi-off', 'Saved on this device only', 'We couldn’t reach your account, so changes are kept in this browser for now.') : ''}
      <div class="cluster cluster--between">
        <div class="segmented" role="group" aria-label="Tracker view">
          <button type="button" class="chip" data-act="tracker-view" data-view="list" aria-pressed="${view === 'list'}">${icon('i-list')}List</button>
          <button type="button" class="chip" data-act="tracker-view" data-view="board" aria-pressed="${view === 'board'}">${icon('i-grid')}Board</button>
        </div>
        <p class="text-sm text-muted" id="tracker-quota">${quota.limit === Infinity ? `${pluralize(all.length, 'item')} · unlimited on Pro` : `${quota.used} of ${quota.limit} free slots used`}</p>
      </div>
      ${full && quota.limit !== Infinity ? upsellProHtml(`Your free tracker holds ${quota.limit} items.`) : ''}
      ${view === 'list' ? `<div class="chip-scroller" role="group" aria-label="Filter tracker">${filters.map(([id, label]) => `<button type="button" class="chip chip--sm" data-act="tracker-filter" data-filter="${id}" aria-pressed="${S.trackerFilter === id}">${esc(label)}</button>`).join('')}</div>` : ''}
      ${!tracker.loaded ? loadingHtml('Loading your tracker…')
        : !all.length ? emptyHtml({ iconName: 'i-list', title: 'Your tracker is empty', text: 'Log jobs you apply to anywhere — Field Nation, WorkMarket, a direct client — or save a ticket from the profit calculator.', actions: `<button type="button" class="btn btn--primary btn--sm" data-act="tracker-add">Add a job</button><a class="btn btn--secondary btn--sm" href="/calculator.html">Open calculator</a>` })
        : view === 'board' ? trackerBoardHtml(items)
        : !items.length ? `<p class="text-sm text-muted">Nothing matches this filter. <button type="button" class="btn btn--link btn--sm" data-act="tracker-filter" data-filter="all">Show all</button></p>`
        : `<div class="card"><ul class="list-plain tracker-list">${items.map(trackerRowHtml).join('')}</ul></div>`}
    </div>`;
}

function trackerForm(item) {
  const sourceNames = [...new Set(SOURCES.filter((s) => s.id !== 'leta').map((s) => s.name))].sort((a, b) => a.localeCompare(b));
  const t = item || { status: 'interested' };
  return `<form class="form-grid" id="tracker-form" data-form="tracker" novalidate>
    <div class="callout callout--danger field--full" data-form-error role="alert" tabindex="-1" hidden></div>
    <div class="field field--full"><label class="field__label" for="tr-title">Job title</label><input class="input" id="tr-title" name="title" maxlength="200" required value="${esc(t.title || '')}" aria-describedby="tr-title-error" /><p class="field__error" id="tr-title-error">Enter a title.</p></div>
    <div class="field"><label class="field__label" for="tr-source">Platform or client</label><input class="input" id="tr-source" name="sourceName" maxlength="120" list="tr-sources" value="${esc(t.sourceName || '')}" placeholder="e.g. Field Nation" autocomplete="off" /><datalist id="tr-sources">${sourceNames.map((n) => `<option value="${esc(n)}"></option>`).join('')}</datalist></div>
    <div class="field"><label class="field__label" for="tr-status">Status</label><select class="select" id="tr-status" name="status">${TRACKER_STATUSES.map((s) => `<option value="${s.id}" ${s.id === (t.status || 'interested') ? 'selected' : ''}>${esc(s.label)}</option>`).join('')}</select></div>
    <div class="field field--full"><label class="field__label" for="tr-url">Link <span class="field__optional">(optional)</span></label><input class="input" id="tr-url" name="url" type="url" inputmode="url" maxlength="2000" value="${esc(t.url || '')}" placeholder="https://" aria-describedby="tr-url-error" /><p class="field__error" id="tr-url-error">Use a full https:// link.</p></div>
    <div class="field"><label class="field__label" for="tr-follow">Follow up on <span class="field__optional">(optional)</span></label><input class="input" id="tr-follow" name="followUpAt" type="date" value="${esc(dayInput(t.followUpAt))}" /></div>
    <div class="field field--full"><label class="field__label" for="tr-notes">Notes <span class="field__optional">(optional)</span></label><textarea class="textarea" id="tr-notes" name="notes" rows="3" maxlength="2000">${esc(t.notes || '')}</textarea></div>
  </form>`;
}

function openTrackerDialog(id = null) {
  const item = id ? tracker.get(id) : null;
  if (!item) {
    const quota = trackerQuota(ent());
    if (quota.remaining <= 0) {
      const dlg = openModal({ title: 'Your tracker is full', body: upsellProHtml(`The free plan tracks up to ${quota.limit} jobs. Remove one you’re done with, or go Pro for unlimited.`) });
      dlg.body.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-act="checkout"]');
        if (btn) checkout(btn.dataset.plan, btn);
        if (e.target.closest('a[href^="#"]')) dlg.close();
      });
      return;
    }
  }
  const dlg = openModal({
    title: item ? 'Edit tracked job' : 'Track a job',
    body: trackerForm(item),
    foot: `<button type="button" class="btn btn--secondary" data-close>Cancel</button><button type="submit" class="btn btn--primary" form="tracker-form">${item ? 'Save changes' : 'Add to tracker'}</button>`,
  });
  const form = dlg.body.querySelector('form');
  form.querySelector('#tr-title').focus();
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    const title = String(fd.get('title') || '').trim().slice(0, 200);
    const rawUrl = String(fd.get('url') || '').trim();
    const url = rawUrl ? safeUrl(rawUrl) : null;
    let ok = true;
    for (const f of form.querySelectorAll('.field.is-invalid')) f.classList.remove('is-invalid');
    if (!title) {
      form.querySelector('#tr-title').closest('.field').classList.add('is-invalid');
      ok = false;
    }
    if (rawUrl && !url) {
      form.querySelector('#tr-url').closest('.field').classList.add('is-invalid');
      ok = false;
    }
    if (!ok) {
      form.querySelector('.is-invalid input')?.focus();
      return;
    }
    const sourceName = String(fd.get('sourceName') || '').trim().slice(0, 120);
    const known = SOURCES.find((s) => s.name.toLowerCase() === sourceName.toLowerCase());
    const status = TRACKER_STATUSES.some((s) => s.id === fd.get('status')) ? String(fd.get('status')) : 'interested';
    const followUpAt = /^\d{4}-\d{2}-\d{2}$/.test(String(fd.get('followUpAt') || '')) ? String(fd.get('followUpAt')) : null;
    const data = {
      title,
      sourceId: known?.id || item?.sourceId || 'direct',
      sourceName: known?.name || sourceName || 'Direct client',
      url,
      status,
      followUpAt,
      notes: String(fd.get('notes') || '').trim().slice(0, 2000),
    };
    const btn = dlg.foot.querySelector('[type="submit"]');
    setBusy(btn, true);
    try {
      if (item) await tracker.put(item.id, data);
      else await tracker.add(data);
      dlg.close();
      toast(item ? 'Saved.' : 'Added to your tracker.', { type: 'success' });
    } catch (err) {
      const box = form.querySelector('[data-form-error]');
      box.innerHTML = `${icon('i-alert')}<div class="callout__body"><p>${esc(friendlyError(err))}</p></div>`;
      box.hidden = false;
      box.focus();
      setBusy(btn, false);
    }
  });
}

/* ------------------------------------------------------------------ applications */

function appsFiltered() {
  const list = S.apps || [];
  switch (S.appFilter) {
    case 'active':
      return list.filter((a) => ACTIVE_APPS.includes(a.status));
    case 'hired':
      return list.filter((a) => a.status === 'hired');
    case 'closed':
      return list.filter((a) => ['declined', 'withdrawn'].includes(a.status));
    default:
      return list;
  }
}

function applicationHtml(a) {
  const canWithdraw = ACTIVE_APPS.includes(a.status);
  const history = Array.isArray(a.history) ? a.history : [];
  return `<li class="card stack stack--sm">
    <div class="cluster cluster--between">
      <a class="fw-600" href="/jobs.html#job=${encodeURIComponent(a.jobId || '')}">${esc(a.jobTitle || 'Job')}</a>
      ${statusBadge(a.status)}
    </div>
    <p class="text-xs text-muted">Applied ${esc(relativeTime(a.createdAt))}${a.updatedAt && a.status !== 'submitted' ? ` · updated ${esc(relativeTime(a.updatedAt))}` : ''}${a.rate != null ? ` · your rate ${esc(formatMoney(a.rate))}` : ''}</p>
    ${a.note ? `<p class="text-sm text-soft pre-line">${esc(truncate(a.note, 400))}</p>` : ''}
    ${a.availability ? `<p class="text-xs text-muted">Availability: ${esc(a.availability)}</p>` : ''}
    ${a.status === 'hired' ? callout('success', 'i-check-circle', 'You got the job', 'The client will contact you with next steps. Keep an eye on your email and phone.') : ''}
    <div class="cluster cluster--between">
      ${history.length > 1 ? `<details class="text-xs"><summary>History</summary><ol class="list-plain mt-2">${history.map((h) => `<li>${esc(String(h.status || '').replace(/_/g, ' '))} · ${esc(formatDate(h.at))}${h.by ? ` · by ${esc(h.by)}` : ''}</li>`).join('')}</ol></details>` : '<span></span>'}
      ${canWithdraw && !isStaffViewer() ? `<button type="button" class="btn btn--ghost btn--sm" data-act="withdraw" data-id="${esc(a.id)}">Withdraw<span class="visually-hidden">: ${esc(a.jobTitle || 'application')}</span></button>` : ''}
    </div>
  </li>`;
}

function renderApplications(main) {
  const apps = S.apps;
  const list = appsFiltered();
  const all = apps || [];
  const counts = {
    active: all.filter((a) => ACTIVE_APPS.includes(a.status)).length,
    hired: all.filter((a) => a.status === 'hired').length,
    closed: all.filter((a) => ['declined', 'withdrawn'].includes(a.status)).length,
    all: all.length,
  };
  main.innerHTML = `
    ${pageHeader('Leta applications', 'Jobs you applied to directly on Leta. Applications on other platforms live in your tracker.', '<a class="btn btn--secondary btn--sm" href="/jobs.html?apply=leta">Find Leta jobs</a>')}
    <div class="stack">
      ${staffNotice()}
      ${suspendedNotice()}
      ${S.appsErr ? callout('danger', 'i-alert', '', listError(S.appsErr, 'applications')) : ''}
      <div class="chip-scroller" role="group" aria-label="Filter applications">${APP_FILTERS.map(([id, label]) => `<button type="button" class="chip chip--sm" data-act="app-filter" data-filter="${id}" aria-pressed="${S.appFilter === id}">${esc(label)}${apps ? ` <span class="chip__count">${counts[id]}</span>` : ''}</button>`).join('')}</div>
      ${apps === null ? loadingHtml('Loading your applications…')
        : !apps.length && !S.appsErr ? emptyHtml({ iconName: 'i-briefcase', title: 'No Leta applications yet', text: 'Jobs marked “Apply in Leta” on the board take your application right here — no extra account needed.', actions: '<a class="btn btn--primary btn--sm" href="/jobs.html?apply=leta">Browse Leta jobs</a>' })
        : !list.length ? '<p class="text-sm text-muted">Nothing in this view.</p>'
        : `<ul class="list-plain">${list.map(applicationHtml).join('')}</ul>`}
    </div>`;
}

async function withdraw(btn) {
  const a = (S.apps || []).find((x) => x.id === btn.dataset.id);
  if (!a) return;
  const ok = await confirmDialog({ title: 'Withdraw this application?', message: `The client will see that you withdrew from “${a.jobTitle || 'this job'}”. You can apply again later if it’s still open.`, confirmLabel: 'Withdraw', danger: true });
  if (!ok) return;
  setBusy(btn, true);
  try {
    const fb = S.fb || (await getFirebase());
    await fb.callable('updateApplication')({ applicationId: a.id, status: 'withdrawn' });
    toast('Application withdrawn.', { type: 'success' });
  } catch (err) {
    toastError(err);
    if (btn.isConnected) setBusy(btn, false);
  }
}

/* ------------------------------------------------------------------ saved */

function renderSaved(main) {
  const saved = savedJobs.list();
  const byId = new Map((S.jobs || []).map((j) => [j.id, j]));
  main.innerHTML = `
    ${pageHeader('Saved jobs', 'Jobs you bookmarked on the board.', '<a class="btn btn--secondary btn--sm" href="/jobs.html">Browse jobs</a>')}
    <div class="stack">
      ${staffNotice()}
      ${!savedJobs.loaded ? loadingHtml('Loading saved jobs…')
        : !saved.length ? emptyHtml({ iconName: 'i-bookmark', title: 'No saved jobs yet', text: 'Tap the bookmark on any job to keep it here.', actions: '<a class="btn btn--primary btn--sm" href="/jobs.html">Find work</a>' })
        : `<ul class="job-list job-list--grid tech-jobs">${saved.map((s) => {
          const job = byId.get(s.jobId || s.id);
          if (job) return `<li>${jobCardHtml(job, { saved: true, compact: true, heading: 'h3' })}</li>`;
          return `<li class="card stack stack--sm">
            <a class="fw-600" href="/jobs.html#job=${encodeURIComponent(s.jobId || s.id)}">${esc(s.title || 'Saved job')}</a>
            <p class="text-xs text-muted">${esc(s.sourceName || '')}${s.savedAt ? ` · saved ${esc(relativeTime(s.savedAt))}` : ''}${S.jobs ? ' · may be closed' : ''}</p>
            <div><button type="button" class="btn btn--ghost btn--sm" data-act="unsave" data-id="${esc(s.id)}">Remove<span class="visually-hidden">: ${esc(s.title || 'saved job')}</span></button></div>
          </li>`;
        }).join('')}</ul>`}
    </div>`;
}

/* ------------------------------------------------------------------ launchpad */

function launchpadRowsHtml(rows) {
  return `<ul class="list-plain">${rows.map(({ s, p, regionMatch, matchReason }) => {
    const steps = s.onboarding?.steps || [];
    const done = p.stepsDone.filter((i) => i < steps.length).length;
    const pct = steps.length ? Math.round((done / steps.length) * 100) : 0;
    const nextIdx = steps.findIndex((_, i) => !p.stepsDone.includes(i));
    const status = p.status === 'not_started' && done ? 'in_progress' : p.status;
    return `<li class="stack stack--xs">
      <div class="cluster cluster--between"><div class="cluster cluster--xs"><a class="fw-600" href="/launchpad.html#${encodeURIComponent(s.id)}">${esc(s.name)}</a>${regionMatch ? `<span class="badge badge--accent">${esc(matchReason)}</span>` : ''}</div><span class="badge badge--${LP_TONE[status] || 'neutral'}">${esc(LP_LABEL[status] || status)}</span></div>
      <div class="progress" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100" aria-label="${esc(s.name)} onboarding"><span class="progress__bar" style="--value:${pct}%"></span></div>
      <p class="progress-label text-xs text-muted"><span>${done}/${steps.length} steps</span>${status !== 'approved' && nextIdx >= 0 ? `<span>Next: ${esc(truncate(steps[nextIdx].title || `Step ${nextIdx + 1}`, 60))}</span>` : ''}</p>
    </li>`;
  }).join('')}</ul>`;
}

function renderLaunchpad(main) {
  const lp = launchpadSummary();
  const cl = techChecklist();
  const userState = profile().state || null;
  const pct = cl.totalCount ? Math.round((cl.doneCount / cl.totalCount) * 100) : 0;
  const suggestions = lp.ranked.filter((r) => !lp.started.some((x) => x.s.id === r.source.id)).slice(0, 6);
  main.innerHTML = `
    ${pageHeader('Launchpad progress', 'Your 1099 readiness milestones and platform onboarding prioritized for your profile.', `<a class="btn btn--primary btn--sm" href="/launchpad.html?for=tech">${icon('i-rocket')}Open Launchpad</a>`)}
    <div class="stack">
      <div class="stat-row tech-stats">
        <div class="stat"><p class="stat__label">Readiness</p><p class="stat__value">${cl.doneCount}/${cl.totalCount}</p><p class="stat__meta">${pct}% complete</p></div>
        <div class="stat"><p class="stat__label">Approved</p><p class="stat__value">${lp.counts.approved}</p></div>
        <div class="stat"><p class="stat__label">In progress</p><p class="stat__value">${lp.counts.in_progress}</p></div>
        <div class="stat"><p class="stat__label">Platforms</p><p class="stat__value">${lp.sources.length}</p><p class="stat__meta">${userState ? `Prioritized for ${esc(userState)}` : '<a href="#profile">Add state</a>'}</p></div>
      </div>
      <section class="card stack" aria-labelledby="lp-ready">
        <div class="cluster cluster--between"><h3 class="card__title" id="lp-ready">${esc(cl.title)}</h3><span class="badge badge--accent">${cl.doneCount}/${cl.totalCount} complete</span></div>
        <div class="progress" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100" aria-label="1099 readiness"><span class="progress__bar" style="--value:${pct}%"></span></div>
        <ul class="lp-checklist">
          ${cl.items.map((item) => `
            <li class="lp-checklist__item">
              <div class="stack stack--xs" style="min-width:0">
                <span class="text-sm fw-600">${item.done ? '✓ ' : ''}${esc(item.title)}</span>
                <span class="text-xs text-muted">${esc(item.detail)}</span>
              </div>
              ${item.done ? '<span class="badge badge--success">Done</span>' : `<a class="btn btn--secondary btn--sm" href="${esc(techPortalHref(item.webHref))}">${esc(item.actionLabel)}</a>`}
            </li>
          `).join('')}
        </ul>
      </section>
      <section class="card stack" aria-labelledby="lp-started">
        <h3 class="card__title" id="lp-started">Your platforms</h3>
        ${!launchpad.loaded ? loadingHtml('Loading…') : lp.started.length ? launchpadRowsHtml(lp.started) : '<p class="text-sm text-muted">You haven’t started any platform yet. Pick one below — each has a step-by-step checklist.</p>'}
      </section>
      ${suggestions.length ? `<section class="card stack" aria-labelledby="lp-next">
        <h3 class="card__title" id="lp-next">Recommended for ${userState ? esc(userState) : 'you'}</h3>
        <ul class="list-plain">${suggestions.map(({ source: s, regionMatch, matchReason }) => `<li class="row-card"><div class="row-card__main"><div class="cluster cluster--xs"><a class="fw-600" href="/launchpad.html#${encodeURIComponent(s.id)}">${esc(s.name)}</a>${regionMatch ? `<span class="badge badge--accent">${esc(matchReason)}</span>` : ''}</div><span class="text-xs text-muted">${pluralize((s.onboarding?.steps || []).length, 'step')}${s.onboarding?.typicalApprovalTime ? ` · approval ${esc(s.onboarding.typicalApprovalTime)}` : ''}</span></div><a class="btn btn--secondary btn--sm" href="/launchpad.html#${encodeURIComponent(s.id)}">Start<span class="visually-hidden"> ${esc(s.name)}</span></a></li>`).join('')}</ul>
      </section>` : ''}
      <p class="text-xs text-muted">Leta never logs in to other platforms for you — you sign up yourself and tick off steps here.</p>
    </div>`;
}

/* ------------------------------------------------------------------ alerts & notifications */

function alertRowHtml(a) {
  const q = { ...emptyQuery(), ...(a.query || {}) };
  const href = `/jobs.html?${paramsFromQuery(q)}`;
  const switchId = `al-${a.id}`;
  return `<li class="row-card">
    <div class="row-card__main">
      <span class="fw-600">${esc(a.name || 'Saved search')}</span>
      <span class="text-xs text-muted">${esc(describeQuery(q))} · ${a.channel === 'email' ? 'email' : 'in-app'}</span>
    </div>
    <div class="row-card__actions">
      <label class="switch"><input type="checkbox" role="switch" class="switch__input" id="${esc(switchId)}" data-act="alert-toggle" data-id="${esc(a.id)}" data-fk="${esc(switchId)}" ${a.active !== false ? 'checked' : ''} /><span class="switch__track"></span><span class="visually-hidden">Alerts on for ${esc(a.name || 'saved search')}</span></label>
      <a class="btn btn--ghost btn--sm" href="${esc(href)}">Matches</a>
      <button type="button" class="btn btn--ghost btn--sm" data-act="alert-edit" data-id="${esc(a.id)}">Edit<span class="visually-hidden">: ${esc(a.name || 'saved search')}</span></button>
      <button type="button" class="btn btn--ghost btn--sm btn--icon" data-act="alert-delete" data-id="${esc(a.id)}" aria-label="Delete ${esc(a.name || 'saved search')}">${icon('i-x')}</button>
    </div>
  </li>`;
}

function renderAlerts(main) {
  const list = alerts.list();
  const quota = alertQuota(ent());
  const notes = S.notes || [];
  const unread = notes.filter((n) => !n.read).length;
  main.innerHTML = `
    ${pageHeader('Alerts & notifications', 'Saved searches tell you when new jobs match. Updates on your applications land here too.', `<button type="button" class="btn btn--primary btn--sm" data-act="alert-add">${icon('i-plus')}New alert</button>`)}
    <div class="stack">
      ${staffNotice()}
      <section class="card stack" aria-labelledby="al-title">
        <div class="cluster cluster--between"><h3 class="card__title" id="al-title">Saved searches</h3><span class="text-sm text-muted">${quota.used} of ${limitLabel(quota.limit)} used</span></div>
        ${!alerts.loaded ? loadingHtml('Loading…')
          : !list.length ? `<p class="text-sm text-muted">No saved searches yet. Create one here, or filter the <a href="/jobs.html">job board</a> and choose “Save search”.</p>`
          : `<ul class="list-plain">${list.map(alertRowHtml).join('')}</ul>`}
        ${quota.remaining <= 0 && !isPro() ? upsellProHtml(`Free accounts get ${quota.limit} saved search.`) : ''}
      </section>
      <section class="card stack" aria-labelledby="nt-title">
        <div class="cluster cluster--between"><h3 class="card__title" id="nt-title">Notifications${unread ? ` <span class="badge badge--accent">${unread} new</span>` : ''}</h3>${unread ? '<button type="button" class="btn btn--ghost btn--sm" data-act="read-all">Mark all read</button>' : ''}</div>
        ${S.notes === null ? loadingHtml('Loading…') : !notes.length ? '<p class="text-sm text-muted">No notifications yet.</p>' : notificationsListHtml(notes, { withDelete: true })}
      </section>
    </div>`;
}

function alertForm(a) {
  const q = { ...emptyQuery(), ...(a?.query || {}) };
  const state = q.states?.[0] || profile().state || '';
  return `<form class="form-grid" id="alert-form" novalidate>
    <div class="callout callout--danger field--full" data-form-error role="alert" tabindex="-1" hidden></div>
    <div class="field field--full"><label class="field__label" for="al-name">Name</label><input class="input" id="al-name" name="name" maxlength="80" required value="${esc(a?.name || '')}" placeholder="e.g. Cabling gigs in Virginia" aria-describedby="al-name-error" /><p class="field__error" id="al-name-error">Give this alert a name.</p></div>
    <div class="field field--full"><label class="field__label" for="al-q">Keywords <span class="field__optional">(optional)</span></label><input class="input" id="al-q" name="q" maxlength="120" value="${esc(q.q || '')}" placeholder="e.g. Meraki, smart hands" /></div>
    <fieldset class="field field--full tech-fieldset"><legend class="field__label">Skills <span class="field__optional">(any of)</span></legend>
      <div class="check-group check-group--grid">${SKILLS.map((s) => `<label class="check"><input type="checkbox" name="skills" value="${esc(s.id)}" ${q.skills.includes(s.id) ? 'checked' : ''} /><span class="check__text">${esc(s.label)}</span></label>`).join('')}</div>
    </fieldset>
    <div class="field"><label class="field__label" for="al-state">State</label><select class="select" id="al-state" name="state"><option value="">Anywhere</option>${Object.entries(US_STATES).map(([abbr, n]) => `<option value="${abbr}" ${abbr === state ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select></div>
    <div class="field"><label class="field__label" for="al-min">Minimum $/hr <span class="field__optional">(optional)</span></label><input class="input" id="al-min" name="minHourly" type="number" inputmode="decimal" min="0" max="500" step="1" value="${q.minHourly ?? ''}" /></div>
    <div class="field field--full"><label class="check"><input type="checkbox" name="remote" ${q.remote ? 'checked' : ''} /><span class="check__text">Include remote jobs</span></label></div>
    <fieldset class="field field--full tech-fieldset"><legend class="field__label">Notify me</legend>
      <div class="check-group">
        <label class="check"><input type="radio" name="channel" value="in_app" ${a?.channel !== 'email' ? 'checked' : ''} /><span class="check__text">In my Leta portal</span></label>
        <label class="check"><input type="radio" name="channel" value="email" ${a?.channel === 'email' ? 'checked' : ''} /><span class="check__text">By email</span></label>
      </div>
    </fieldset>
  </form>`;
}

function openAlertDialog(id = null) {
  const existing = id ? alerts.get(id) : null;
  if (!existing) {
    const quota = alertQuota(ent());
    if (quota.remaining <= 0) {
      const dlg = openModal({ title: 'You’ve used your saved searches', body: upsellProHtml(`Your plan includes ${limitLabel(quota.limit)} saved search${quota.limit === 1 ? '' : 'es'}. Delete one, or go Pro for up to ${limitFor({ plan: 'pro', status: 'active' }, 'savedSearches')}.`) });
      dlg.body.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-act="checkout"]');
        if (btn) checkout(btn.dataset.plan, btn);
        if (e.target.closest('a[href^="#"]')) dlg.close();
      });
      return;
    }
  }
  const dlg = openModal({
    title: existing ? 'Edit alert' : 'New job alert',
    body: alertForm(existing),
    foot: `<button type="button" class="btn btn--secondary" data-close>Cancel</button><button type="submit" class="btn btn--primary" form="alert-form">${existing ? 'Save alert' : 'Create alert'}</button>`,
  });
  const form = dlg.body.querySelector('form');
  form.querySelector('#al-name').focus();
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    const name = String(fd.get('name') || '').trim().slice(0, 80);
    const nameField = form.querySelector('#al-name').closest('.field');
    nameField.classList.toggle('is-invalid', !name);
    if (!name) {
      form.querySelector('#al-name').focus();
      return;
    }
    const state = String(fd.get('state') || '');
    const min = Number(fd.get('minHourly'));
    const query = {
      ...emptyQuery(),
      ...(existing?.query || {}),
      q: String(fd.get('q') || '').trim().slice(0, 120),
      skills: fd.getAll('skills').map(String).filter((s) => SKILLS.some((k) => k.id === s)),
      states: US_STATES[state] ? [state] : [],
      remote: fd.get('remote') === 'on',
      minHourly: Number.isFinite(min) && min > 0 ? Math.min(500, Math.round(min)) : null,
    };
    const channel = fd.get('channel') === 'email' ? 'email' : 'in_app';
    const btn = dlg.foot.querySelector('[type="submit"]');
    setBusy(btn, true);
    try {
      if (existing) await alerts.put(existing.id, { name, query, channel });
      else await alerts.add({ name, query, active: true, channel });
      dlg.close();
      toast(existing ? 'Alert saved.' : 'Alert created. We’ll notify you when new jobs match.', { type: 'success' });
    } catch (err) {
      const box = form.querySelector('[data-form-error]');
      box.innerHTML = `${icon('i-alert')}<div class="callout__body"><p>${esc(friendlyError(err))}</p></div>`;
      box.hidden = false;
      box.focus();
      setBusy(btn, false);
    }
  });
}

async function markRead(ids) {
  if (!ids.length) return;
  try {
    const fb = S.fb || (await getFirebase());
    // Rules: owner may change only read/readAt on notifications.
    await Promise.all(ids.map((id) => fb.updateDoc(fb.doc(fb.db, 'users', S.uid, 'notifications', id), { read: true, readAt: fb.serverTimestamp() })));
  } catch (err) {
    console.warn('[tech] mark read', err);
  }
}

async function deleteNotification(id) {
  try {
    const fb = S.fb || (await getFirebase());
    await fb.deleteDoc(fb.doc(fb.db, 'users', S.uid, 'notifications', id));
  } catch (err) {
    toastError(err);
  }
}

/* ------------------------------------------------------------------ profile */

function renderProfile(main) {
  const p = profile();
  const skills = Array.isArray(p.skills) ? p.skills : [];
  const readOnly = isStaffViewer();
  const vetting = p.vetting?.status;
  main.innerHTML = `
    ${pageHeader('Profile & skills', 'Used to recommend jobs and shown to clients when you apply through Leta.')}
    <div class="stack">
      ${staffNotice()}
      <form class="card card--pad-lg tech-profile" data-form="profile" novalidate>
        <fieldset class="tech-fieldset" ${readOnly ? 'disabled' : ''}>
          <legend class="visually-hidden">Your profile</legend>
          <div class="form-grid">
            <div class="field"><label class="field__label" for="pf-name">Your name</label><input class="input" id="pf-name" name="displayName" maxlength="120" autocomplete="name" required value="${esc(p.displayName || S.session?.user?.displayName || '')}" aria-describedby="pf-name-error" /><p class="field__error" id="pf-name-error">Enter your name.</p></div>
            <div class="field"><label class="field__label" for="pf-phone">Phone <span class="field__optional">(optional)</span></label><input class="input" id="pf-phone" name="phone" type="tel" maxlength="30" autocomplete="tel" value="${esc(p.phone || '')}" aria-describedby="pf-phone-help" /><p class="field__help" id="pf-phone-help">Shared with a client only after they hire you.</p></div>
            <div class="field"><label class="field__label" for="pf-state">Home state</label><select class="select" id="pf-state" name="state" autocomplete="address-level1"><option value="">Choose a state</option>${Object.entries(US_STATES).map(([abbr, n]) => `<option value="${abbr}" ${abbr === p.state ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select></div>
            <div class="field"><label class="field__label" for="pf-zip">ZIP code</label><input class="input" id="pf-zip" name="zip" inputmode="numeric" maxlength="5" pattern="[0-9]{5}" autocomplete="postal-code" value="${esc(p.zip || '')}" aria-describedby="pf-zip-error" /><p class="field__error" id="pf-zip-error">Use a 5-digit ZIP code.</p></div>
            <div class="field"><label class="field__label" for="pf-radius">How far will you travel?</label><select class="select" id="pf-radius" name="radiusMiles">${RADIUS_OPTIONS.map((r) => `<option value="${r}" ${Number(p.radiusMiles || 50) === r ? 'selected' : ''}>${r} miles</option>`).join('')}</select></div>
            <div class="field"><span class="field__label">Email</span><p class="text-sm">${esc(S.session?.user?.email || '')} ${S.session?.emailVerified ? '<span class="badge badge--success">Confirmed</span>' : '<span class="badge badge--warning">Not confirmed</span>'}</p></div>
            <fieldset class="field field--full tech-fieldset"><legend class="field__label">Skills</legend>
              <p class="field__help">Pick everything you’re comfortable doing on site.</p>
              <div class="check-group check-group--grid">${SKILLS.map((s) => `<label class="check"><input type="checkbox" name="skills" value="${esc(s.id)}" ${skills.includes(s.id) ? 'checked' : ''} /><span class="check__text">${esc(s.label)}</span></label>`).join('')}</div>
            </fieldset>
            <div class="field field--full"><label class="field__label" for="pf-bio">About you <span class="field__optional">(optional)</span></label><textarea class="textarea" id="pf-bio" name="bio" rows="4" maxlength="1000" aria-describedby="pf-bio-help">${esc(p.bio || '')}</textarea><p class="field__help" id="pf-bio-help">Certifications, years in the field, tools you bring. Up to 1,000 characters.</p></div>
            <p class="field__error field--full" data-profile-error role="alert"></p>
            <div class="form-actions"><button type="submit" class="btn btn--primary">Save profile</button></div>
          </div>
        </fieldset>
      </form>
      <section class="card stack" aria-labelledby="pf-ver">
        <h3 class="card__title" id="pf-ver">Leta Verified</h3>
        ${isVerified() ? `<p class="cluster cluster--sm"><span class="badge badge--success">${icon('i-shield', 'icon--sm')}Verified technician</span><span class="text-sm text-muted">Clients see this badge on your applications.</span></p>`
          : vetting === 'requested' || vetting === 'in_review' ? '<p class="text-sm">Your verification review is in progress. We’ll notify you here when it’s done.</p>'
          : `<p class="text-sm text-soft">A verified badge tells clients your identity and credentials were checked by Leta staff.</p><div><a class="btn btn--secondary btn--sm" href="#billing">Get verified</a></div>`}
      </section>
    </div>`;
}

async function saveProfile(form) {
  const fd = new FormData(form);
  const err = form.querySelector('[data-profile-error]');
  err.classList.remove('is-visible');
  for (const f of form.querySelectorAll('.field.is-invalid')) f.classList.remove('is-invalid');
  const displayNameVal = String(fd.get('displayName') || '').trim().slice(0, 120);
  const zip = String(fd.get('zip') || '').trim();
  let ok = true;
  if (!displayNameVal) {
    form.querySelector('#pf-name').closest('.field').classList.add('is-invalid');
    ok = false;
  }
  if (zip && !/^\d{5}$/.test(zip)) {
    form.querySelector('#pf-zip').closest('.field').classList.add('is-invalid');
    ok = false;
  }
  if (!ok) {
    form.querySelector('.field.is-invalid input')?.focus();
    return;
  }
  const state = String(fd.get('state') || '');
  const radius = Number(fd.get('radiusMiles'));
  const btn = form.querySelector('button[type="submit"]');
  setBusy(btn, true);
  try {
    const fb = S.fb || (await getFirebase());
    // Only non-protected profile fields (firestore.rules protectedUserFields()).
    await fb.updateDoc(fb.doc(fb.db, 'users', S.uid), {
      displayName: displayNameVal,
      phone: String(fd.get('phone') || '').trim().slice(0, 30),
      state: US_STATES[state] ? state : null,
      zip: zip || null,
      radiusMiles: RADIUS_OPTIONS.includes(radius) ? radius : 50,
      skills: fd.getAll('skills').map(String).filter((s) => SKILLS.some((k) => k.id === s)),
      bio: String(fd.get('bio') || '').trim().slice(0, 1000),
      updatedAt: fb.serverTimestamp(),
    });
    toast('Profile saved.', { type: 'success' });
    refreshSession().catch(() => {});
  } catch (e) {
    err.textContent = String(e?.code || '').includes('not-found') ? 'Your profile record is missing. Contact support and we’ll fix it.' : friendlyError(e);
    err.classList.add('is-visible');
  } finally {
    if (btn.isConnected) setBusy(btn, false);
  }
}

/* ------------------------------------------------------------------ billing */

function renderBilling(main) {
  const e = ent();
  const pro = isPro();
  const monthly = PLANS.tech_pro_monthly;
  const yearly = PLANS.tech_pro_yearly;
  const badge = PLANS.verified_badge;
  const savePct = Math.round((1 - yearly.price / (monthly.price * 12)) * 100);
  const vetting = profile().vetting?.status;
  const verifiedState = isVerified() ? 'verified' : vetting === 'requested' || vetting === 'in_review' ? 'review' : (e?.addOns || []).some((a) => a?.plan === 'verified_review') ? 'review' : null;
  main.innerHTML = `
    ${pageHeader('Plan & billing', 'Leta is free for technicians. Pro adds unlimited tracking and more saved-search alerts.')}
    <div class="stack">
      ${checkoutNotice()}
      ${staffNotice()}
      ${e?.plan === 'pro' && !pro ? callout('warning', 'i-alert', 'Your Pro plan isn’t active', `Status: ${e.status || 'unknown'}. Update your payment method to keep Pro features.`, '<div class="cluster cluster--sm mt-2"><button type="button" class="btn btn--secondary btn--sm" data-act="portal">Update payment</button></div>') : ''}
      <div class="pricing">
        <article class="price-card${pro ? '' : ' price-card--featured'}">
          ${pro ? '' : '<span class="price-card__ribbon">Current plan</span>'}
          <h3 class="price-card__name">${esc(PLANS.tech_free.name)}</h3>
          <p class="price-card__price"><span class="price-card__amount">$0</span></p>
          <ul class="price-card__features"><li>Every job source in one feed</li><li>Track up to ${limitFor(null, 'trackerItems')} jobs</li><li>${limitFor(null, 'savedSearches')} saved search</li><li>Profit calculator &amp; Launchpad</li></ul>
        </article>
        <article class="price-card${pro ? ' price-card--featured' : ''}">
          ${pro ? '<span class="price-card__ribbon">Current plan</span>' : ''}
          <h3 class="price-card__name">${esc(monthly.name)}</h3>
          <p class="price-card__price"><span class="price-card__amount">$${monthly.price}</span><span class="price-card__period">/month</span></p>
          <ul class="price-card__features"><li>Unlimited tracker</li><li>Up to ${limitFor({ plan: 'pro', status: 'active' }, 'savedSearches')} saved searches with alerts</li><li>Saved calculator history</li><li>Priority for Leta dispatch work</li></ul>
          <div class="price-card__cta stack stack--sm">${pro
            ? '<button type="button" class="btn btn--secondary" data-act="portal">Manage billing</button>'
            : `<button type="button" class="btn btn--primary" data-act="checkout" data-plan="tech_pro_monthly">Go Pro — $${monthly.price}/mo</button><button type="button" class="btn btn--secondary" data-act="checkout" data-plan="tech_pro_yearly">Yearly — $${yearly.price}/yr (save ${savePct}%)</button>`}</div>
          ${pro && e?.currentPeriodEnd ? `<p class="price-card__note">Renews ${esc(formatDate(e.currentPeriodEnd, { month: 'short', day: 'numeric', year: 'numeric' }))}</p>` : ''}
        </article>
        <article class="price-card">
          <h3 class="price-card__name">${esc(badge.name)}</h3>
          <p class="price-card__price"><span class="price-card__amount">$${badge.price}</span><span class="price-card__period">one time</span></p>
          <ul class="price-card__features"><li>Identity &amp; credential check by Leta staff</li><li>Verified badge on your applications</li><li>No subscription</li></ul>
          <div class="price-card__cta">${verifiedState === 'verified' ? '<span class="badge badge--success">You’re verified</span>'
            : verifiedState === 'review' ? '<span class="badge badge--info">Review in progress</span>'
            : '<button type="button" class="btn btn--secondary" data-act="checkout" data-plan="verified_badge">Get verified</button>'}</div>
        </article>
      </div>
      ${e?.stripeCustomerId && !pro ? '<div><button type="button" class="btn btn--ghost btn--sm" data-act="portal">View invoices &amp; receipts</button></div>' : ''}
      <p class="text-xs text-muted">Payments are processed by Stripe. Leta never sees your full card number. Cancel any time from “Manage billing”.</p>
    </div>`;
}

/* ------------------------------------------------------------------ events */

function moreNav() {
  const sheet = openSheet({
    title: 'Technician portal',
    body: `<nav aria-label="All sections"><ul class="drawer__nav">${NAV.map((n) => `<li><a class="drawer__link" href="#${n.id}" ${S.route === n.id ? 'aria-current="page"' : ''}>${icon(n.icon)}${esc(n.label)}</a></li>`).join('')}
      <li><a class="drawer__link" href="/jobs.html">${icon('i-search')}Find work</a></li>
      <li><a class="drawer__link" href="/calculator.html">${icon('i-calculator')}Profit calculator</a></li>
      <li><button type="button" class="drawer__link tech-signout" data-sign-out>${icon('i-log-in')}Sign out</button></li></ul></nav>`,
  });
  sheet.body.addEventListener('click', (e) => {
    if (e.target.closest('a[href]')) sheet.close();
    if (e.target.closest('[data-sign-out]')) signOutUser({ redirect: '/' });
  });
}

function onClick(e) {
  if (!S.shell) return;
  if (e.target.closest('[data-sign-out]')) {
    signOutUser({ redirect: '/' });
    return;
  }
  const save = e.target.closest('[data-action="save"][data-job-id]');
  if (save) {
    e.preventDefault();
    const job = (S.jobs || []).find((j) => j.id === save.dataset.jobId);
    if (job) toggleSavedJob(job).catch(toastError);
    else savedJobs.remove(save.dataset.jobId).catch(toastError);
    return;
  }
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const { act, id } = el.dataset;
  switch (act) {
    case 'more-nav':
      moreNav();
      break;
    case 'checkout':
      checkout(el.dataset.plan, el);
      break;
    case 'portal':
      billingPortal(el);
      break;
    case 'resend-verify':
      resendVerification(el);
      break;
    case 'note': {
      const n = (S.notes || []).find((x) => x.id === id);
      if (n && !n.read) markRead([id]);
      break;
    }
    case 'note-read':
      markRead([id]);
      break;
    case 'note-delete':
      deleteNotification(id);
      break;
    case 'read-all':
      markRead((S.notes || []).filter((n) => !n.read).map((n) => n.id));
      break;
    case 'tracker-add':
      openTrackerDialog();
      break;
    case 'tracker-edit':
      openTrackerDialog(id);
      break;
    case 'tracker-delete':
      deleteTracker(id);
      break;
    case 'tracker-view':
      S.trackerView = el.dataset.view === 'board' ? 'board' : 'list';
      writePref(VIEW_KEY, S.trackerView);
      render();
      break;
    case 'tracker-filter':
      S.trackerFilter = el.dataset.filter;
      render();
      break;
    case 'app-filter':
      S.appFilter = el.dataset.filter;
      render();
      break;
    case 'withdraw':
      withdraw(el);
      break;
    case 'unsave':
      savedJobs.remove(id).catch(toastError);
      break;
    case 'alert-add':
      openAlertDialog();
      break;
    case 'alert-edit':
      openAlertDialog(id);
      break;
    case 'alert-delete':
      deleteAlert(id);
      break;
    default:
  }
}

function onChange(e) {
  const el = e.target;
  if (el.matches('[data-act="tracker-status"]')) {
    const status = TRACKER_STATUSES.some((s) => s.id === el.value) ? el.value : 'interested';
    tracker.put(el.dataset.id, { status }).catch(toastError);
  } else if (el.matches('[data-act="alert-toggle"]')) {
    alerts.put(el.dataset.id, { active: el.checked }).then(
      () => toast(el.checked ? 'Alert on.' : 'Alert paused.', { type: 'success', timeout: 2500 }),
      (err) => {
        el.checked = !el.checked;
        toastError(err);
      },
    );
  }
}

function onSubmit(e) {
  const form = e.target.closest('[data-form="profile"]');
  if (!form) return;
  e.preventDefault();
  saveProfile(form);
}

async function deleteTracker(id) {
  const t = tracker.get(id);
  if (!t) return;
  const ok = await confirmDialog({ title: 'Remove from tracker?', message: `“${t.title || 'This job'}” and its notes will be deleted.`, confirmLabel: 'Remove', danger: true });
  if (!ok) return;
  try {
    await tracker.remove(id);
    toast('Removed from your tracker.', { type: 'success' });
  } catch (err) {
    toastError(err);
  }
}

async function deleteAlert(id) {
  const a = alerts.get(id);
  if (!a) return;
  const ok = await confirmDialog({ title: 'Delete this alert?', message: `You’ll stop getting notifications for “${a.name || 'this search'}”.`, confirmLabel: 'Delete', danger: true });
  if (!ok) return;
  try {
    await alerts.remove(id);
    toast('Alert deleted.', { type: 'success' });
  } catch (err) {
    toastError(err);
  }
}

async function resendVerification(btn) {
  setBusy(btn, true);
  try {
    const fb = S.fb || (await getFirebase());
    if (!fb.auth.currentUser) throw Object.assign(new Error('Not signed in'), { code: 'functions/unauthenticated' });
    await fb.sendEmailVerification(fb.auth.currentUser);
    toast('Verification email sent. Check your inbox.', { type: 'success' });
  } catch (err) {
    toastError(err);
  } finally {
    if (btn.isConnected) setBusy(btn, false);
  }
}
