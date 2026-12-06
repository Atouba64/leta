/**
 * /staff/ — "Leta Ops", the internal staff console.
 *
 * Access: custom claims { role: 'staff', staffTitle, perms } + an active staff/{uid} record
 * (Firestore rules + callables enforce this server-side). The sidebar shows only the modules
 * modulesFor(claims) allows, and every module re-checks its permission before rendering.
 *
 * Direct Firestore writes here mirror firestore.rules exactly:
 *   users/{uid}                    techs.vet → verified, vetting, updatedAt
 *                                    (vetting = { status, requestedAt, source, reviewedBy, reviewedAt } — never `notes`)
 *                                  clients.manage → accountStatus ('active'|'suspended'), updatedAt
 *                                    (never isActive — that's the mobile app's online toggle)
 *   staff_notes/{uid}              staff-only, never readable by the user; setDoc(..., { merge: true })
 *                                  clients.manage → accountNotes ≤4000, flags[] ≤20, updatedAt, updatedBy
 *                                  techs.vet → vettingNotes ≤2000, updatedAt, updatedBy   (updatedBy = own uid)
 *   technician_applications/{id}   techs.vet → review, status, updatedAt
 *   support_tickets/{id}           support.handle → status, priority, assigneeId, assigneeName, updatedAt
 *   support_tickets/{id}/internal/notes
 *                                  support.handle, or compliance.review on category 'compliance'
 *                                  → { text ≤4000, updatedAt, updatedBy }
 *   support_tickets/{id}/messages  { senderId: uid, senderRole: 'staff', body, createdAt }
 * Staff-only notes never go on documents the subject user can read (users/{uid}, support_tickets/{id}).
 *   config/aggregator              sources.manage (connector settings only — never secrets)
 * Everything else goes through callables (staffModerateJob, staffPublishJob, staffInvite,
 * staffUpdate, updateApplication).
 */
import {
  APPLY_MODES,
  can,
  canAssignTitle,
  createJob,
  formatLocation,
  formatPay,
  getSource,
  JOB_KIND_LABELS,
  JOB_KINDS,
  modulesFor,
  PERMISSIONS,
  PLANS,
  safeUrl,
  skillLabel,
  SKILLS,
  SOURCE_CATEGORIES,
  SOURCES,
  STAFF_TITLES,
  truncate,
  US_STATES,
  validateJob,
} from '../core/index.js';
import { APP_CONFIG } from '../app-config.js';
import { jobFromDoc } from '../jobs-data.js';
import { authUrl, getFirebase, onSession, portalUrlFor, signOutUser } from '../session.js';
import {
  $,
  $$,
  confirmDialog,
  debounce,
  emptyHtml,
  esc,
  externalLinkAttrs,
  formatDate,
  formatDateTime,
  friendlyError,
  gateHtml,
  hashRouter,
  icon,
  initials,
  jobCardHtml,
  loadingHtml,
  mountAppShell,
  openModal,
  openSheet,
  relativeTime,
  setBusy,
  sourceBadge,
  statusBadge,
  toDate,
  toast,
  toastError,
} from '../ui.js';

const root = document.getElementById('app');

/** rbac icon ids that the sprite doesn't have. */
const ICON_MAP = { 'i-spark': 'i-sparkles', 'i-map': 'i-route', 'i-cpu': 'i-layers', 'i-ban': 'i-clipboard' };
const SECTION_OF = {
  overview: 'Operations', moderation: 'Operations', publish: 'Operations', dispatch: 'Operations', applications: 'Operations',
  techs: 'People', clients: 'People', support: 'People', staff: 'People',
  sources: 'Platform', billing: 'Platform', compliance: 'Platform', audit: 'Platform',
};
const SHORT_LABEL = { overview: 'Home', moderation: 'Moderate', publish: 'Publish', dispatch: 'Dispatch', applications: 'Apps', techs: 'Techs', clients: 'Clients', support: 'Support', sources: 'Sources', billing: 'Billing', compliance: 'Compliance', staff: 'Staff', audit: 'Audit' };
const TAB_PRIORITY = ['overview', 'moderation', 'support', 'dispatch', 'techs', 'publish', 'applications', 'clients', 'sources', 'billing', 'compliance', 'staff', 'audit'];

const DESCRIPTIONS = {
  overview: 'What needs attention across Leta right now.',
  moderation: 'Review client posts and keep the public board clean.',
  publish: 'Post a Leta-dispatched job straight to the board.',
  dispatch: 'Managed-dispatch tickets from the mobile app, by status.',
  applications: 'Applications on Leta-hosted jobs.',
  techs: 'Leta network applications and Leta Verified reviews.',
  clients: 'Client accounts, notes and status.',
  support: 'Support threads from clients and technicians.',
  sources: 'Registry, connector health, ingest runs and aggregator settings.',
  billing: 'Plans, add-ons and Stripe customers.',
  compliance: 'Source terms review and compliance tickets.',
  staff: 'Invite staff, change titles, deactivate access.',
  audit: 'Every staff action recorded by the backend.',
};

let fb = null;
let session = null;
let claims = {};
let shell = null;
let router = null;
let modules = [];
let mountedKey = null;
let renderSeq = 0;
let staffCache = null;
const routeIds = [];

/* ================================================================== utils */

const allowed = (perm) => can(claims, perm);

function mod(id) {
  return modules.find((m) => m.id === id) || null;
}

function errorHtml(err, what = 'this data') {
  const msg = friendlyError(err);
  const indexHint = /index/i.test(String(err?.message || '')) ? ' A Firestore index may still be building.' : '';
  return `<div class="callout callout--danger" role="alert">${icon('i-alert')}<div class="callout__body">
    <p class="callout__title">Couldn’t load ${esc(what)}</p><p>${esc(msg)}${esc(indexHint)}</p>
    <p><button type="button" class="btn btn--secondary btn--sm" data-retry>Try again</button></p></div></div>`;
}

function headerHtml(m, actions = '') {
  return `<div class="page-header"><div><h2 class="page-header__title">${esc(m.label)}</h2><p class="page-header__desc">${esc(DESCRIPTIONS[m.id] || '')}</p></div>${actions ? `<div class="cluster cluster--sm">${actions}</div>` : ''}</div>`;
}

async function getDocs(ref, ...constraints) {
  const q = constraints.length ? fb.query(ref, ...constraints) : ref;
  const snap = await fb.getDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...d.data({ serverTimestamps: 'estimate' }) }));
}

const col = (...path) => fb.collection(fb.db, ...path);
const docRef = (...path) => fb.doc(fb.db, ...path);

/** staff_notes/{uid} (staff-only). Resolves {} when missing; null when this title can't read it. */
async function readStaffNotes(uid) {
  try {
    const snap = await fb.getDoc(docRef('staff_notes', uid));
    return snap.exists() ? snap.data() : {};
  } catch (err) {
    console.warn('[staff] staff_notes read', err?.code || err);
    return null;
  }
}

/** Merge-write staff_notes/{uid}; `fields` must be allowed for the caller's permission. */
function writeStaffNotes(uid, fields) {
  return fb.setDoc(docRef('staff_notes', uid), { ...fields, updatedAt: fb.serverTimestamp(), updatedBy: session.uid }, { merge: true });
}

async function countOf(ref, ...constraints) {
  const snap = await fb.getCountFromServer(fb.query(ref, ...constraints));
  return snap.data().count;
}

function shortId(id) {
  const s = String(id || '');
  return s.length > 10 ? `${s.slice(0, 6)}…${s.slice(-3)}` : s;
}

function when(v) {
  const d = toDate(v);
  return d ? `<time datetime="${esc(d.toISOString())}" title="${esc(formatDateTime(d))}">${esc(relativeTime(d))}</time>` : '<span class="text-muted">—</span>';
}

function fieldVal(v) {
  if (v == null || v === '') return '<span class="text-muted">—</span>';
  if (Array.isArray(v)) return esc(v.join(', '));
  if (typeof v === 'object' && typeof v.toDate === 'function') return esc(formatDateTime(v));
  if (typeof v === 'object') return `<span class="ops-code">${esc(JSON.stringify(v, null, 1))}</span>`;
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  return esc(String(v));
}

function kvHtml(rows) {
  return `<dl class="kv">${rows.filter(([, v]) => v !== undefined).map(([k, v]) => `<dt>${esc(k)}</dt><dd class="break-anywhere">${v}</dd>`).join('')}</dl>`;
}

async function loadStaff(force = false) {
  if (staffCache && !force) return staffCache;
  try {
    staffCache = await getDocs(col('staff'), fb.limit(300));
  } catch {
    staffCache = [];
  }
  return staffCache;
}

function staffName(uid) {
  if (!uid) return '';
  const s = (staffCache || []).find((x) => x.uid === uid || x.id === uid);
  return s ? s.name || s.email || shortId(uid) : shortId(uid);
}

function tableHtml(columns, rows, { empty = 'Nothing to show.', caption = '' } = {}) {
  if (!rows.length) return emptyHtml({ iconName: 'i-inbox', title: empty });
  return `<div class="table-wrap"><table class="table table--stack">${caption ? `<caption class="visually-hidden">${esc(caption)}</caption>` : ''}
    <thead><tr>${columns.map((c) => `<th scope="col"${c.num ? ' class="num"' : ''}>${esc(c.label)}</th>`).join('')}</tr></thead>
    <tbody>${rows.join('')}</tbody></table></div>`;
}

function td(label, html, extra = '') {
  return `<td data-label="${esc(label)}"${extra}>${html}</td>`;
}

/** Reason prompt; resolves the text or null when cancelled. */
function promptText({ title, label, placeholder = '', required = false, confirmLabel = 'Confirm', danger = false, value = '' }) {
  return new Promise((resolve) => {
    let result = null;
    const dlg = openModal({
      title,
      body: `<form class="form" data-prompt><div class="field"><label class="field__label" for="prompt-text">${esc(label)}${required ? '' : ' <span class="field__optional">(optional)</span>'}</label>
        <textarea class="textarea" id="prompt-text" name="text" maxlength="500" rows="3" placeholder="${esc(placeholder)}" autofocus>${esc(value)}</textarea>
        <p class="field__error" id="prompt-err">Please add a short reason.</p></div></form>`,
      foot: `<button type="button" class="btn btn--ghost" data-close>Cancel</button><button type="button" class="btn ${danger ? 'btn--danger' : 'btn--primary'}" data-ok>${esc(confirmLabel)}</button>`,
      onClose: () => resolve(result),
    });
    const ta = dlg.body.querySelector('textarea');
    const ok = () => {
      const v = ta.value.trim();
      if (required && !v) {
        ta.closest('.field').classList.add('is-invalid');
        ta.setAttribute('aria-invalid', 'true');
        ta.setAttribute('aria-describedby', 'prompt-err');
        ta.focus();
        return;
      }
      result = v;
      dlg.close();
    };
    dlg.foot.querySelector('[data-ok]').addEventListener('click', ok);
    dlg.body.querySelector('form').addEventListener('submit', (e) => {
      e.preventDefault();
      ok();
    });
  });
}

/* ================================================================== gate + shell */

function showGate(opts) {
  shell = null;
  mountedKey = null;
  document.title = 'Leta Ops · Staff console';
  root.innerHTML = gateHtml(opts);
}

/** One delegated listener for everything rendered into #app (gate + shell), wired once. */
function wireRoot() {
  root.addEventListener('click', (e) => {
    // The shell's skip link targets #main; keep it from tripping the hash router.
    const skip = e.target.closest('.skip-link');
    if (skip) {
      e.preventDefault();
      document.getElementById('main')?.focus();
      return;
    }
    if (e.target.closest('[data-sign-out]')) signOutUser({ redirect: '/staff/' });
    else if (e.target.closest('[data-reload]')) window.location.reload();
    else if (e.target.closest('[data-account]')) openMoreSheet();
  });
}

function handleSession(s) {
  session = s;
  if (!s.available) {
    showGate({ iconName: 'i-wifi-off', title: 'Can’t reach Leta right now', text: 'The sign-in service didn’t load. Check your connection or ad blocker and reload.', actions: '<button type="button" class="btn btn--primary" data-reload>Reload</button>' });
    return;
  }
  if (!s.user) {
    showGate({
      iconName: 'i-shield',
      title: 'Leta Ops — staff sign in',
      text: 'This console is for Leta team members. Sign in with the work email your invite was sent to.',
      actions: `<a class="btn btn--primary" href="${esc(authUrl('signin', '/staff/'))}">${icon('i-log-in')}Sign in</a><a class="btn btn--ghost" href="/auth/forgot-password.html">Set or reset password</a>`,
    });
    return;
  }
  if (s.claims?.role === 'staff_inactive' || s.role === 'staff_inactive') {
    showGate({
      iconName: 'i-lock',
      title: 'Your staff access is inactive',
      text: 'An administrator has deactivated this Leta Ops account. If you think this is a mistake, ask a founder or operations manager to reactivate you.',
      actions: '<button type="button" class="btn btn--secondary" data-sign-out>Sign out</button>',
    });
    return;
  }
  if (!s.isStaff) {
    const portal = portalUrlFor(s.role);
    showGate({
      iconName: 'i-shield',
      title: 'This area is for Leta staff',
      text: 'You’re signed in with a regular Leta account. Staff accounts are created by invitation only.',
      actions: `<a class="btn btn--primary" href="${esc(portal)}">Go to my account</a><button type="button" class="btn btn--ghost" data-sign-out>Sign out</button>`,
    });
    return;
  }
  claims = s.claims || {};
  modules = modulesFor(claims);
  if (!modules.length) {
    showGate({ iconName: 'i-lock', title: 'No console modules for your title', text: 'Your staff title doesn’t include any console permissions yet. Ask a founder to update it.', actions: '<button type="button" class="btn btn--secondary" data-sign-out>Sign out</button>' });
    return;
  }
  const key = `${s.uid}|${modules.map((m) => m.id).join(',')}`;
  if (key === mountedKey && shell) return; // profile/entitlement refresh — nothing to redraw
  mountedKey = key;
  mountShell();
}

function mountShell() {
  const title = STAFF_TITLES[claims.staffTitle]?.label || 'Staff';
  const name = session.profile?.displayName || session.user.displayName || session.user.email || '';
  const sectionOrder = ['Operations', 'People', 'Platform', 'More'];
  const nav = modules
    .map((m, i) => ({ id: m.id, label: m.label, short: SHORT_LABEL[m.id], icon: ICON_MAP[m.icon] || m.icon || 'i-grid', section: SECTION_OF[m.id] || 'More', i }))
    .sort((a, b) => sectionOrder.indexOf(a.section) - sectionOrder.indexOf(b.section) || a.i - b.i);
  const ordered = TAB_PRIORITY.filter((id) => nav.some((n) => n.id === id));
  const needsMore = nav.length > 5;
  const tabs = needsMore ? ordered.slice(0, 4) : ordered.slice(0, 5);
  shell = mountAppShell(root, {
    nav,
    tabs,
    title: 'Leta Ops',
    label: 'Leta Ops',
    brandHref: '/staff/',
    className: 'ops',
    sidebarFoot: `<p class="app-nav__section">Signed in as</p>
      <div class="cluster cluster--sm" style="flex-wrap:nowrap;min-width:0;padding:0 var(--space-2)">
        <span class="avatar avatar--sm" aria-hidden="true">${esc(initials(name))}</span>
        <span class="stack stack--xs app-nav__label" style="min-width:0"><strong class="text-sm truncate">${esc(name)}</strong><span class="text-xs text-muted truncate">${esc(title)}</span></span>
      </div>
      <a class="app-nav__link" href="/">${icon('i-globe')}<span class="app-nav__label">Public site</span></a>
      <button type="button" class="app-nav__link" data-sign-out style="border:0;background:none;cursor:pointer;width:100%">${icon('i-log-in')}<span class="app-nav__label">Sign out</span></button>`,
    actions: `<span class="badge badge--accent ops-badge hide-sm">${esc(title)}</span>
      <button type="button" class="btn btn--ghost btn--icon" data-account aria-label="Account and modules" aria-haspopup="dialog"><span class="avatar avatar--sm" aria-hidden="true">${esc(initials(name))}</span></button>`,
  });
  if (needsMore) {
    const bar = root.querySelector('.app-shell__tabbar');
    const more = document.createElement('button');
    more.type = 'button';
    more.className = 'app-tab';
    more.setAttribute('aria-haspopup', 'dialog');
    more.innerHTML = `${icon('i-more')}More`;
    more.addEventListener('click', openMoreSheet);
    bar.append(more);
  }
  shell.setTitle('Leta Ops');
  staffCache = null;
  // hashRouter keeps a reference to this array, so a remount (different user) just updates it in place.
  routeIds.splice(0, routeIds.length, ...modules.map((m) => m.id));
  if (!router) router = hashRouter(routeIds, modules[0].id, renderRoute);
  else {
    const { route, param } = router.current();
    renderRoute(route, param);
  }
  loadStaff();
}

function openMoreSheet() {
  const title = STAFF_TITLES[claims.staffTitle]?.label || 'Staff';
  const dlg = openSheet({
    title: 'Leta Ops',
    label: title,
    body: `<p class="text-sm text-soft">${esc(session.user.email || '')}</p>
      <nav aria-label="All modules"><ul class="drawer__nav">${modules.map((m) => `<li><a class="drawer__link" href="#${esc(m.id)}">${icon(ICON_MAP[m.icon] || m.icon)}${esc(m.label)}</a></li>`).join('')}</ul></nav>`,
    foot: '<a class="btn btn--ghost" href="/">Public site</a><button type="button" class="btn btn--secondary" data-sign-out>Sign out</button>',
  });
  dlg.el.addEventListener('click', (e) => {
    if (e.target.closest('a[href^="#"]')) dlg.close();
    if (e.target.closest('[data-sign-out]')) signOutUser({ redirect: '/staff/' });
  });
}

async function renderRoute(route, param) {
  if (!shell) return;
  const m = mod(route);
  if (!m) {
    window.location.replace(`#${modules[0].id}`);
    return;
  }
  // hashRouter falls back silently for modules this title can't open; keep the URL honest.
  const hashRoute = decodeURIComponent(window.location.hash.replace(/^#/, '')).split('/')[0];
  if (hashRoute && hashRoute !== route) history.replaceState(null, '', `#${route}`);
  const seq = ++renderSeq;
  shell.setActive(route);
  document.title = `${m.label} · Leta Ops`;
  const view = shell.main;
  if (!allowed(m.perm)) {
    view.innerHTML = emptyHtml({ iconName: 'i-lock', title: 'You don’t have access to this module', text: 'Your staff title doesn’t include this permission.' });
    return;
  }
  view.innerHTML = `${headerHtml(m)}${loadingHtml(`Loading ${m.label.toLowerCase()}…`)}`;
  const ctx = { view, m, param, alive: () => seq === renderSeq };
  try {
    await MODULES[route](ctx);
  } catch (err) {
    console.error(err);
    if (ctx.alive()) {
      view.innerHTML = `${headerHtml(m)}${errorHtml(err, m.label.toLowerCase())}`;
      view.querySelector('[data-retry]')?.addEventListener('click', () => renderRoute(route, param));
    }
  }
  if (ctx.alive() && document.activeElement === document.body) shell.main.closest('main')?.focus({ preventScroll: true });
}

/** Render a sub-section that loads independently with its own error/retry. */
async function section(el, what, loader) {
  el.innerHTML = loadingHtml(`Loading ${what}…`);
  try {
    await loader(el);
  } catch (err) {
    console.warn(`[ops] ${what}`, err);
    el.innerHTML = errorHtml(err, what);
    el.querySelector('[data-retry]')?.addEventListener('click', () => section(el, what, loader));
  }
}

/* ================================================================== overview */

async function overview({ view, m, alive }) {
  const tiles = [];
  if (allowed('jobs.moderate')) tiles.push({ id: 'pending', label: 'Jobs awaiting review', href: '#moderation', load: () => countOf(col('jobs'), fb.where('status', '==', 'pending_review')) });
  if (allowed('support.handle')) tiles.push({ id: 'tickets', label: 'Open support tickets', href: '#support', load: () => countOf(col('support_tickets'), fb.where('status', '==', 'open')) });
  if (allowed('techs.vet')) {
    tiles.push({ id: 'techapps', label: 'New technician applications', href: '#techs', load: () => countOf(col('technician_applications'), fb.where('status', '==', 'pending')) });
    tiles.push({ id: 'verified', label: 'Verified reviews requested', href: '#techs/verified', load: () => countOf(col('users'), fb.where('vetting.status', '==', 'requested')) });
  }
  if (allowed('dispatch.manage')) tiles.push({ id: 'dispatch', label: 'Unassigned dispatch tickets', href: '#dispatch', load: () => countOf(col('tickets'), fb.where('status', '==', 'pending')) });
  if (allowed('applications.manage')) tiles.push({ id: 'apps', label: 'Applications awaiting clients', href: '#applications', load: () => countOf(col('applications'), fb.where('status', '==', 'submitted')) });

  view.innerHTML = `${headerHtml(m, `<span class="text-xs text-muted">Updated ${esc(formatDateTime(new Date()))}</span><button type="button" class="btn btn--secondary btn--sm" data-refresh>${icon('i-trend')}Refresh</button>`)}
    ${tiles.length ? `<div class="ops-grid">${tiles.map((t) => `<a class="card card--interactive stat" href="${t.href}" data-tile="${t.id}" style="text-decoration:none"><p class="stat__label">${esc(t.label)}</p><p class="stat__value" data-value>…</p><p class="stat__meta" data-meta>Open ${icon('i-arrow-right', 'icon--sm')}</p></a>`).join('')}</div>` : ''}
    <div class="ops-split mt-6">
      ${allowed('jobs.moderate') ? '<section class="card stack--sm" aria-labelledby="ov-q"><div class="cluster cluster--between"><h3 class="h4" id="ov-q">Review queue</h3><a class="link-arrow text-sm" href="#moderation">Moderate</a></div><div data-ov="queue"></div></section>' : ''}
      ${allowed('support.handle') ? '<section class="card stack--sm" aria-labelledby="ov-s"><div class="cluster cluster--between"><h3 class="h4" id="ov-s">Open tickets</h3><a class="link-arrow text-sm" href="#support">Inbox</a></div><div data-ov="tickets"></div></section>' : ''}
      ${allowed('techs.vet') ? '<section class="card stack--sm" aria-labelledby="ov-t"><div class="cluster cluster--between"><h3 class="h4" id="ov-t">New technician applications</h3><a class="link-arrow text-sm" href="#techs">Vet</a></div><div data-ov="techs"></div></section>' : ''}
      ${allowed('sources.manage') ? '<section class="card stack--sm" aria-labelledby="ov-h"><div class="cluster cluster--between"><h3 class="h4" id="ov-h">Source health</h3><a class="link-arrow text-sm" href="#sources">Sources</a></div><div data-ov="health"></div></section>' : ''}
      ${allowed('audit.read') ? '<section class="card stack--sm" aria-labelledby="ov-a"><div class="cluster cluster--between"><h3 class="h4" id="ov-a">Recent staff activity</h3><a class="link-arrow text-sm" href="#audit">Audit log</a></div><div data-ov="audit"></div></section>' : ''}
    </div>`;
  view.querySelector('[data-refresh]').addEventListener('click', () => renderRoute('overview'));

  for (const t of tiles) {
    const el = view.querySelector(`[data-tile="${t.id}"]`);
    t.load().then((n) => {
      if (!alive()) return;
      el.querySelector('[data-value]').textContent = String(n);
      if (n > 0 && ['pending', 'tickets', 'techapps', 'verified', 'dispatch'].includes(t.id)) el.classList.add('stat--accent');
    }).catch((err) => {
      if (!alive()) return;
      el.querySelector('[data-value]').textContent = '—';
      el.querySelector('[data-meta]').textContent = friendlyError(err);
    });
  }

  const box = (k) => view.querySelector(`[data-ov="${k}"]`);
  const mini = (items) => `<ul class="list-plain">${items.join('')}</ul>`;
  if (box('queue')) section(box('queue'), 'review queue', async (el) => {
    const jobs = (await getDocs(col('jobs'), fb.where('status', '==', 'pending_review'), fb.orderBy('postedAt', 'desc'), fb.limit(5))).map(normalizeJob);
    el.innerHTML = jobs.length ? mini(jobs.map((j) => `<li class="row-card"><div class="row-card__main"><a href="#moderation/${encodeURIComponent(j.id)}" class="fw-600">${esc(j.title)}</a><span class="text-xs text-muted">${esc(j.poster?.name || j.sourceName || '')} · ${esc(formatLocation(j.location))} · ${esc(relativeTime(j.postedAt))}</span></div></li>`)) : '<p class="text-sm text-muted">Queue is clear.</p>';
  });
  if (box('tickets')) section(box('tickets'), 'open tickets', async (el) => {
    const tickets = await getDocs(col('support_tickets'), fb.where('status', '==', 'open'), fb.orderBy('updatedAt', 'desc'), fb.limit(5));
    el.innerHTML = tickets.length ? mini(tickets.map((t) => `<li class="row-card"><div class="row-card__main"><a href="#support/${encodeURIComponent(t.id)}" class="fw-600">${esc(t.subject || '(no subject)')}</a><span class="text-xs text-muted">${esc(t.requesterEmail || '')} · ${esc(t.category || '')} · ${esc(relativeTime(t.updatedAt || t.createdAt))}</span></div>${t.priority === 'high' ? '<span class="badge badge--danger">High</span>' : ''}</li>`)) : '<p class="text-sm text-muted">No open tickets.</p>';
  });
  if (box('techs')) section(box('techs'), 'technician applications', async (el) => {
    const apps = await getDocs(col('technician_applications'), fb.where('status', '==', 'pending'), fb.orderBy('createdAt', 'desc'), fb.limit(5));
    el.innerHTML = apps.length ? mini(apps.map((a) => `<li class="row-card"><div class="row-card__main"><a href="#techs/app:${encodeURIComponent(a.id)}" class="fw-600">${esc(applicantName(a))}</a><span class="text-xs text-muted">${esc([a.city, a.state].filter(Boolean).join(', '))} · ${esc(relativeTime(a.createdAt))}</span></div></li>`)) : '<p class="text-sm text-muted">No new applications.</p>';
  });
  if (box('health')) section(box('health'), 'source health', async (el) => {
    const health = await getDocs(col('sources_health'), fb.limit(100));
    if (!health.length) {
      el.innerHTML = '<p class="text-sm text-muted">No ingest runs recorded yet. Health appears after the aggregator’s first run.</p>';
      return;
    }
    const bad = health.filter((h) => h.lastStatus === 'failed' || (h.consecutiveFailures || 0) > 0);
    el.innerHTML = `<p class="text-sm">${health.length} sources reporting · ${bad.length ? `<span class="text-danger fw-600">${bad.length} failing</span>` : '<span class="text-success fw-600">all healthy</span>'}</p>
      ${mini(health.slice(0, 6).map((h) => `<li class="row-card"><div class="row-card__main"><span class="fw-600">${esc(h.sourceName || h.id)}</span><span class="text-xs text-muted">Last run ${esc(relativeTime(h.lastRunAt))} · ${esc(String(h.activeJobs ?? 0))} active jobs</span></div>${healthBadge(h)}</li>`))}`;
  });
  if (box('audit')) section(box('audit'), 'activity', async (el) => {
    await loadStaff();
    const rows = await getDocs(col('audit_log'), fb.orderBy('at', 'desc'), fb.limit(6));
    el.innerHTML = rows.length ? mini(rows.map((r) => `<li class="row-card"><div class="row-card__main"><span><strong>${esc(staffName(r.actorId))}</strong> <span class="ops-code">${esc(r.action || '')}</span></span><span class="text-xs text-muted">${esc(truncate(String(r.target || ''), 60))} · ${esc(relativeTime(r.at))}</span></div></li>`)) : '<p class="text-sm text-muted">No activity yet.</p>';
  });
}

function healthBadge(h) {
  if (!h) return '<span class="badge badge--neutral">No data</span>';
  if (h.lastStatus === 'failed' || (h.consecutiveFailures || 0) > 0) return `<span class="badge badge--danger">Failing${h.consecutiveFailures ? ` ×${esc(h.consecutiveFailures)}` : ''}</span>`;
  if (h.lastStatus === 'skipped') return '<span class="badge badge--warning">Skipped</span>';
  if (h.lastStatus === 'partial') return '<span class="badge badge--warning">Partial</span>';
  if (h.lastStatus === 'ok') return '<span class="badge badge--success">Healthy</span>';
  return `<span class="badge badge--neutral">${esc(h.lastStatus || 'Unknown')}</span>`;
}

/* ================================================================== moderation */

function normalizeJob(j) {
  // getDocs() returns plain objects; reuse jobFromDoc's timestamp handling via a fake snapshot.
  return jobFromDoc({ id: j.id, data: () => j });
}

const MOD_ACTIONS = {
  approve: { label: 'Approve', done: 'Approved', when: ['pending_review', 'rejected', 'closed'], tone: 'btn--primary' },
  reject: { label: 'Reject', done: 'Rejected', when: ['pending_review', 'open'], tone: 'btn--danger', reason: true },
  close: { label: 'Close', done: 'Closed', when: ['open', 'pending_review'], tone: 'btn--secondary', reason: true },
  feature: { label: 'Feature', done: 'Featured', when: ['open'], tone: 'btn--ghost', featured: false },
  unfeature: { label: 'Unfeature', done: 'Unfeatured', when: ['open', 'pending_review', 'closed', 'rejected', 'filled'], tone: 'btn--ghost', featured: true },
};

function modActionsFor(job) {
  return Object.entries(MOD_ACTIONS).filter(([, a]) => a.when.includes(job.status) && (a.featured === undefined || Boolean(job.featured) === a.featured)).map(([id]) => id);
}

function modButtons(job, size = 'btn--sm') {
  return modActionsFor(job).map((a) => `<button type="button" class="btn ${MOD_ACTIONS[a].tone} ${size}" data-mod="${a}" data-job-id="${esc(job.id)}">${esc(MOD_ACTIONS[a].label)}</button>`).join('');
}

async function moderate(job, action) {
  let reason = '';
  const spec = MOD_ACTIONS[action];
  if (spec.reason) {
    reason = await promptText({
      title: `${spec.label}: ${truncate(job.title, 60)}`,
      label: action === 'reject' ? 'Reason (shared with the client)' : 'Reason',
      placeholder: action === 'reject' ? 'e.g. Pay is missing — add a rate or budget and resubmit.' : '',
      required: action === 'reject',
      confirmLabel: spec.label,
      danger: action === 'reject',
    });
    if (reason == null) return null;
  }
  const res = await fb.callable('staffModerateJob')({ id: job.id, action, ...(reason ? { reason } : {}) });
  toast(`${spec.done}: ${truncate(job.title, 50)}`, { type: 'success' });
  return res;
}

function jobRow(j) {
  const client = j.clientId ? `<span class="ops-code" title="${esc(j.clientId)}">${esc(shortId(j.clientId))}</span>` : '<span class="text-muted">—</span>';
  return `<tr data-row="${esc(j.id)}">
    <th scope="row" data-label="Job"><button type="button" class="btn btn--link" style="text-align:left;white-space:normal;padding:0" data-open-job="${esc(j.id)}">${esc(j.title || '(untitled)')}</button>
      <div class="text-xs text-muted">${esc(j.poster?.name || '')}${j.poster?.name ? ' · ' : ''}${esc(formatLocation(j.location))} · ${esc(formatPay(j.pay))}</div></th>
    ${td('Source', sourceBadge(j))}
    ${td('Client', client)}
    ${td('Status', `${statusBadge(j.status)}${j.featured ? ' <span class="badge badge--accent">Featured</span>' : ''}`)}
    ${td('Posted', when(j.postedAt))}
    ${td('Actions', `<div class="cluster cluster--sm">${modButtons(j)}</div>`)}
  </tr>`;
}

async function moderation({ view, m, param, alive }) {
  const state = { tab: 'queue', status: 'any', q: '', jobs: [] };
  view.innerHTML = `${headerHtml(m)}
    <div class="tabs tabs--underline">
      <div class="tabs__list" role="tablist" aria-label="Moderation views">
        <button class="tabs__tab" role="tab" id="mt-queue" aria-controls="mp" aria-selected="true" data-tab="queue">Review queue</button>
        <button class="tabs__tab" role="tab" id="mt-all" aria-controls="mp" aria-selected="false" tabindex="-1" data-tab="all">All jobs</button>
      </div>
    </div>
    <div class="toolbar mt-4" data-filters hidden>
      <label class="visually-hidden" for="mod-status">Status</label>
      <select class="select select--sm" id="mod-status" style="width:auto">
        <option value="any">Any status</option>${['open', 'pending_review', 'draft', 'rejected', 'closed', 'filled'].map((s) => `<option value="${s}">${esc(s.replace('_', ' '))}</option>`).join('')}
      </select>
      <label class="visually-hidden" for="mod-q">Search</label>
      <input class="input input--sm" id="mod-q" type="search" placeholder="Search title, client, source, city…" style="flex:1 1 14rem;width:auto" />
      <span class="text-xs text-muted" data-count></span>
    </div>
    <div class="tabs__panel mt-4" id="mp" role="tabpanel" aria-labelledby="mt-queue" tabindex="-1" data-list></div>`;
  const list = view.querySelector('[data-list]');
  const filters = view.querySelector('[data-filters]');
  const tabs = $$('[role="tab"]', view);

  const render = () => {
    const q = state.q.toLowerCase();
    const rows = state.jobs.filter((j) => !q || [j.title, j.poster?.name, j.sourceName, j.clientId, j.location?.city, j.location?.state, j.id].join(' ').toLowerCase().includes(q));
    view.querySelector('[data-count]').textContent = `${rows.length} shown`;
    list.innerHTML = tableHtml(
      [{ label: 'Job' }, { label: 'Source' }, { label: 'Client' }, { label: 'Status' }, { label: 'Posted' }, { label: 'Actions' }],
      rows.map(jobRow),
      { empty: state.tab === 'queue' ? 'The review queue is clear.' : 'No jobs match.', caption: 'Jobs' },
    );
  };

  const load = () => section(list, 'jobs', async () => {
    const constraints = state.tab === 'queue'
      ? [fb.where('status', '==', 'pending_review'), fb.orderBy('postedAt', 'desc'), fb.limit(100)]
      : state.status === 'any' ? [fb.orderBy('postedAt', 'desc'), fb.limit(200)] : [fb.where('status', '==', state.status), fb.orderBy('postedAt', 'desc'), fb.limit(200)];
    const jobs = (await getDocs(col('jobs'), ...constraints)).map(normalizeJob);
    if (!alive()) return;
    state.jobs = jobs;
    render();
  });

  const selectTab = (tab) => {
    state.tab = tab;
    tabs.forEach((t) => {
      const on = t.dataset.tab === tab;
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
    });
    list.setAttribute('aria-labelledby', `mt-${tab}`);
    filters.hidden = tab === 'queue';
    load();
  };
  tabs.forEach((t, i) => {
    t.addEventListener('click', () => selectTab(t.dataset.tab));
    t.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        const next = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
        next.focus();
        selectTab(next.dataset.tab);
      }
    });
  });
  view.querySelector('#mod-status').addEventListener('change', (e) => {
    state.status = e.target.value;
    load();
  });
  view.querySelector('#mod-q').addEventListener('input', debounce((e) => {
    state.q = e.target.value.trim();
    render();
  }, 150));

  list.addEventListener('click', async (e) => {
    const open = e.target.closest('[data-open-job]');
    if (open) {
      const job = state.jobs.find((j) => j.id === open.dataset.openJob);
      if (job) openJobSheet(job, (updated) => {
        Object.assign(job, updated);
        render();
      });
      return;
    }
    const btn = e.target.closest('[data-mod]');
    if (!btn) return;
    const job = state.jobs.find((j) => j.id === btn.dataset.jobId);
    if (!job || !allowed('jobs.moderate')) return;
    setBusy(btn, true);
    try {
      const res = await moderate(job, btn.dataset.mod);
      if (res) {
        job.status = res.status;
        job.featured = res.featured;
        if (state.tab === 'queue' && res.status !== 'pending_review') state.jobs = state.jobs.filter((j) => j.id !== job.id);
        render();
      }
    } catch (err) {
      toastError(err);
    } finally {
      if (btn.isConnected) setBusy(btn, false);
    }
  });

  selectTab('queue');
  // Deep link: #moderation/<jobId>
  if (param) {
    try {
      const snap = await fb.getDoc(docRef('jobs', param));
      if (snap.exists() && alive()) openJobSheet(jobFromDoc(snap), () => load());
    } catch (err) {
      toastError(err);
    }
  }
}

function openJobSheet(job, onChange) {
  const last = job.moderation || {};
  const body = () => `
    ${jobCardHtml(job, { preview: true, showSave: false })}
    ${kvHtml([
      ['Job id', `<span class="ops-code">${esc(job.id)}</span>`],
      ['Status', statusBadge(job.status)],
      ['Apply mode', esc(job.applyMode || '')],
      ['Client', job.clientId ? `<span class="ops-code">${esc(job.clientId)}</span>` : '—'],
      ['Applicants', esc(String(job.applicantCount ?? 0))],
      ['External URL', safeUrl(job.externalUrl) ? `<a ${externalLinkAttrs(job.externalUrl)}>${esc(truncate(job.externalUrl, 60))}</a>` : '—'],
      ['Imported from', job.import ? esc(`${job.import.label || 'Import'}${job.import.originalExternalId ? ` · ${job.import.originalExternalId}` : ''}`) : undefined],
      ['Last moderation', last.action ? esc(`${last.action} by ${staffName(last.by)} ${relativeTime(last.at)}${last.reason ? ` — “${last.reason}”` : ''}`) : '—'],
    ])}
    ${job.description || job.summary ? `<div class="stack stack--xs"><h3 class="h4">Description</h3><p class="pre-line text-sm">${esc(job.description || job.summary)}</p></div>` : ''}
    ${job.requirements?.length ? `<div class="stack stack--xs"><h3 class="h4">Requirements</h3><ul class="list-check text-sm">${job.requirements.map((r) => `<li>${esc(r)}</li>`).join('')}</ul></div>` : ''}`;
  const foot = () => `${job.status === 'open' && job.visibility === 'public' ? `<a class="btn btn--ghost btn--sm" href="/jobs.html#job=${encodeURIComponent(job.id)}" target="_blank" rel="noopener">View on board ${icon('i-external')}</a>` : ''}${allowed('jobs.moderate') ? modButtons(job, '') : ''}`;
  const dlg = openSheet({ title: job.title || 'Job', label: job.sourceName || 'Job', body: body(), foot: foot(), wide: true });
  dlg.el.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-mod]');
    if (!btn) return;
    setBusy(btn, true);
    try {
      const res = await moderate(job, btn.dataset.mod);
      if (res) {
        job.status = res.status;
        job.featured = res.featured;
        dlg.body.innerHTML = body();
        dlg.setFoot(foot());
        onChange?.({ status: res.status, featured: res.featured });
      }
    } catch (err) {
      toastError(err);
    } finally {
      if (btn.isConnected) setBusy(btn, false);
    }
  });
}

/* ================================================================== publish */

async function publish({ view, m, param }) {
  const skillChips = SKILLS.map((s) => `<button type="button" class="chip chip--sm" aria-pressed="false" data-skill="${esc(s.id)}">${esc(s.label)}</button>`).join('');
  view.innerHTML = `${headerHtml(m)}
    <div class="ops-split">
      <form class="card form" data-publish novalidate>
        <div class="form-grid">
          <div class="field field--full"><label class="field__label" for="p-title">Title</label><input class="input" id="p-title" name="title" required minlength="4" maxlength="160" placeholder="e.g. POS terminal swap — 3 lanes" aria-describedby="p-title-err" /><p class="field__error" id="p-title-err">Enter a title (at least 4 characters).</p></div>
          <div class="field field--full"><label class="field__label" for="p-desc">Description</label><textarea class="textarea" id="p-desc" name="description" maxlength="12000" rows="5" placeholder="Scope, site details, tools, sign-off requirements…"></textarea></div>
          <div class="field"><label class="field__label" for="p-kind">Kind</label><select class="select" id="p-kind" name="kind">${JOB_KINDS.map((k) => `<option value="${k}">${esc(JOB_KIND_LABELS[k])}</option>`).join('')}</select></div>
          <div class="field"><label class="field__label" for="p-work">Work type</label><select class="select" id="p-work" name="workType"><option value="onsite">On site</option><option value="remote">Remote</option><option value="hybrid">Hybrid</option></select></div>
          <div class="field"><label class="field__label" for="p-city">City</label><input class="input" id="p-city" name="city" maxlength="80" /></div>
          <div class="field"><label class="field__label" for="p-state">State</label><select class="select" id="p-state" name="state"><option value="">—</option>${Object.entries(US_STATES).map(([c, n]) => `<option value="${esc(c)}">${esc(n)}</option>`).join('')}</select></div>
          <div class="field"><label class="field__label" for="p-zip">ZIP <span class="field__optional">(optional)</span></label><input class="input" id="p-zip" name="zip" inputmode="numeric" maxlength="10" /></div>
          <div class="field"><label class="field__label" for="p-poster">Poster name</label><input class="input" id="p-poster" name="poster" maxlength="120" value="Leta Dispatch" /></div>
          <div class="field"><label class="field__label" for="p-pmin">Pay (min)</label><div class="input-group"><span class="input-group__addon">$</span><input class="input" id="p-pmin" name="payMin" type="number" min="0" step="1" inputmode="decimal" /></div></div>
          <div class="field"><label class="field__label" for="p-pmax">Pay (max) <span class="field__optional">(optional)</span></label><div class="input-group"><span class="input-group__addon">$</span><input class="input" id="p-pmax" name="payMax" type="number" min="0" step="1" inputmode="decimal" /></div></div>
          <div class="field"><label class="field__label" for="p-period">Pay period</label><select class="select" id="p-period" name="period"><option value="hour">Per hour</option><option value="job">Per job (flat)</option><option value="day">Per day</option><option value="week">Per week</option><option value="year">Per year</option></select></div>
          <div class="field"><label class="field__label" for="p-hours">Est. hours <span class="field__optional">(optional)</span></label><input class="input" id="p-hours" name="estHours" type="number" min="0" step="0.5" inputmode="decimal" /></div>
          <div class="field"><label class="field__label" for="p-start">Start date <span class="field__optional">(optional)</span></label><input class="input" id="p-start" name="startDate" type="date" /></div>
          <div class="field"><label class="field__label" for="p-exp">Closes <span class="field__optional">(optional)</span></label><input class="input" id="p-exp" name="expiresAt" type="date" /></div>
          <fieldset class="fieldset field--full"><legend>Skills</legend><div class="chip-group" role="group" aria-label="Skills">${skillChips}</div></fieldset>
          <div class="field field--full"><label class="field__label" for="p-req">Requirements <span class="field__optional">(one per line)</span></label><textarea class="textarea" id="p-req" name="requirements" rows="3" maxlength="3000"></textarea></div>
          <div class="field"><label class="field__label" for="p-apply">How techs apply</label><select class="select" id="p-apply" name="applyMode"><option value="${APPLY_MODES.LETA}">Apply in Leta</option><option value="${APPLY_MODES.EXTERNAL_DIRECT}">External link</option><option value="${APPLY_MODES.EXTERNAL_GUIDED}">External (guided)</option></select></div>
          <div class="field"><label class="field__label" for="p-vis">Visibility</label><select class="select" id="p-vis" name="visibility"><option value="public">Public board</option><option value="private">Private (link only)</option></select></div>
          <div class="field field--full" data-ext hidden><label class="field__label" for="p-url">External apply URL</label><input class="input" id="p-url" name="externalUrl" type="url" placeholder="https://…" aria-describedby="p-url-err" /><p class="field__error" id="p-url-err">Enter a valid http(s) URL.</p></div>
          <p class="field__error field--full" data-errors role="alert"></p>
          <div class="form-actions"><button type="submit" class="btn btn--primary">${icon('i-sparkles')}Publish to board</button><button type="reset" class="btn btn--ghost">Clear</button></div>
        </div>
      </form>
      <aside class="stack" aria-label="Preview"><h3 class="h4">Preview</h3><div data-preview></div><p class="text-xs text-muted">Published immediately as <strong>open</strong> on the public board (source: Leta). The action is recorded in the audit log.</p></aside>
    </div>`;
  const form = view.querySelector('[data-publish]');
  const preview = view.querySelector('[data-preview]');
  const skills = new Set();

  // Optional Chrome-clipper prefill (#publish/<base64url> or ?clip=<base64url>)
  const rawClip = (typeof param === 'string' && param.trim()) || new URLSearchParams(window.location.search).get('clip') || '';
  if (rawClip) {
    try {
      const b64 = rawClip.replace(/-/g, '+').replace(/_/g, '/');
      const bin = atob(b64);
      const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
      const clip = JSON.parse(new TextDecoder().decode(bytes));
      if (clip && typeof clip === 'object') {
        const setVal = (sel, val) => {
          const node = form.querySelector(sel);
          if (node && val != null && val !== '') node.value = String(val);
        };
        setVal('#p-title', clip.title);
        setVal('#p-desc', clip.description);
        setVal('#p-kind', clip.kind);
        setVal('#p-work', clip.workType);
        setVal('#p-city', clip.city);
        setVal('#p-state', clip.state);
        setVal('#p-zip', clip.zip);
        setVal('#p-poster', clip.poster);
        setVal('#p-pmin', clip.payMin);
        setVal('#p-pmax', clip.payMax);
        setVal('#p-period', clip.period);
        setVal('#p-hours', clip.estHours);
        setVal('#p-apply', clip.applyMode);
        setVal('#p-vis', clip.visibility);
        setVal('#p-url', clip.externalUrl);
        if (Array.isArray(clip.requirements)) setVal('#p-req', clip.requirements.join('\n'));
        if (Array.isArray(clip.skills)) {
          for (const sk of clip.skills) {
            const chip = form.querySelector(`[data-skill="${CSS.escape(String(sk))}"]`);
            if (chip) {
              skills.add(String(sk));
              chip.setAttribute('aria-pressed', 'true');
            }
          }
        }
      }
    } catch (err) {
      console.warn('[staff-publish] invalid clip payload', err);
    }
  }

  const build = () => {
    const fd = new FormData(form);
    const num = (k) => {
      const v = String(fd.get(k) || '').trim();
      return v === '' ? null : Number(v);
    };
    const payMin = num('payMin');
    const payMax = num('payMax');
    const applyMode = String(fd.get('applyMode'));
    const input = {
      title: String(fd.get('title') || '').trim(),
      description: String(fd.get('description') || '').trim(),
      kind: String(fd.get('kind')),
      workType: String(fd.get('workType')),
      location: { city: String(fd.get('city') || '').trim() || null, state: String(fd.get('state') || '') || null, zip: String(fd.get('zip') || '').trim() || null, remote: String(fd.get('workType')) !== 'onsite' },
      pay: payMin != null && Number.isFinite(payMin) ? { min: payMin, max: payMax != null && Number.isFinite(payMax) ? payMax : null, period: String(fd.get('period')) } : undefined,
      schedule: { estHours: num('estHours'), startDate: fd.get('startDate') || null },
      expiresAt: fd.get('expiresAt') ? new Date(`${fd.get('expiresAt')}T23:59:00`).toISOString() : null,
      skills: [...skills],
      requirements: String(fd.get('requirements') || '').split('\n').map((s) => s.trim()).filter(Boolean),
      applyMode,
      externalUrl: applyMode === APPLY_MODES.LETA ? null : String(fd.get('externalUrl') || '').trim() || null,
      visibility: String(fd.get('visibility')),
      poster: { name: String(fd.get('poster') || '').trim() || 'Leta Dispatch', type: 'leta' },
      status: 'open',
    };
    return input;
  };
  const refresh = () => {
    const input = build();
    view.querySelector('[data-ext]').hidden = input.applyMode === APPLY_MODES.LETA;
    const job = createJob({ ...input, sourceId: 'leta', title: input.title || 'Job title' }, getSource('leta'));
    preview.innerHTML = jobCardHtml(job, { preview: true, showSave: false });
  };
  form.addEventListener('input', debounce(refresh, 120));
  form.addEventListener('change', refresh);
  form.addEventListener('click', (e) => {
    const chip = e.target.closest('[data-skill]');
    if (!chip) return;
    const on = chip.getAttribute('aria-pressed') !== 'true';
    chip.setAttribute('aria-pressed', String(on));
    if (on) skills.add(chip.dataset.skill);
    else skills.delete(chip.dataset.skill);
    refresh();
  });
  form.addEventListener('reset', () => {
    skills.clear();
    $$('[data-skill]', form).forEach((c) => c.setAttribute('aria-pressed', 'false'));
    setTimeout(refresh, 0);
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!allowed('jobs.publish')) return toast('Your title can’t publish jobs.', { type: 'danger' });
    const input = build();
    const errBox = form.querySelector('[data-errors]');
    errBox.classList.remove('is-visible');
    $$('.field.is-invalid', form).forEach((f) => f.classList.remove('is-invalid'));
    $$('[aria-invalid]', form).forEach((f) => f.removeAttribute('aria-invalid'));
    let bad = false;
    if (input.title.length < 4) {
      const f = form.querySelector('#p-title');
      f.closest('.field').classList.add('is-invalid');
      f.setAttribute('aria-invalid', 'true');
      bad = true;
    }
    if (input.applyMode !== APPLY_MODES.LETA && !safeUrl(input.externalUrl)) {
      const f = form.querySelector('#p-url');
      f.closest('.field').classList.add('is-invalid');
      f.setAttribute('aria-invalid', 'true');
      bad = true;
    }
    const check = validateJob(createJob({ ...input, sourceId: 'leta' }, getSource('leta')));
    if (bad || !check.ok) {
      if (!check.ok) {
        errBox.textContent = check.errors.join(' · ');
        errBox.classList.add('is-visible');
      }
      form.querySelector('[aria-invalid="true"]')?.focus();
      return;
    }
    const btn = form.querySelector('[type="submit"]');
    setBusy(btn, true);
    try {
      const { id } = await fb.callable('staffPublishJob')({ job: input });
      toast('Job published.', { type: 'success', action: { label: 'View on board', href: `/jobs.html#job=${encodeURIComponent(id)}` } });
      form.reset();
    } catch (err) {
      errBox.textContent = friendlyError(err);
      errBox.classList.add('is-visible');
    } finally {
      setBusy(btn, false);
    }
  });
  refresh();
}

/* ================================================================== dispatch */

const TICKET_STATUSES = [
  ['pending', 'Pending'], ['assigned', 'Assigned'], ['en_route', 'En route'], ['on_site', 'On site'],
  ['in_progress', 'In progress'], ['escalated', 'Escalated'], ['completed', 'Completed'], ['cancelled', 'Cancelled'],
];
const TICKET_TONE = { pending: 'warning', assigned: 'info', en_route: 'info', on_site: 'accent', in_progress: 'accent', escalated: 'danger', completed: 'success', cancelled: 'neutral' };

function ticketBadge(status) {
  const label = (TICKET_STATUSES.find(([id]) => id === status) || [null, status || 'unknown'])[1];
  return `<span class="badge badge--${TICKET_TONE[status] || 'neutral'}">${esc(label)}</span>`;
}

async function dispatch({ view, m, alive }) {
  let status = 'active';
  view.innerHTML = `${headerHtml(m)}
    <div class="chip-scroller" role="group" aria-label="Ticket status">
      <button type="button" class="chip chip--sm" aria-pressed="true" data-status="active">Active</button>
      ${TICKET_STATUSES.map(([id, label]) => `<button type="button" class="chip chip--sm" aria-pressed="false" data-status="${id}">${esc(label)}</button>`).join('')}
    </div>
    <div class="mt-4" data-list></div>`;
  const list = view.querySelector('[data-list]');
  let tickets = [];
  const load = () => section(list, 'dispatch tickets', async () => {
    const constraints = status === 'active' ? [fb.orderBy('createdAt', 'desc'), fb.limit(200)] : [fb.where('status', '==', status), fb.orderBy('createdAt', 'desc'), fb.limit(100)];
    tickets = await getDocs(col('tickets'), ...constraints);
    if (!alive()) return;
    const rows = status === 'active' ? tickets.filter((t) => !['completed', 'cancelled'].includes(t.status)) : tickets;
    if (status === 'active' && rows.length) {
      const groups = TICKET_STATUSES.filter(([id]) => !['completed', 'cancelled'].includes(id));
      list.innerHTML = `<div class="board">${groups.map(([id, label]) => {
        const items = rows.filter((t) => t.status === id);
        return `<section class="board__col" aria-label="${esc(label)}"><p class="board__title"><span>${esc(label)}</span><span class="badge badge--neutral">${items.length}</span></p>
          ${items.map((t) => `<button type="button" class="card card--pad-sm" style="text-align:left;cursor:pointer;font:inherit;color:inherit" data-ticket="${esc(t.id)}">
            <span class="fw-600 text-sm">${esc(t.title || t.issueType || 'Ticket')}</span>
            <span class="text-xs text-muted">${esc(t.address?.formatted || '')}</span>
            <span class="cluster cluster--sm text-xs">${t.urgency === 'asap' ? '<span class="badge badge--danger">ASAP</span>' : ''}<span class="text-muted">${esc(relativeTime(t.createdAt))}</span></span>
          </button>`).join('') || '<p class="text-xs text-muted">None</p>'}</section>`;
      }).join('')}</div>`;
    } else {
      list.innerHTML = tableHtml(
        [{ label: 'Ticket' }, { label: 'Status' }, { label: 'Urgency' }, { label: 'Site' }, { label: 'Tech' }, { label: 'Created' }],
        rows.map((t) => `<tr><th scope="row" data-label="Ticket"><button type="button" class="btn btn--link" style="padding:0;text-align:left;white-space:normal" data-ticket="${esc(t.id)}">${esc(t.title || t.issueType || 'Ticket')}</button><div class="text-xs text-muted">${esc(t.sourceSystem || '')}${t.partnerWorkOrderId ? ` · WO ${esc(t.partnerWorkOrderId)}` : ''}</div></th>
          ${td('Status', ticketBadge(t.status))}${td('Urgency', esc(t.urgency || '—'))}${td('Site', esc(t.address?.formatted || '—'))}${td('Tech', t.assignedTechId ? `<span class="ops-code">${esc(shortId(t.assignedTechId))}</span>` : '<span class="text-muted">Unassigned</span>')}${td('Created', when(t.createdAt))}</tr>`),
        { empty: 'No tickets with this status.', caption: 'Dispatch tickets' },
      );
    }
  });
  view.addEventListener('click', (e) => {
    const chip = e.target.closest('[data-status]');
    if (chip) {
      status = chip.dataset.status;
      $$('[data-status]', view).forEach((c) => c.setAttribute('aria-pressed', String(c === chip)));
      load();
      return;
    }
    const t = e.target.closest('[data-ticket]');
    if (t) {
      const ticket = tickets.find((x) => x.id === t.dataset.ticket);
      if (ticket) openSheet({
        title: ticket.title || 'Ticket',
        label: 'Dispatch ticket',
        body: `${kvHtml([
          ['Ticket id', `<span class="ops-code">${esc(ticket.id)}</span>`],
          ['Status', ticketBadge(ticket.status)],
          ['Issue', fieldVal(ticket.issueType)],
          ['Urgency', fieldVal(ticket.urgency)],
          ['Site', fieldVal(ticket.address?.formatted)],
          ['Customer', ticket.customerId ? `<span class="ops-code">${esc(ticket.customerId)}</span>` : '—'],
          ['Field tech', ticket.assignedTechId ? `<span class="ops-code">${esc(ticket.assignedTechId)}</span>` : 'Unassigned'],
          ['Remote tech', ticket.remoteTechId ? `<span class="ops-code">${esc(ticket.remoteTechId)}</span>` : '—'],
          ['Partner', fieldVal(ticket.partnerId)],
          ['Source system', fieldVal(ticket.sourceSystem)],
          ['Partner WO', fieldVal(ticket.partnerWorkOrderId)],
          ['Estimate', ticket.pricing ? esc(`$${ticket.pricing.estimateMin ?? '?'}–$${ticket.pricing.estimateMax ?? '?'}`) : '—'],
          ['Payment', fieldVal(ticket.payment?.status)],
          ['Created', esc(formatDateTime(ticket.createdAt))],
        ])}${ticket.description ? `<div class="stack stack--xs"><h3 class="h4">Description</h3><p class="pre-line text-sm">${esc(ticket.description)}</p></div>` : ''}
        <p class="text-xs text-muted">Assignment and live sessions are run from the Leta mobile app.</p>`,
      });
    }
  });
  load();
}

/* ================================================================== applications */

const APP_NEXT = { submitted: ['shortlisted', 'hired', 'declined'], shortlisted: ['hired', 'declined'] };
const APP_ACTION_LABEL = { shortlisted: 'Shortlist', hired: 'Hire', declined: 'Decline' };

async function applications({ view, m, alive }) {
  let filter = 'all';
  let apps = [];
  view.innerHTML = `${headerHtml(m)}
    <div class="toolbar">
      <label class="visually-hidden" for="app-status">Status</label>
      <select class="select select--sm" id="app-status" style="width:auto"><option value="all">All statuses</option>${['submitted', 'shortlisted', 'hired', 'declined', 'withdrawn'].map((s) => `<option value="${s}">${esc(s)}</option>`).join('')}</select>
      <input class="input input--sm" type="search" id="app-q" placeholder="Search tech, job…" aria-label="Search applications" style="flex:1 1 12rem;width:auto" />
    </div>
    <div class="mt-4" data-list></div>`;
  const list = view.querySelector('[data-list]');
  let q = '';
  const render = () => {
    const rows = apps.filter((a) => (filter === 'all' || a.status === filter) && (!q || [a.techName, a.jobTitle, a.jobId, a.techId, a.clientId].join(' ').toLowerCase().includes(q)));
    list.innerHTML = tableHtml(
      [{ label: 'Technician' }, { label: 'Job' }, { label: 'Rate', num: true }, { label: 'Availability' }, { label: 'Status' }, { label: 'Applied' }, { label: 'Actions' }],
      rows.map((a) => `<tr><th scope="row" data-label="Technician">${esc(a.techName || shortId(a.techId))}${a.note ? `<div class="text-xs text-muted">${esc(truncate(a.note, 90))}</div>` : ''}</th>
        ${td('Job', `<a href="/jobs.html#job=${encodeURIComponent(a.jobId || '')}" target="_blank" rel="noopener">${esc(a.jobTitle || shortId(a.jobId))}</a>`)}
        ${td('Rate', a.rate != null ? esc(`$${a.rate}`) : '—', ' class="num"')}
        ${td('Availability', esc(a.availability || '—'))}
        ${td('Status', statusBadge(a.status))}
        ${td('Applied', when(a.createdAt))}
        ${td('Actions', `<div class="cluster cluster--sm">${(APP_NEXT[a.status] || []).map((s) => `<button type="button" class="btn btn--sm ${s === 'hired' ? 'btn--primary' : s === 'declined' ? 'btn--ghost' : 'btn--secondary'}" data-app="${esc(a.id)}" data-to="${s}">${APP_ACTION_LABEL[s]}</button>`).join('') || '<span class="text-muted text-xs">—</span>'}</div>`)}</tr>`),
      { empty: 'No applications.', caption: 'Applications' },
    );
  };
  view.querySelector('#app-status').addEventListener('change', (e) => {
    filter = e.target.value;
    render();
  });
  view.querySelector('#app-q').addEventListener('input', debounce((e) => {
    q = e.target.value.trim().toLowerCase();
    render();
  }, 150));
  list.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-app]');
    if (!btn || !allowed('applications.manage')) return;
    const a = apps.find((x) => x.id === btn.dataset.app);
    const to = btn.dataset.to;
    if (to !== 'shortlisted' && !(await confirmDialog({ title: `${APP_ACTION_LABEL[to]} ${a.techName || 'this technician'}?`, message: 'The technician is notified.', confirmLabel: APP_ACTION_LABEL[to], danger: to === 'declined' }))) return;
    setBusy(btn, true);
    try {
      const res = await fb.callable('updateApplication')({ applicationId: a.id, status: to });
      a.status = res?.status || to;
      toast(`Application ${a.status}.`, { type: 'success' });
      render();
    } catch (err) {
      toastError(err);
      if (btn.isConnected) setBusy(btn, false);
    }
  });
  await section(list, 'applications', async () => {
    apps = await getDocs(col('applications'), fb.orderBy('createdAt', 'desc'), fb.limit(200));
    if (alive()) render();
  });
}

/* ================================================================== technician vetting */

const VET_STATUSES = [['pending', 'Pending'], ['approved', 'Approved'], ['needs_info', 'Needs info'], ['rejected', 'Rejected']];
const APP_FIELD_ORDER = [
  ['legal_first_name', 'First name'], ['legal_last_name', 'Last name'], ['preferred_name', 'Preferred name'], ['email', 'Email'], ['phone', 'Phone'],
  ['city', 'City'], ['state', 'State'], ['zip', 'ZIP'], ['home_metro', 'Home metro'], ['travel_radius', 'Travel radius'],
  ['skills', 'Skills'], ['skills_other', 'Other skills'], ['skill_level_self', 'Self-rated level'], ['experience_years', 'Experience (yrs)'], ['certifications', 'Certifications'],
  ['education', 'Education'], ['insurance_status', 'Insurance'], ['background_check_consent', 'Background check consent'], ['drivers_license_valid', 'Valid driver’s license'], ['vehicle_reliable', 'Reliable vehicle'],
  ['work_authorized', 'Work authorized'], ['tools_summary', 'Tools'], ['availability', 'Availability'], ['hours_per_week', 'Hours/week'], ['min_payout_per_job', 'Min payout per job'],
  ['prior_gig_work', 'Prior gig work'], ['prior_gig_detail', 'Gig detail'], ['profile_headline', 'Headline'], ['profile_pitch', 'Pitch'], ['why_leta', 'Why Leta'],
  ['proud_job', 'Proudest job'], ['tough_customer', 'Tough customer'], ['portfolio_url', 'Portfolio'], ['additional_notes', 'Notes'],
];
const HIDDEN_APP_FIELDS = new Set(['review', 'status', 'createdAt', 'updatedAt', 'id', 'info_accurate', 'birth_year']);

function applicantName(a) {
  return [a.preferred_name || a.legal_first_name || a.firstName || a.name, a.legal_last_name || a.lastName].filter(Boolean).join(' ') || a.email || 'Applicant';
}

async function techs({ view, m, param, alive }) {
  const startVerified = param === 'verified';
  view.innerHTML = `${headerHtml(m)}
    <div class="tabs tabs--underline"><div class="tabs__list" role="tablist" aria-label="Vetting views">
      <button class="tabs__tab" role="tab" id="vt-apps" aria-controls="vp" aria-selected="${!startVerified}" ${startVerified ? 'tabindex="-1"' : ''} data-tab="apps">Network applications</button>
      <button class="tabs__tab" role="tab" id="vt-ver" aria-controls="vp" aria-selected="${startVerified}" ${startVerified ? '' : 'tabindex="-1"'} data-tab="verified">Leta Verified reviews</button>
    </div></div>
    <div class="toolbar mt-4" data-app-filters>
      <label class="visually-hidden" for="vet-status">Status</label>
      <select class="select select--sm" id="vet-status" style="width:auto">${VET_STATUSES.map(([id, l]) => `<option value="${id}">${esc(l)}</option>`).join('')}<option value="all">All</option></select>
      <input class="input input--sm" type="search" id="vet-q" placeholder="Search name, email, city, skill…" aria-label="Search applicants" style="flex:1 1 12rem;width:auto" />
    </div>
    <div class="tabs__panel mt-4" id="vp" role="tabpanel" tabindex="-1" data-list></div>`;
  const list = view.querySelector('[data-list]');
  const tabs = $$('[role="tab"]', view);
  let tab = startVerified ? 'verified' : 'apps';
  let status = 'pending';
  let q = '';
  let apps = [];
  let users = [];

  const renderApps = () => {
    const rows = apps.filter((a) => !q || [applicantName(a), a.email, a.city, a.state, a.home_metro, [].concat(a.skills || []).join(' ')].join(' ').toLowerCase().includes(q));
    list.innerHTML = tableHtml(
      [{ label: 'Applicant' }, { label: 'Location' }, { label: 'Skills' }, { label: 'Experience' }, { label: 'Status' }, { label: 'Applied' }],
      rows.map((a) => `<tr><th scope="row" data-label="Applicant"><button type="button" class="btn btn--link" style="padding:0;text-align:left" data-vet-app="${esc(a.id)}">${esc(applicantName(a))}</button><div class="text-xs text-muted">${esc(a.email || '')}</div></th>
        ${td('Location', esc([a.city, a.state].filter(Boolean).join(', ') || a.home_metro || '—'))}
        ${td('Skills', esc(truncate([].concat(a.skills || []).join(', '), 80) || '—'))}
        ${td('Experience', esc(a.experience_years != null ? `${a.experience_years} yrs` : '—'))}
        ${td('Status', statusBadge(a.review?.status || a.status || 'pending'))}
        ${td('Applied', when(a.createdAt))}</tr>`),
      { empty: 'No applications with this status.', caption: 'Technician applications' },
    );
  };
  const renderUsers = () => {
    list.innerHTML = tableHtml(
      [{ label: 'Technician' }, { label: 'Skills' }, { label: 'ZIP' }, { label: 'Requested' }, { label: 'Status' }],
      users.map((u) => `<tr><th scope="row" data-label="Technician"><button type="button" class="btn btn--link" style="padding:0;text-align:left" data-vet-user="${esc(u.id)}">${esc(u.displayName || u.email || shortId(u.id))}</button><div class="text-xs text-muted">${esc(u.email || '')}</div></th>
        ${td('Skills', esc((u.skills || []).map(skillLabel).join(', ') || '—'))}${td('ZIP', esc(u.zip || '—'))}${td('Requested', when(u.vetting?.requestedAt))}${td('Status', statusBadge(u.vetting?.status === 'requested' ? 'pending' : u.vetting?.status))}</tr>`),
      { empty: 'No Verified reviews waiting.', caption: 'Verified reviews' },
    );
  };
  const load = () => {
    view.querySelector('[data-app-filters]').hidden = tab !== 'apps';
    list.setAttribute('aria-labelledby', tab === 'apps' ? 'vt-apps' : 'vt-ver');
    if (tab === 'apps') {
      return section(list, 'technician applications', async () => {
        const c = status === 'all' ? [fb.orderBy('createdAt', 'desc'), fb.limit(200)] : [fb.where('status', '==', status), fb.orderBy('createdAt', 'desc'), fb.limit(200)];
        apps = await getDocs(col('technician_applications'), ...c);
        if (alive() && tab === 'apps') renderApps();
      });
    }
    return section(list, 'Verified reviews', async () => {
      const [requested, info] = await Promise.all([
        getDocs(col('users'), fb.where('vetting.status', '==', 'requested'), fb.limit(200)),
        getDocs(col('users'), fb.where('vetting.status', '==', 'needs_info'), fb.limit(200)).catch(() => []),
      ]);
      users = [...requested, ...info];
      if (alive() && tab === 'verified') renderUsers();
    });
  };
  const selectTab = (t) => {
    tab = t;
    tabs.forEach((x) => {
      const on = x.dataset.tab === t;
      x.setAttribute('aria-selected', String(on));
      x.tabIndex = on ? 0 : -1;
    });
    load();
  };
  tabs.forEach((t) => t.addEventListener('click', () => selectTab(t.dataset.tab)));
  tabs.forEach((t, i) => t.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    const next = tabs[(i + 1) % tabs.length];
    next.focus();
    selectTab(next.dataset.tab);
  }));
  view.querySelector('#vet-status').addEventListener('change', (e) => {
    status = e.target.value;
    load();
  });
  view.querySelector('#vet-q').addEventListener('input', debounce((e) => {
    q = e.target.value.trim().toLowerCase();
    renderApps();
  }, 150));
  list.addEventListener('click', (e) => {
    const a = e.target.closest('[data-vet-app]');
    if (a) {
      const app = apps.find((x) => x.id === a.dataset.vetApp);
      if (app) openApplicationSheet(app, () => renderApps());
      return;
    }
    const u = e.target.closest('[data-vet-user]');
    if (u) {
      const user = users.find((x) => x.id === u.dataset.vetUser);
      if (user) openVerifiedSheet(user, () => renderUsers());
    }
  });
  await load();
  if (param && param.startsWith('app:')) {
    const id = param.slice(4);
    try {
      const snap = await fb.getDoc(docRef('technician_applications', id));
      if (snap.exists() && alive()) openApplicationSheet({ id: snap.id, ...snap.data() }, () => load());
    } catch (err) {
      toastError(err);
    }
  }
}

function openApplicationSheet(app, onChange) {
  const known = APP_FIELD_ORDER.filter(([k]) => app[k] != null && app[k] !== '').map(([k, label]) => [label, k === 'portfolio_url' && safeUrl(app[k]) ? `<a ${externalLinkAttrs(app[k])}>${esc(app[k])}</a>` : k === 'email' ? `<a href="mailto:${esc(app[k])}">${esc(app[k])}</a>` : fieldVal(app[k])]);
  const extra = Object.keys(app).filter((k) => !HIDDEN_APP_FIELDS.has(k) && !APP_FIELD_ORDER.some(([x]) => x === k)).sort().map((k) => [k.replace(/_/g, ' '), fieldVal(app[k])]);
  const review = app.review || {};
  const dlg = openSheet({
    title: applicantName(app),
    label: 'Network application',
    wide: true,
    body: `${kvHtml([['Submitted', esc(formatDateTime(app.createdAt))], ['Status', statusBadge(review.status || app.status || 'pending')], ...known, ...extra])}
      ${review.by ? `<p class="text-xs text-muted">Last reviewed by ${esc(staffName(review.by))} ${esc(relativeTime(review.at))}</p>` : ''}
      <form class="card card--sunken form" data-review>
        <h3 class="h4">Review</h3>
        <div class="field"><label class="field__label" for="rv-status">Decision</label><select class="select" id="rv-status" name="status">${VET_STATUSES.map(([id, l]) => `<option value="${id}" ${(review.status || app.status || 'pending') === id ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></div>
        <div class="field"><label class="field__label" for="rv-notes">Notes <span class="field__optional">(internal)</span></label><textarea class="textarea" id="rv-notes" name="notes" maxlength="2000" rows="3">${esc(review.notes || '')}</textarea></div>
      </form>`,
    foot: '<button type="button" class="btn btn--ghost" data-close>Cancel</button><button type="button" class="btn btn--primary" data-save-review>Save review</button>',
  });
  dlg.foot.querySelector('[data-save-review]').addEventListener('click', async (e) => {
    if (!allowed('techs.vet')) return;
    const btn = e.currentTarget;
    const fd = new FormData(dlg.body.querySelector('[data-review]'));
    const status = String(fd.get('status'));
    const nextReview = { status, by: session.uid, at: new Date().toISOString(), notes: String(fd.get('notes') || '').trim().slice(0, 2000) };
    setBusy(btn, true);
    try {
      // Rules: techs.vet may change only review, status, updatedAt.
      await fb.updateDoc(docRef('technician_applications', app.id), { review: nextReview, status, updatedAt: fb.serverTimestamp() });
      app.review = nextReview;
      app.status = status;
      toast('Review saved.', { type: 'success' });
      dlg.close();
      onChange?.();
    } catch (err) {
      toastError(err);
      setBusy(btn, false);
    }
  });
}

function openVerifiedSheet(user, onChange) {
  const v = user.vetting || {};
  const dlg = openSheet({
    title: user.displayName || user.email || 'Technician',
    label: 'Leta Verified review',
    wide: true,
    body: `${kvHtml([
      ['Email', user.email ? `<a href="mailto:${esc(user.email)}">${esc(user.email)}</a>` : '—'],
      ['Phone', user.phone ? `<a href="tel:${esc(String(user.phone).replace(/[^+\d]/g, ''))}">${esc(user.phone)}</a>` : '—'],
      ['ZIP / radius', esc(`${user.zip || '—'}${user.radiusMiles ? ` · ${user.radiusMiles} mi` : ''}`)],
      ['Skills', esc((user.skills || []).map(skillLabel).join(', ') || '—')],
      ['Bio', user.bio ? `<span class="pre-line">${esc(user.bio)}</span>` : '—'],
      ['Requested', esc(formatDateTime(v.requestedAt))],
      ['Currently verified', user.verified ? 'Yes' : 'No'],
    ])}
      <div class="callout callout--info">${icon('i-info')}<div class="callout__body"><p>Check ID, insurance and references before approving. Approval shows the Verified badge on the technician’s applications.</p></div></div>
      <div class="field"><label class="field__label" for="vr-notes">Notes <span class="field__optional">(staff only — never shown to the technician)</span></label><textarea class="textarea" id="vr-notes" maxlength="2000" rows="3" disabled aria-describedby="vr-notes-help"></textarea><p class="field__help" id="vr-notes-help">Loading notes…</p></div>`,
    foot: '<button type="button" class="btn btn--ghost" data-vr="rejected">Reject</button><button type="button" class="btn btn--secondary" data-vr="needs_info">Needs info</button><button type="button" class="btn btn--primary" data-vr="approved">Approve Verified</button>',
  });
  // Notes live in staff_notes/{uid}.vettingNotes (users/{uid} is readable by the technician).
  const notesEl = dlg.body.querySelector('#vr-notes');
  const notesHelp = dlg.body.querySelector('#vr-notes-help');
  let notesLoaded = false;
  let savedNotes = '';
  readStaffNotes(user.id).then((sn) => {
    if (!notesEl.isConnected) return;
    if (sn === null) {
      notesHelp.textContent = 'Couldn’t load staff notes — you can still record a decision.';
      return;
    }
    savedNotes = sn.vettingNotes || '';
    // One-time carry-over of legacy vetting.notes (it's dropped from users/{uid} on the next save).
    notesEl.value = savedNotes || v.notes || '';
    notesEl.disabled = false;
    notesLoaded = true;
    notesHelp.textContent = v.notes && !savedNotes ? 'Carried over from the old review record — saving moves it to staff-only notes.' : 'Up to 2,000 characters.';
  });
  dlg.foot.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-vr]');
    if (!btn || !allowed('techs.vet')) return;
    const decision = btn.dataset.vr;
    const notes = notesEl.value.trim().slice(0, 2000);
    // Exactly the contract keys — a `notes` key here is rejected by the rules.
    const vetting = { status: decision, requestedAt: v.requestedAt ?? null, source: v.source ?? null, reviewedBy: session.uid, reviewedAt: new Date().toISOString() };
    setBusy(btn, true);
    try {
      if (notesLoaded && notes !== savedNotes) await writeStaffNotes(user.id, { vettingNotes: notes });
      // Rules: techs.vet may change only verified, vetting, updatedAt on users/{uid}.
      await fb.updateDoc(docRef('users', user.id), { verified: decision === 'approved', vetting, updatedAt: fb.serverTimestamp() });
      user.vetting = vetting;
      user.verified = decision === 'approved';
      toast(decision === 'approved' ? 'Technician is now Leta Verified.' : 'Review saved.', { type: 'success' });
      dlg.close();
      onChange?.();
    } catch (err) {
      toastError(err);
      setBusy(btn, false);
    }
  });
}

/* ================================================================== clients */

const CLIENT_FLAGS = [['vip', 'VIP'], ['needs_followup', 'Needs follow-up'], ['payment_issue', 'Payment issue'], ['import_help', 'Import help'], ['fraud_review', 'Fraud review']];

const isSuspended = (u) => u.accountStatus === 'suspended';
const flagLabel = (f) => (CLIENT_FLAGS.find(([id]) => id === f) || [f, f])[1];

async function clients({ view, m, alive }) {
  let rows = [];
  let q = '';
  /** uid → staff_notes doc (flags live there now, off the client-readable users doc). null = unavailable. */
  let notesByUid = null;
  view.innerHTML = `${headerHtml(m)}
    <div class="toolbar"><input class="input input--sm" type="search" id="cl-q" placeholder="Search name, company, email…" aria-label="Search clients" style="flex:1 1 14rem;width:auto" /><span class="text-xs text-muted" data-count></span></div>
    <div class="mt-4" data-list></div>`;
  const list = view.querySelector('[data-list]');
  const render = () => {
    const shown = rows.filter((u) => !q || [u.displayName, u.companyName, u.email, u.phone, u.zip, u.id].join(' ').toLowerCase().includes(q));
    view.querySelector('[data-count]').textContent = `${shown.length} of ${rows.length}`;
    list.innerHTML = tableHtml(
      [{ label: 'Client' }, { label: 'Company' }, { label: 'Status' }, ...(notesByUid ? [{ label: 'Flags' }] : []), { label: 'Joined' }],
      shown.map((u) => {
        const flags = notesByUid?.get(u.id)?.flags || [];
        return `<tr><th scope="row" data-label="Client"><button type="button" class="btn btn--link" style="padding:0;text-align:left" data-client="${esc(u.id)}">${esc(u.displayName || u.email || shortId(u.id))}</button><div class="text-xs text-muted">${esc(u.email || '')}</div></th>
        ${td('Company', esc(u.companyName || '—'))}${td('Status', isSuspended(u) ? '<span class="badge badge--danger">Suspended</span>' : statusBadge('active'))}
        ${notesByUid ? td('Flags', flags.map((f) => `<span class="badge badge--warning">${esc(flagLabel(f))}</span>`).join(' ') || '<span class="text-muted">—</span>') : ''}
        ${td('Joined', when(u.createdAt))}</tr>`;
      }),
      { empty: q ? 'No clients match.' : 'No client accounts yet.', caption: 'Clients' },
    );
  };
  view.querySelector('#cl-q').addEventListener('input', debounce((e) => {
    q = e.target.value.trim().toLowerCase();
    render();
  }, 150));
  list.addEventListener('click', (e) => {
    const b = e.target.closest('[data-client]');
    const u = b && rows.find((x) => x.id === b.dataset.client);
    if (u) {
      openClientSheet(u, (saved) => {
        if (saved && notesByUid) notesByUid.set(u.id, { ...(notesByUid.get(u.id) || {}), ...saved });
        render();
      });
    }
  });
  await section(list, 'clients', async () => {
    const [users, notes] = await Promise.all([
      getDocs(col('users'), fb.where('role', '==', 'customer'), fb.limit(500)),
      // One cheap list read for the Flags column; the column is hidden if this title can't read staff_notes.
      getDocs(col('staff_notes'), fb.limit(1000)).catch((err) => {
        console.warn('[staff] staff_notes list', err?.code || err);
        return null;
      }),
    ]);
    rows = users.sort((a, b) => (toDate(b.createdAt)?.getTime() || 0) - (toDate(a.createdAt)?.getTime() || 0));
    notesByUid = notes ? new Map(notes.map((n) => [n.id, n])) : null;
    if (alive()) render();
  });
}

function openClientSheet(u, onChange) {
  const flags = new Set();
  const canSeeJobs = allowed('jobs.moderate') || allowed('jobs.publish') || allowed('dispatch.manage');
  const dlg = openSheet({
    title: u.displayName || u.email || 'Client',
    label: u.companyName || 'Client account',
    wide: true,
    body: `${kvHtml([
      ['User id', `<span class="ops-code">${esc(u.id)}</span>`],
      ['Email', u.email ? `<a href="mailto:${esc(u.email)}">${esc(u.email)}</a>` : '—'],
      ['Phone', fieldVal(u.phone)],
      ['Company', fieldVal(u.companyName)],
      ['ZIP', fieldVal(u.zip)],
      ['Joined', esc(formatDateTime(u.createdAt))],
    ])}
      <form class="form card card--sunken" data-client-form>
        <div class="stack stack--xs">
          <label class="switch"><input type="checkbox" role="switch" class="switch__input" name="accountActive" ${isSuspended(u) ? '' : 'checked'} aria-describedby="cl-active-help" /><span class="switch__track" aria-hidden="true"></span>Account active</label>
          <p class="field__help" id="cl-active-help">Turning this off suspends the account: it can’t post, edit or apply to jobs.</p>
        </div>
        <div class="stack stack--sm" data-staff-notes aria-busy="true">
          <p class="text-xs text-muted">Flags and notes below are staff-only — the client never sees them.</p>
          <fieldset class="fieldset"><legend>Flags</legend><div class="chip-group" role="group" aria-label="Flags">${CLIENT_FLAGS.map(([id, l]) => `<button type="button" class="chip chip--sm" data-flag="${id}" aria-pressed="false" disabled>${esc(l)}</button>`).join('')}</div></fieldset>
          <div class="field"><label class="field__label" for="cl-notes">Account notes <span class="field__optional">(staff only)</span></label><textarea class="textarea" id="cl-notes" name="accountNotes" maxlength="4000" rows="4" disabled aria-describedby="cl-notes-help"></textarea><p class="field__help" id="cl-notes-help">Loading notes…</p></div>
        </div>
      </form>
      <section class="stack stack--sm"><h3 class="h4">Jobs</h3><div data-client-jobs>${canSeeJobs ? loadingHtml('Loading jobs…') : '<p class="text-sm text-muted">Your title can’t view client jobs.</p>'}</div></section>`,
    foot: '<button type="button" class="btn btn--ghost" data-close>Cancel</button><button type="button" class="btn btn--primary" data-save-client>Save</button>',
  });
  // Flags + account notes live in staff_notes/{uid} (users/{uid} is readable by the client).
  const notesBox = dlg.body.querySelector('[data-staff-notes]');
  const notesField = dlg.body.querySelector('#cl-notes');
  const notesHelp = dlg.body.querySelector('#cl-notes-help');
  let notesLoaded = false;
  let saved = { accountNotes: '', flags: [] };
  readStaffNotes(u.id).then((sn) => {
    if (!notesField.isConnected) return;
    notesBox.removeAttribute('aria-busy');
    if (sn === null) {
      notesHelp.textContent = 'Couldn’t load staff notes. You can still change the account status.';
      return;
    }
    // One-time carry-over of legacy fields that used to sit on users/{uid}.
    const legacy = !sn.accountNotes && !sn.flags && (u.accountNotes || (u.flags || []).length);
    saved = { accountNotes: sn.accountNotes || '', flags: Array.isArray(sn.flags) ? sn.flags : [] };
    const startFlags = legacy ? u.flags || [] : saved.flags;
    startFlags.forEach((f) => flags.add(f));
    notesField.value = legacy ? u.accountNotes || '' : saved.accountNotes;
    for (const chip of dlg.body.querySelectorAll('[data-flag]')) {
      chip.disabled = false;
      chip.setAttribute('aria-pressed', String(flags.has(chip.dataset.flag)));
    }
    notesField.disabled = false;
    notesLoaded = true;
    notesHelp.textContent = legacy ? 'Carried over from the old account record — saving moves it to staff-only notes.' : 'Up to 4,000 characters.';
  });
  dlg.body.addEventListener('click', (e) => {
    const chip = e.target.closest('[data-flag]');
    if (!chip || chip.disabled) return;
    const on = chip.getAttribute('aria-pressed') !== 'true';
    chip.setAttribute('aria-pressed', String(on));
    if (on) flags.add(chip.dataset.flag);
    else flags.delete(chip.dataset.flag);
  });
  dlg.foot.querySelector('[data-save-client]').addEventListener('click', async (e) => {
    if (!allowed('clients.manage')) return;
    const btn = e.currentTarget;
    const form = dlg.body.querySelector('[data-client-form]');
    const accountStatus = form.accountActive.checked ? 'active' : 'suspended';
    const statusChanged = accountStatus !== (isSuspended(u) ? 'suspended' : 'active');
    const notes = { accountNotes: notesField.value.trim().slice(0, 4000), flags: [...flags].slice(0, 20) };
    const notesChanged = notesLoaded && (notes.accountNotes !== saved.accountNotes || notes.flags.join() !== saved.flags.join());
    if (!statusChanged && !notesChanged) {
      dlg.close();
      return;
    }
    if (statusChanged && accountStatus === 'suspended') {
      const ok = await confirmDialog({ title: 'Suspend this account?', message: `${u.companyName || u.displayName || u.email || 'This client'} won’t be able to post, edit or apply to jobs until you reactivate the account.`, confirmLabel: 'Suspend', danger: true });
      if (!ok) return;
    }
    setBusy(btn, true);
    try {
      if (notesChanged) await writeStaffNotes(u.id, notes);
      // Legacy accountNotes/flags on users/{uid} are readable by the client: once they're safely in
      // staff_notes, strip them. Rules let clients.manage change accountStatus + updatedAt and only
      // *delete* (never set) accountNotes/flags.
      const stripLegacy = notesChanged && (u.accountNotes !== undefined || u.flags !== undefined);
      if (statusChanged || stripLegacy) {
        const patch = { updatedAt: fb.serverTimestamp() };
        if (statusChanged) patch.accountStatus = accountStatus;
        if (stripLegacy) Object.assign(patch, { accountNotes: fb.deleteField(), flags: fb.deleteField() });
        await fb.updateDoc(docRef('users', u.id), patch);
        if (statusChanged) u.accountStatus = accountStatus;
        if (stripLegacy) {
          delete u.accountNotes;
          delete u.flags;
        }
      }
      toast(statusChanged && accountStatus === 'suspended' ? 'Account suspended.' : 'Client updated.', { type: 'success' });
      dlg.close();
      onChange?.(notesChanged ? notes : null);
    } catch (err) {
      toastError(err);
      setBusy(btn, false);
    }
  });
  if (canSeeJobs) {
    section(dlg.body.querySelector('[data-client-jobs]'), 'client jobs', async (el) => {
      const jobs = (await getDocs(col('jobs'), fb.where('clientId', '==', u.id), fb.orderBy('postedAt', 'desc'), fb.limit(50))).map(normalizeJob);
      el.innerHTML = jobs.length ? `<ul class="list-plain">${jobs.map((j) => `<li class="row-card"><div class="row-card__main"><span class="fw-600 text-sm">${esc(j.title)}</span><span class="text-xs text-muted">${esc(formatLocation(j.location))} · ${esc(relativeTime(j.postedAt))}</span></div>${statusBadge(j.status)}${allowed('jobs.moderate') ? `<a class="btn btn--ghost btn--sm" href="#moderation/${encodeURIComponent(j.id)}">Open</a>` : ''}</li>`).join('')}</ul>` : '<p class="text-sm text-muted">No jobs yet.</p>';
      el.addEventListener('click', (ev) => {
        if (ev.target.closest('a[href^="#moderation"]')) dlg.close();
      });
    });
  }
}

/* ================================================================== support */

const SUPPORT_STATUSES = [['open', 'Open'], ['pending', 'Pending'], ['resolved', 'Resolved'], ['all', 'All']];

async function support({ view, m, param, alive }) {
  let status = 'open';
  let tickets = [];
  await loadStaff();
  view.innerHTML = `${headerHtml(m)}
    <div class="chip-group" role="group" aria-label="Ticket status">${SUPPORT_STATUSES.map(([id, l]) => `<button type="button" class="chip chip--sm" aria-pressed="${id === status}" data-ts="${id}">${esc(l)}</button>`).join('')}
      <button type="button" class="chip chip--sm" aria-pressed="false" data-mine>Assigned to me</button></div>
    <div class="mt-4" data-list></div>`;
  const list = view.querySelector('[data-list]');
  let mine = false;
  const render = () => {
    const rows = tickets.filter((t) => !mine || t.assigneeId === session.uid);
    list.innerHTML = tableHtml(
      [{ label: 'Subject' }, { label: 'From' }, { label: 'Category' }, { label: 'Priority' }, { label: 'Assignee' }, { label: 'Status' }, { label: 'Updated' }],
      rows.map((t) => `<tr><th scope="row" data-label="Subject"><a href="#support/${encodeURIComponent(t.id)}" class="fw-600">${esc(t.subject || '(no subject)')}</a><div class="text-xs text-muted">${esc(truncate(t.body || '', 90))}</div></th>
        ${td('From', `${esc(t.requesterEmail || shortId(t.requesterId))}<div class="text-xs text-muted">${esc(t.requesterRole || '')}</div>`)}
        ${td('Category', esc(t.category || '—'))}
        ${td('Priority', t.priority === 'high' ? '<span class="badge badge--danger">High</span>' : t.priority === 'low' ? '<span class="badge badge--neutral">Low</span>' : '<span class="badge badge--info">Normal</span>')}
        ${td('Assignee', esc(t.assigneeName || (t.assigneeId ? staffName(t.assigneeId) : '—')))}
        ${td('Status', statusBadge(t.status))}${td('Updated', when(t.updatedAt || t.createdAt))}</tr>`),
      { empty: 'No tickets here. Nice.', caption: 'Support tickets' },
    );
  };
  const load = () => section(list, 'support tickets', async () => {
    const c = status === 'all' ? [fb.orderBy('updatedAt', 'desc'), fb.limit(150)] : [fb.where('status', '==', status), fb.orderBy('updatedAt', 'desc'), fb.limit(150)];
    tickets = await getDocs(col('support_tickets'), ...c);
    if (alive()) render();
  });
  view.addEventListener('click', (e) => {
    const s = e.target.closest('[data-ts]');
    if (s) {
      status = s.dataset.ts;
      $$('[data-ts]', view).forEach((x) => x.setAttribute('aria-pressed', String(x === s)));
      load();
      return;
    }
    const mineBtn = e.target.closest('[data-mine]');
    if (mineBtn) {
      mine = !mine;
      mineBtn.setAttribute('aria-pressed', String(mine));
      render();
    }
  });
  await load();
  if (param) openTicketThread(param, () => load(), alive);
}

/* Internal ticket notes: support_tickets/{id}/internal/notes — the ticket doc itself is readable by the
   requester, so staff-only text never goes there. Read/write: support.handle, or compliance.review on
   category 'compliance' tickets. */
function ticketNotesHtml() {
  return `<form class="card card--sunken form" data-ticket-notes aria-busy="true"><h3 class="h4">Internal notes</h3>
    <div class="field"><label class="field__label" for="tk-notes">Notes <span class="field__optional">(staff only — the requester never sees these)</span></label><textarea class="textarea" id="tk-notes" name="text" maxlength="4000" rows="3" disabled aria-describedby="tk-notes-help"></textarea><p class="field__help" id="tk-notes-help">Loading notes…</p></div>
    <div class="form-actions"><button type="submit" class="btn btn--secondary btn--sm" disabled>Save notes</button></div></form>`;
}

function wireTicketNotes(root, ticket) {
  const notesForm = root.querySelector('[data-ticket-notes]');
  if (!notesForm) return;
  const ta = notesForm.querySelector('#tk-notes');
  const help = notesForm.querySelector('#tk-notes-help');
  const saveBtn = notesForm.querySelector('[type=submit]');
  const ref = docRef('support_tickets', ticket.id, 'internal', 'notes');
  let savedText = '';
  fb.getDoc(ref).then(
    (snap) => {
      if (!ta.isConnected) return;
      savedText = snap.exists() ? snap.data().text || '' : '';
      // One-time carry-over of legacy ticket.internalNotes (stripped from the ticket doc on save).
      const legacy = !savedText && ticket.internalNotes;
      ta.value = legacy ? ticket.internalNotes : savedText;
      help.textContent = legacy ? 'Carried over from the old ticket field — saving stores it as a staff-only note.' : 'Up to 4,000 characters.';
      ta.disabled = false;
      saveBtn.disabled = false;
      notesForm.removeAttribute('aria-busy');
    },
    (err) => {
      console.warn('[staff] ticket notes read', err?.code || err);
      if (!ta.isConnected) return;
      help.textContent = 'Couldn’t load internal notes.';
      notesForm.removeAttribute('aria-busy');
    },
  );
  notesForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = ta.value.trim().slice(0, 4000);
    if (text === savedText) {
      toast('No changes to save.', { type: 'info', timeout: 2500 });
      return;
    }
    setBusy(saveBtn, true);
    try {
      await fb.setDoc(ref, { text, updatedAt: fb.serverTimestamp(), updatedBy: session.uid }, { merge: true });
      savedText = text;
      if (ticket.internalNotes !== undefined && allowed('support.handle')) {
        // The legacy field sits on the requester-readable ticket doc; rules allow support.handle to delete it.
        try {
          await fb.updateDoc(docRef('support_tickets', ticket.id), { internalNotes: fb.deleteField(), updatedAt: fb.serverTimestamp() });
          delete ticket.internalNotes;
        } catch (stripErr) {
          console.warn('[staff] legacy internalNotes strip', stripErr?.code || stripErr);
        }
      }
      help.textContent = 'Up to 4,000 characters.';
      toast('Internal notes saved.', { type: 'success' });
    } catch (err) {
      toastError(err);
    } finally {
      setBusy(saveBtn, false);
    }
  });
}

async function openTicketThread(ticketId, onChange, alive) {
  let ticket;
  try {
    const snap = await fb.getDoc(docRef('support_tickets', ticketId));
    if (!snap.exists()) return toast('That ticket no longer exists.', { type: 'warning' });
    ticket = { id: snap.id, ...snap.data({ serverTimestamps: 'estimate' }) };
  } catch (err) {
    return toastError(err);
  }
  if (alive && !alive()) return;
  const staffList = await loadStaff();
  const canHandle = allowed('support.handle');
  const canNote = canHandle || (allowed('compliance.review') && ticket.category === 'compliance');
  const dlg = openSheet({
    title: ticket.subject || 'Support ticket',
    label: `${ticket.category || 'support'} · ${ticket.requesterEmail || ''}`,
    wide: true,
    body: `<div class="cluster cluster--sm">${statusBadge(ticket.status)}<span class="text-xs text-muted">Opened ${esc(formatDateTime(ticket.createdAt))} by ${esc(ticket.requesterEmail || shortId(ticket.requesterId))} (${esc(ticket.requesterRole || 'user')})</span>${ticket.jobId ? `<a class="text-xs" href="#moderation/${encodeURIComponent(ticket.jobId)}">Job ${esc(shortId(ticket.jobId))}</a>` : ''}</div>
      <div class="thread" data-thread aria-live="polite"><div class="thread__msg"><p class="text-xs text-muted">${esc(ticket.requesterEmail || 'Requester')}</p><p class="pre-line">${esc(ticket.body || '')}</p></div><div data-msgs>${loadingHtml('Loading messages…')}</div></div>
      ${canHandle ? `<form class="form" data-reply><div class="field"><label class="field__label" for="reply">Reply to requester</label><textarea class="textarea" id="reply" name="body" maxlength="5000" rows="3" required></textarea></div>
        <div class="form-actions"><button type="submit" class="btn btn--primary btn--sm">${icon('i-message')}Send reply</button><label class="check"><input type="checkbox" name="resolve" /><span class="check__text">Mark resolved after sending</span></label></div></form>
      <form class="card card--sunken form" data-ticket-meta><h3 class="h4">Ticket</h3><div class="form-grid">
        <div class="field"><label class="field__label" for="tk-status">Status</label><select class="select select--sm" id="tk-status" name="status">${[['open', 'Open'], ['pending', 'Pending (waiting on requester)'], ['resolved', 'Resolved']].map(([s, l]) => `<option value="${s}" ${ticket.status === s ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></div>
        <div class="field"><label class="field__label" for="tk-pri">Priority</label><select class="select select--sm" id="tk-pri" name="priority">${[['low', 'Low'], ['normal', 'Normal'], ['high', 'High']].map(([s, l]) => `<option value="${s}" ${(ticket.priority || 'normal') === s ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></div>
        <div class="field field--full"><label class="field__label" for="tk-asg">Assignee</label><select class="select select--sm" id="tk-asg" name="assigneeId"><option value="">Unassigned</option>${staffList.filter((s) => s.active !== false).map((s) => `<option value="${esc(s.uid || s.id)}" ${ticket.assigneeId === (s.uid || s.id) ? 'selected' : ''}>${esc(s.name || s.email)}${(s.uid || s.id) === session.uid ? ' (me)' : ''}</option>`).join('')}</select></div>
        <div class="form-actions"><button type="submit" class="btn btn--secondary btn--sm">Save ticket</button></div></div></form>` : '<p class="text-sm text-muted">Read-only: your title can view compliance tickets but not reply.</p>'}
      ${canNote ? ticketNotesHtml() : ''}`,
  });
  if (canNote) wireTicketNotes(dlg.body, ticket);
  const msgsEl = dlg.body.querySelector('[data-msgs]');
  const loadMsgs = () => section(msgsEl, 'messages', async (el) => {
    const msgs = await getDocs(col('support_tickets', ticket.id, 'messages'), fb.orderBy('createdAt', 'asc'), fb.limit(200));
    el.innerHTML = msgs.map((msg) => `<div class="thread__msg${msg.senderRole === 'staff' ? ' thread__msg--mine' : ''}"><p class="text-xs text-muted">${esc(msg.senderRole === 'staff' ? staffName(msg.senderId) || 'Leta' : ticket.requesterEmail || 'Requester')} · ${esc(formatDateTime(msg.createdAt))}</p><p class="pre-line">${esc(msg.body || '')}</p></div>`).join('') || '';
  });
  if (canHandle) loadMsgs();
  else msgsEl.innerHTML = '';

  const meta = dlg.body.querySelector('[data-ticket-meta]');
  const saveMeta = async (patch) => {
    // Rules: support.handle may change only status, priority, assigneeId, assigneeName, updatedAt.
    await fb.updateDoc(docRef('support_tickets', ticket.id), { ...patch, updatedAt: fb.serverTimestamp() });
    Object.assign(ticket, patch);
    onChange?.();
  };
  meta?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = meta.querySelector('[type=submit]');
    const fd = new FormData(meta);
    const assigneeId = String(fd.get('assigneeId') || '') || null;
    const s = staffList.find((x) => (x.uid || x.id) === assigneeId);
    setBusy(btn, true);
    try {
      await saveMeta({ status: String(fd.get('status')), priority: String(fd.get('priority')), assigneeId, assigneeName: s ? s.name || s.email : null });
      toast('Ticket saved.', { type: 'success' });
    } catch (err) {
      toastError(err);
    } finally {
      setBusy(btn, false);
    }
  });
  const reply = dlg.body.querySelector('[data-reply]');
  reply?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = reply.body.value.trim();
    if (!body) return reply.body.focus();
    const btn = reply.querySelector('[type=submit]');
    setBusy(btn, true);
    try {
      await fb.addDoc(col('support_tickets', ticket.id, 'messages'), { senderId: session.uid, senderRole: 'staff', body: body.slice(0, 5000), createdAt: fb.serverTimestamp() });
      const nextStatus = reply.resolve.checked ? 'resolved' : 'pending';
      const patch = { status: nextStatus };
      if (!ticket.assigneeId) {
        patch.assigneeId = session.uid;
        patch.assigneeName = session.profile?.displayName || session.user.displayName || session.user.email;
      }
      await saveMeta(patch);
      if (meta) meta.status.value = nextStatus;
      reply.reset();
      toast(nextStatus === 'resolved' ? 'Reply sent and ticket resolved.' : 'Reply sent.', { type: 'success' });
      loadMsgs();
    } catch (err) {
      toastError(err);
    } finally {
      setBusy(btn, false);
    }
  });
  dlg.onClose(() => {
    if (window.location.hash.startsWith('#support/')) history.replaceState(null, '', '#support');
  });
}

/* ================================================================== sources & ingest */

const CONNECTOR_FIELDS = {
  greenhouse: [['boards', 'list', 'Board tokens (one per line)'], ['titleFilter', 'text', 'Title filter (regex)'], ['minIntervalMinutes', 'number', 'Min interval (minutes)']],
  lever: [['companies', 'list', 'Company slugs (one per line)'], ['titleFilter', 'text', 'Title filter (regex)'], ['minIntervalMinutes', 'number', 'Min interval (minutes)']],
  rss: [['feeds', 'feeds', 'Feeds — one per line: URL | name'], ['minIntervalMinutes', 'number', 'Min interval (minutes)']],
  sam: [['naics', 'list', 'NAICS codes (one per line)'], ['lookbackDays', 'number', 'Lookback (days)'], ['dailyRequestBudget', 'number', 'Daily request budget']],
  adzuna: [['queries', 'list', 'Search queries (one per line)'], ['locations', 'list', 'Locations (one per line)'], ['minIntervalMinutes', 'number', 'Min interval (minutes)']],
};

/** Mirrors the aggregator's SECRET_FIELDS: never write keys or *Env pointers to Firestore. */
const SECRET_KEY = /^(apiKey|appId|appKey)$|Env$/;

function modeBadge(mode) {
  const tone = { auto_ingest: 'success', deep_link: 'info', launchpad_only: 'warning' }[mode] || 'neutral';
  const label = { auto_ingest: 'Auto-ingest', deep_link: 'Deep link', launchpad_only: 'Launchpad only' }[mode] || mode || '—';
  return `<span class="badge badge--${tone}">${esc(label)}</span>`;
}

async function sources({ view, m, alive }) {
  view.innerHTML = `${headerHtml(m)}
    <section class="stack stack--sm" aria-labelledby="src-reg"><h3 class="h4" id="src-reg">Registry &amp; health</h3><div data-registry></div></section>
    <section class="stack stack--sm mt-8" aria-labelledby="src-runs"><h3 class="h4" id="src-runs">Recent ingest runs</h3><div data-runs></div></section>
    <section class="stack stack--sm mt-8" aria-labelledby="src-cfg"><div class="cluster cluster--between"><h3 class="h4" id="src-cfg">Aggregator settings <span class="text-xs text-muted">config/aggregator</span></h3></div>
      <p class="text-sm text-soft">Overrides per connector. Leave a field blank to fall back to environment variables and registry defaults. API keys are never stored here.</p><div data-config></div></section>`;
  let health = {};
  await section(view.querySelector('[data-registry]'), 'registry', async (el) => {
    try {
      const rows = await getDocs(col('sources_health'), fb.limit(200));
      health = Object.fromEntries(rows.map((h) => [h.sourceId || h.id, h]));
    } catch (err) {
      console.warn('[ops] sources_health', err);
    }
    if (!alive()) return;
    el.innerHTML = tableHtml(
      [{ label: 'Source' }, { label: 'Mode' }, { label: 'Automated access' }, { label: 'Verified' }, { label: 'Health' }, { label: 'Last run' }, { label: 'Active jobs', num: true }],
      SOURCES.map((s) => {
        const h = health[s.id];
        const verifiedAt = toDate(s.lastVerified);
        const stale = !verifiedAt || Date.now() - verifiedAt.getTime() > 180 * 864e5;
        return `<tr><th scope="row" data-label="Source"><span class="fw-600">${esc(s.name)}</span><div class="cluster cluster--sm"><span class="badge" data-category="${esc(s.category)}">${esc(SOURCE_CATEGORIES[s.category]?.label || s.category)}</span>${s.connector ? `<span class="text-xs text-muted ops-code">${esc(s.connector.type)}</span>` : ''}</div>${s.access?.tosNotes ? `<div class="text-xs text-muted">${esc(truncate(s.access.tosNotes, 120))}</div>` : ''}</th>
          ${td('Mode', modeBadge(s.access?.integrationMode))}
          ${td('Automated access', esc(String(s.access?.tosAutomatedAccess || '—').replace(/_/g, ' ')))}
          ${td('Verified', `<span style="white-space:nowrap">${esc(s.lastVerified || '—')}</span>${stale ? `<div><span class="badge badge--warning" title="Platform facts and terms are re-checked every 180 days">${verifiedAt ? 'Stale — re-verify' : 'Never verified'}</span></div>` : ''}`)}
          ${td('Health', s.connector ? `${healthBadge(h)}${h?.lastError ? `<div class="text-xs text-danger">${esc(truncate(h.lastError, 100))}</div>` : ''}${h?.skipReason ? `<div class="text-xs text-muted">${esc(truncate(h.skipReason, 100))}</div>` : ''}` : '<span class="text-muted text-xs">n/a</span>')}
          ${td('Last run', h ? when(h.lastRunAt) : '—')}
          ${td('Active jobs', esc(String(h?.activeJobs ?? '—')), ' class="num"')}</tr>`;
      }),
      { empty: 'Registry is empty.', caption: 'Source registry' },
    );
  });
  section(view.querySelector('[data-runs]'), 'ingest runs', async (el) => {
    const runs = await getDocs(col('ingest_runs'), fb.orderBy('startedAt', 'desc'), fb.limit(15));
    if (!alive()) return;
    const tone = { ok: 'success', partial: 'warning', failed: 'danger', idle: 'neutral' };
    el.innerHTML = tableHtml(
      [{ label: 'Run' }, { label: 'Status' }, { label: 'Started' }, { label: 'Duration', num: true }, { label: 'Fetched', num: true }, { label: 'Created', num: true }, { label: 'Updated', num: true }, { label: 'Closed', num: true }],
      runs.map((r) => `<tr><th scope="row" data-label="Run"><span class="ops-code">${esc(shortId(r.runId || r.id))}</span><div class="text-xs text-muted">${esc(r.trigger || '')}${r.dryRun ? ' · dry run' : ''}</div></th>
        ${td('Status', `<span class="badge badge--${tone[r.status] || 'neutral'}">${esc(r.status || '—')}</span>`)}${td('Started', when(r.startedAt))}
        ${td('Duration', esc(r.durationMs != null ? `${Math.round(r.durationMs / 100) / 10}s` : '—'), ' class="num"')}
        ${['fetched', 'created', 'updated', 'closed'].map((k) => td(k[0].toUpperCase() + k.slice(1), esc(String(r.totals?.[k] ?? 0)), ' class="num"')).join('')}</tr>`),
      { empty: 'No ingest runs recorded yet.', caption: 'Ingest runs' },
    );
  });
  section(view.querySelector('[data-config]'), 'aggregator settings', async (el) => {
    const snap = await fb.getDoc(docRef('config', 'aggregator'));
    if (!alive()) return;
    const cfg = snap.exists() ? snap.data() : {};
    const editable = SOURCES.filter((s) => s.connector && CONNECTOR_FIELDS[s.connector.type]);
    const fieldHtml = (s, [key, kind, label]) => {
      const cur = cfg.sources?.[s.id]?.[key];
      const def = s.connector?.[key];
      const id = `cfg-${s.id}-${key}`;
      let value = '';
      if (kind === 'list') value = Array.isArray(cur) ? cur.join('\n') : '';
      else if (kind === 'feeds') value = Array.isArray(cur) ? cur.map((f) => (typeof f === 'string' ? f : [f.url, f.name].filter(Boolean).join(' | '))).join('\n') : '';
      else value = cur ?? '';
      const placeholder = Array.isArray(def) ? def.join(', ') : def ?? '';
      const control = kind === 'number'
        ? `<input class="input input--sm" id="${id}" type="number" min="0" data-cfg="${esc(s.id)}" data-key="${esc(key)}" data-kind="${kind}" value="${esc(value)}" placeholder="${esc(placeholder)}" />`
        : kind === 'text'
          ? `<input class="input input--sm input--mono" id="${id}" data-cfg="${esc(s.id)}" data-key="${esc(key)}" data-kind="${kind}" value="${esc(value)}" placeholder="${esc(placeholder)}" />`
          : `<textarea class="textarea input--mono" id="${id}" rows="3" data-cfg="${esc(s.id)}" data-key="${esc(key)}" data-kind="${kind}" placeholder="${esc(truncate(String(placeholder), 80))}">${esc(value)}</textarea>`;
      return `<div class="field"><label class="field__label" for="${id}">${esc(label)}</label>${control}</div>`;
    };
    el.innerHTML = `<form class="stack" data-config-form>
      ${editable.map((s) => `<fieldset class="fieldset"><legend>${esc(s.name)} <span class="text-xs text-muted ops-code">${esc(s.id)}</span></legend>
        <label class="switch"><input type="checkbox" role="switch" class="switch__input" data-cfg="${esc(s.id)}" data-key="enabled" data-kind="bool" ${cfg.sources?.[s.id]?.enabled === false ? '' : 'checked'} /><span class="switch__track" aria-hidden="true"></span>Enabled</label>
        <div class="form-grid">${CONNECTOR_FIELDS[s.connector.type].map((f) => fieldHtml(s, f)).join('')}</div></fieldset>`).join('')}
      <p class="field__error" data-cfg-error role="alert"></p>
      <div class="form-actions"><button type="submit" class="btn btn--primary">Save settings</button>${cfg.updatedAt ? `<span class="text-xs text-muted">Last saved ${esc(relativeTime(cfg.updatedAt))}${cfg.updatedBy ? ` by ${esc(staffName(cfg.updatedBy))}` : ''}</span>` : ''}</div>
    </form>`;
    const form = el.querySelector('[data-config-form]');
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!allowed('sources.manage')) return;
      const errBox = form.querySelector('[data-cfg-error]');
      errBox.classList.remove('is-visible');
      // Start from what's stored minus the fields this form manages (and anything secret-looking),
      // so settings the editor doesn't expose — and sources it doesn't list — survive a save.
      const next = {};
      for (const [sid, block] of Object.entries(cfg.sources || {})) {
        if (!block || typeof block !== 'object') continue;
        const managed = new Set(['enabled', ...((CONNECTOR_FIELDS[getSource(sid)?.connector?.type] || []).map(([k]) => k))]);
        next[sid] = Object.fromEntries(Object.entries(block).filter(([k]) => !managed.has(k) && !SECRET_KEY.test(k)));
      }
      const problems = [];
      for (const input of $$('[data-cfg]', form)) {
        const sid = input.dataset.cfg;
        const key = input.dataset.key;
        const kind = input.dataset.kind;
        next[sid] = next[sid] || {};
        if (kind === 'bool') next[sid][key] = input.checked;
        else if (kind === 'number') {
          const v = input.value.trim();
          if (v !== '') {
            const n = Number(v);
            if (!Number.isFinite(n) || n < 0) problems.push(`${sid}.${key} must be a positive number`);
            else next[sid][key] = n;
          }
        } else if (kind === 'text') {
          const v = input.value.trim();
          if (v) {
            try {
              new RegExp(v); // eslint-disable-line no-new
              next[sid][key] = v.slice(0, 500);
            } catch {
              problems.push(`${sid}.${key} is not a valid regular expression`);
            }
          }
        } else if (kind === 'list') {
          const list = input.value.split(/[\n,]/).map((x) => x.trim()).filter(Boolean).slice(0, 200);
          if (list.length) next[sid][key] = list;
        } else if (kind === 'feeds') {
          const feeds = [];
          const prior = Array.isArray(cfg.sources?.[sid]?.feeds) ? cfg.sources[sid].feeds.filter((f) => f && typeof f === 'object') : [];
          for (const line of input.value.split('\n').map((x) => x.trim()).filter(Boolean)) {
            const [url, name] = line.split('|').map((x) => x.trim());
            const clean = safeUrl(url);
            if (!clean) {
              problems.push(`Feed URL is not valid: ${truncate(url, 60)}`);
              continue;
            }
            // Keep per-feed extras (kind, titleFilter) that this one-line format can't show.
            const old = prior.find((f) => f.url === clean) || {};
            const feed = { ...old, url: clean };
            if (name) feed.name = name.slice(0, 120);
            else delete feed.name;
            feeds.push(feed);
          }
          if (feeds.length) next[sid][key] = feeds.slice(0, 100);
        }
      }
      if (problems.length) {
        errBox.textContent = problems.join(' · ');
        errBox.classList.add('is-visible');
        return;
      }
      const btn = form.querySelector('[type=submit]');
      setBusy(btn, true);
      try {
        // mergeFields replaces the whole `sources` map (a plain merge would deep-merge and never
        // drop a cleared field), so blanks really fall back to env/registry defaults.
        await fb.setDoc(docRef('config', 'aggregator'), { sources: next, updatedAt: fb.serverTimestamp(), updatedBy: session.uid }, { mergeFields: ['sources', 'updatedAt', 'updatedBy'] });
        cfg.sources = next;
        toast('Aggregator settings saved. They apply on the next ingest run.', { type: 'success' });
      } catch (err) {
        errBox.textContent = friendlyError(err);
        errBox.classList.add('is-visible');
      } finally {
        setBusy(btn, false);
      }
    });
  });
}

/* ================================================================== billing */

async function billing({ view, m, alive }) {
  const stripe = safeUrl(APP_CONFIG.stripeDashboardUrl);
  view.innerHTML = `${headerHtml(m, stripe ? `<a class="btn btn--secondary btn--sm" ${externalLinkAttrs(stripe)}>Stripe dashboard ${icon('i-external')}</a>` : '')}
    ${allowed('billing.manage') ? `<div class="callout callout--info">${icon('i-info')}<div class="callout__body"><p>Refunds, credits and plan changes are issued in the Stripe dashboard; the webhook updates entitlements here automatically.</p></div></div>` : ''}
    <div class="ops-grid mt-4" data-stats></div>
    <div class="toolbar mt-4"><input class="input input--sm" type="search" id="bl-q" placeholder="Search user id, plan, customer…" aria-label="Search entitlements" style="flex:1 1 14rem;width:auto" /></div>
    <div class="mt-4" data-list></div>`;
  const list = view.querySelector('[data-list]');
  let ents = [];
  let q = '';
  const planName = (p) => ({ pro: 'Tech Pro', business: 'Business', bid_desk: 'Bid Desk', free: 'Free' }[p] || p || 'Free');
  const live = (e) => ['active', 'trialing'].includes(e.status) && (!e.currentPeriodEnd || toDate(e.currentPeriodEnd) > new Date());
  const render = () => {
    const rows = ents.filter((e) => !q || [e.id, e.plan, e.status, e.stripeCustomerId].join(' ').toLowerCase().includes(q));
    list.innerHTML = tableHtml(
      [{ label: 'User' }, { label: 'Plan' }, { label: 'Status' }, { label: 'Renews / ends' }, { label: 'Add-ons' }, { label: 'Verified' }, { label: 'Stripe' }],
      rows.map((e) => {
        const addOns = (e.addOns || []).filter((a) => !a.until || toDate(a.until) > new Date());
        const cust = e.stripeCustomerId && stripe ? `<a ${externalLinkAttrs(`${stripe.replace(/\/$/, '')}/customers/${encodeURIComponent(e.stripeCustomerId)}`)} class="ops-code">${esc(shortId(e.stripeCustomerId))}</a>` : '<span class="text-muted">—</span>';
        return `<tr><th scope="row" data-label="User"><span class="ops-code" title="${esc(e.id)}">${esc(shortId(e.id))}</span></th>
          ${td('Plan', `<span class="fw-600">${esc(planName(e.plan))}</span>`)}
          ${td('Status', e.plan && e.plan !== 'free' ? `<span class="badge badge--${live(e) ? 'success' : 'neutral'}">${esc(e.status || 'unknown')}</span>` : '<span class="text-muted">—</span>')}
          ${td('Renews / ends', e.currentPeriodEnd ? esc(formatDate(e.currentPeriodEnd, { month: 'short', day: 'numeric', year: 'numeric' })) : '—')}
          ${td('Add-ons', addOns.length ? addOns.map((a) => `<span class="badge badge--accent">${esc(a.plan)}${a.until ? ` → ${esc(formatDate(a.until))}` : ''}</span>`).join(' ') : '<span class="text-muted">—</span>')}
          ${td('Verified', e.verified ? '<span class="badge badge--success">Verified</span>' : e.verifiedReview?.status ? `<span class="badge badge--warning">${esc(e.verifiedReview.status)}</span>` : '<span class="text-muted">—</span>')}
          ${td('Stripe', cust)}</tr>`;
      }),
      { empty: 'No paid entitlements yet.', caption: 'Entitlements' },
    );
  };
  view.querySelector('#bl-q').addEventListener('input', debounce((e) => {
    q = e.target.value.trim().toLowerCase();
    render();
  }, 150));
  await section(list, 'entitlements', async () => {
    ents = await getDocs(col('entitlements'), fb.limit(500));
    if (!alive()) return;
    const count = (pred) => ents.filter(pred).length;
    const stats = [
      ['Tech Pro', count((e) => e.plan === 'pro' && live(e)), `$${PLANS.tech_pro_monthly.price}/mo · $${PLANS.tech_pro_yearly.price}/yr`],
      ['Business', count((e) => e.plan === 'business' && live(e)), `$${PLANS.client_business_monthly.price}/mo`],
      ['Bid Desk', count((e) => e.plan === 'bid_desk' && live(e)), `$${PLANS.bid_desk_monthly.price}/mo`],
      ['Active boosts', ents.reduce((n, e) => n + (e.addOns || []).filter((a) => a.plan === 'boost' && (!a.until || toDate(a.until) > new Date())).length, 0), `$${PLANS.client_boost.price} each`],
      ['Verified reviews paid', count((e) => e.verifiedReview?.status === 'paid'), `$${PLANS.verified_badge.price} each`],
    ];
    view.querySelector('[data-stats]').innerHTML = stats.map(([label, n, meta]) => `<div class="stat card"><p class="stat__label">${esc(label)}</p><p class="stat__value">${esc(String(n))}</p><p class="stat__meta">${esc(meta)}</p></div>`).join('');
    ents.sort((a, b) => (toDate(b.updatedAt)?.getTime() || 0) - (toDate(a.updatedAt)?.getTime() || 0));
    render();
  });
}

/* ================================================================== compliance */

function tosFlags(s) {
  const flags = [];
  const mode = s.access?.integrationMode;
  if (mode === 'auto_ingest' && s.access?.tosAutomatedAccess && s.access.tosAutomatedAccess !== 'permitted_via_api') flags.push('Auto-ingest without an explicit API permission');
  if (mode === 'auto_ingest' && s.access?.listingsVisibility === 'login_required') flags.push('Auto-ingest of a login-walled source');
  const verified = toDate(s.lastVerified);
  if (!verified) flags.push('Never verified');
  else if (Date.now() - verified.getTime() > 180 * 864e5) flags.push('Terms not re-verified in 6+ months');
  if (mode === 'auto_ingest' && !s.access?.tosUrl) flags.push('Auto-ingest with no terms URL recorded');
  return flags;
}

async function compliance({ view, m, alive }) {
  const canSupport = allowed('support.handle');
  const flagged = SOURCES.map((s) => ({ s, flags: tosFlags(s) }));
  flagged.sort((a, b) => b.flags.length - a.flags.length || Number(b.s.access?.integrationMode === 'auto_ingest') - Number(a.s.access?.integrationMode === 'auto_ingest') || String(a.s.name).localeCompare(String(b.s.name)));
  const nFlagged = flagged.filter((x) => x.flags.length).length;
  let onlyFlagged = nFlagged > 0;
  view.innerHTML = `${headerHtml(m)}
    <section class="stack stack--sm" aria-labelledby="cp-tk"><h3 class="h4" id="cp-tk">Compliance tickets</h3><div data-tickets></div></section>
    <section class="stack stack--sm mt-8" aria-labelledby="cp-tos"><div class="cluster cluster--between"><h3 class="h4" id="cp-tos">Source terms review</h3>
        <div class="chip-group" role="group" aria-label="Show"><button type="button" class="chip chip--sm" data-only="1" aria-pressed="${onlyFlagged}">Needs review (${nFlagged})</button><button type="button" class="chip chip--sm" data-only="0" aria-pressed="${!onlyFlagged}">All sources (${flagged.length})</button></div></div>
      <p class="text-sm text-soft">Leta only auto-ingests official APIs/feeds whose terms allow it; login-walled platforms stay launchpad-only and are never scraped.</p><div data-tos></div></section>`;
  const tos = view.querySelector('[data-tos]');
  const renderTos = () => {
    tos.innerHTML = tableHtml(
      [{ label: 'Source' }, { label: 'Mode' }, { label: 'Listings' }, { label: 'Automated access' }, { label: 'Terms' }, { label: 'Verified' }, { label: 'Review' }],
      flagged.filter((x) => !onlyFlagged || x.flags.length).map(({ s, flags }) => `<tr><th scope="row" data-label="Source"><span class="fw-600">${esc(s.name)}</span>${s.access?.tosNotes ? `<div class="text-xs text-muted">${esc(truncate(s.access.tosNotes, 140))}</div>` : ''}</th>
        ${td('Mode', modeBadge(s.access?.integrationMode))}
        ${td('Listings', esc(String(s.access?.listingsVisibility || '—').replace(/_/g, ' ')))}
        ${td('Automated access', esc(String(s.access?.tosAutomatedAccess || '—').replace(/_/g, ' ')))}
        ${td('Terms', safeUrl(s.access?.tosUrl) ? `<a ${externalLinkAttrs(s.access.tosUrl)}>Terms ${icon('i-external', 'icon--sm')}</a>` : '<span class="text-muted">—</span>')}
        ${td('Verified', `<span style="white-space:nowrap">${esc(s.lastVerified || '—')}</span>`)}
        ${td('Review', flags.length ? `<span class="ops-flags">${flags.map((f) => `<span class="badge badge--warning ops-flag">${esc(f)}</span>`).join('')}</span>` : '<span class="badge badge--success">OK</span>')}</tr>`),
      { empty: onlyFlagged ? 'Nothing needs review — every source’s terms are current.' : 'Registry is empty.', caption: 'Source terms' },
    );
  };
  view.querySelector('[aria-labelledby="cp-tos"] .chip-group').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-only]');
    if (!chip) return;
    onlyFlagged = chip.dataset.only === '1';
    $$('[data-only]', view).forEach((c) => c.setAttribute('aria-pressed', String(c === chip)));
    renderTos();
  });
  renderTos();
  await section(view.querySelector('[data-tickets]'), 'compliance tickets', async (el) => {
    // Rules: compliance.review staff may only list tickets filtered to category == 'compliance'.
    const tickets = await getDocs(col('support_tickets'), fb.where('category', '==', 'compliance'), fb.orderBy('updatedAt', 'desc'), fb.limit(100));
    if (!alive()) return;
    el.innerHTML = tableHtml(
      [{ label: 'Subject' }, { label: 'From' }, { label: 'Status' }, { label: 'Updated' }],
      tickets.map((t) => `<tr><th scope="row" data-label="Subject">${canSupport ? `<a href="#support/${encodeURIComponent(t.id)}" class="fw-600">${esc(t.subject || '(no subject)')}</a>` : `<button type="button" class="btn btn--link" style="padding:0;text-align:left" data-ct="${esc(t.id)}">${esc(t.subject || '(no subject)')}</button>`}<div class="text-xs text-muted">${esc(truncate(t.body || '', 120))}</div></th>
        ${td('From', esc(t.requesterEmail || shortId(t.requesterId)))}${td('Status', statusBadge(t.status))}${td('Updated', when(t.updatedAt || t.createdAt))}</tr>`),
      { empty: 'No compliance tickets (takedown requests, disputes) right now.', caption: 'Compliance tickets' },
    );
    el.addEventListener('click', (e) => {
      const b = e.target.closest('[data-ct]');
      const t = b && tickets.find((x) => x.id === b.dataset.ct);
      if (!t) return;
      const canNote = allowed('compliance.review') && t.category === 'compliance';
      const dlg = openSheet({ title: t.subject || 'Compliance ticket', label: t.requesterEmail || 'Compliance', wide: true, body: `${kvHtml([['Status', statusBadge(t.status)], ['Opened', esc(formatDateTime(t.createdAt))], ['Requester', esc(t.requesterEmail || t.requesterId || '')], ['Job', t.jobId ? `<span class="ops-code">${esc(t.jobId)}</span>` : '—']])}<p class="pre-line text-sm">${esc(t.body || '')}</p><p class="text-xs text-muted">Replies are handled in the support inbox by staff with support access.</p>${canNote ? ticketNotesHtml() : ''}` });
      if (canNote) wireTicketNotes(dlg.body, t);
    });
  });
}

/* ================================================================== staff & titles */

async function staffModule({ view, m, alive }) {
  const assignable = Object.keys(STAFF_TITLES).filter((t) => canAssignTitle(claims, t));
  view.innerHTML = `${headerHtml(m, `<button type="button" class="btn btn--primary btn--sm" data-invite ${assignable.length ? '' : 'disabled'}>${icon('i-plus')}Invite staff</button>`)}
    <div data-list></div>
    <details class="accordion__item mt-6"><summary class="accordion__summary">Titles and what they can do</summary><div class="accordion__body">
      ${tableHtml([{ label: 'Title' }, { label: 'Permissions' }], Object.entries(STAFF_TITLES).map(([id, t]) => `<tr><th scope="row" data-label="Title"><span class="fw-600">${esc(t.label)}</span><div class="text-xs text-muted">${esc(t.description)}</div></th>${td('Permissions', t.perms.map((p) => `<span class="badge badge--neutral" title="${esc(PERMISSIONS[p] || p)}">${esc(p)}</span>`).join(' '))}</tr>`))}
    </div></details>`;
  const list = view.querySelector('[data-list]');
  let members = [];
  const render = () => {
    list.innerHTML = tableHtml(
      [{ label: 'Name' }, { label: 'Title' }, { label: 'Status' }, { label: 'Invited by' }, { label: 'Since' }, { label: 'Actions' }],
      members.map((s) => {
        const uid = s.uid || s.id;
        const self = uid === session.uid;
        const manageable = !self && canAssignTitle(claims, s.title);
        const titleCell = manageable && s.active !== false
          ? `<label class="visually-hidden" for="t-${esc(uid)}">Title for ${esc(s.name || s.email)}</label><select class="select select--sm" id="t-${esc(uid)}" data-title-for="${esc(uid)}" style="width:auto">${assignable.map((t) => `<option value="${t}" ${s.title === t ? 'selected' : ''}>${esc(STAFF_TITLES[t].label)}</option>`).join('')}</select>`
          : esc(STAFF_TITLES[s.title]?.label || s.title || '—');
        return `<tr><th scope="row" data-label="Name"><span class="fw-600">${esc(s.name || '—')}${self ? ' <span class="badge badge--accent">You</span>' : ''}</span><div class="text-xs text-muted">${esc(s.email || '')}</div></th>
          ${td('Title', titleCell)}${td('Status', s.active === false ? statusBadge('inactive') : statusBadge('active'))}
          ${td('Invited by', esc(s.invitedBy ? staffName(s.invitedBy) : '—'))}${td('Since', when(s.createdAt))}
          ${td('Actions', manageable ? `<button type="button" class="btn btn--sm ${s.active === false ? 'btn--secondary' : 'btn--ghost'}" data-toggle-active="${esc(uid)}">${s.active === false ? 'Reactivate' : 'Deactivate'}</button>` : `<span class="text-xs text-muted">${self ? 'Ask another founder' : '—'}</span>`)}</tr>`;
      }),
      { empty: 'No staff records yet.', caption: 'Staff' },
    );
  };
  const load = () => section(list, 'staff', async () => {
    members = (await loadStaff(true)).slice().sort((a, b) => Number(b.active !== false) - Number(a.active !== false) || String(a.name || a.email).localeCompare(String(b.name || b.email)));
    if (alive()) render();
  });
  list.addEventListener('change', async (e) => {
    const sel = e.target.closest('[data-title-for]');
    if (!sel || !allowed('staff.manage')) return;
    const member = members.find((x) => (x.uid || x.id) === sel.dataset.titleFor);
    const title = sel.value;
    if (!(await confirmDialog({ title: `Change ${member.name || member.email}’s title?`, message: `New title: ${STAFF_TITLES[title].label}. Their access changes the next time they sign in (current sessions are signed out).`, confirmLabel: 'Change title' }))) {
      sel.value = member.title;
      return;
    }
    sel.disabled = true;
    try {
      const res = await fb.callable('staffUpdate')({ uid: member.uid || member.id, title });
      member.title = res.title;
      toast('Title updated.', { type: 'success' });
    } catch (err) {
      sel.value = member.title;
      toastError(err);
    } finally {
      sel.disabled = false;
      render();
    }
  });
  list.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-toggle-active]');
    if (!btn || !allowed('staff.manage')) return;
    const member = members.find((x) => (x.uid || x.id) === btn.dataset.toggleActive);
    const activate = member.active === false;
    if (!(await confirmDialog({ title: `${activate ? 'Reactivate' : 'Deactivate'} ${member.name || member.email}?`, message: activate ? 'They regain the access of their current title.' : 'They’re signed out everywhere and lose console access immediately.', confirmLabel: activate ? 'Reactivate' : 'Deactivate', danger: !activate }))) return;
    setBusy(btn, true);
    try {
      const res = await fb.callable('staffUpdate')({ uid: member.uid || member.id, active: activate });
      member.active = res.active;
      toast(activate ? 'Access restored.' : 'Access deactivated.', { type: 'success' });
      render();
    } catch (err) {
      toastError(err);
      setBusy(btn, false);
    }
  });
  view.querySelector('[data-invite]').addEventListener('click', () => openInvite(assignable, load));
  await load();
}

function openInvite(assignable, onDone) {
  const dlg = openModal({
    title: 'Invite a staff member',
    body: `<form class="form" data-invite-form novalidate>
      <div class="field"><label class="field__label" for="iv-name">Full name</label><input class="input" id="iv-name" name="name" required maxlength="120" autocomplete="off" autofocus /></div>
      <div class="field"><label class="field__label" for="iv-email">Work email</label><input class="input" id="iv-email" name="email" type="email" required maxlength="200" autocomplete="off" /><p class="field__help">Staff accounts are separate from client and technician accounts — use a company address.</p></div>
      <div class="field"><label class="field__label" for="iv-title">Title</label><select class="select" id="iv-title" name="title">${assignable.map((t) => `<option value="${t}">${esc(STAFF_TITLES[t].label)}</option>`).join('')}</select><p class="field__help" data-title-desc></p></div>
      <p class="field__error" data-iv-error role="alert"></p>
    </form>`,
    foot: '<button type="button" class="btn btn--ghost" data-close>Cancel</button><button type="button" class="btn btn--primary" data-send>Send invite</button>',
  });
  const form = dlg.body.querySelector('form');
  const desc = form.querySelector('[data-title-desc]');
  const updateDesc = () => {
    const t = STAFF_TITLES[form.title.value];
    desc.textContent = t ? `${t.description} (${t.perms.length} permissions)` : '';
  };
  form.title.addEventListener('change', updateDesc);
  updateDesc();
  const send = dlg.foot.querySelector('[data-send]');
  const submit = async () => {
    const name = form.name.value.trim();
    const email = form.email.value.trim().toLowerCase();
    const title = form.title.value;
    const err = form.querySelector('[data-iv-error]');
    err.classList.remove('is-visible');
    if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      err.textContent = 'Enter a name and a valid email address.';
      err.classList.add('is-visible');
      return;
    }
    if (!canAssignTitle(claims, title)) {
      err.textContent = 'You can only grant titles with permissions you already have.';
      err.classList.add('is-visible');
      return;
    }
    setBusy(send, true);
    try {
      const res = await fb.callable('staffInvite')({ email, name, title });
      let mailed = true;
      try {
        await fb.sendPasswordResetEmail(fb.auth, email);
      } catch (mailErr) {
        mailed = false;
        console.warn('[ops] password email failed', mailErr);
      }
      dlg.close();
      toast(mailed ? `Invite sent — ${name} will get an email to set their password.` : `${name} was added, but the password email failed. Ask them to use “Forgot password” on the sign-in page.`, { type: mailed ? 'success' : 'warning', timeout: 9000 });
      // created:false means an Auth account Leta didn't create already used this email. staffInvite
      // reset its password, unlinked other sign-in providers and signed it out everywhere before
      // granting staff access, so the invitee must set a password from the email.
      if (res && res.created === false) toast('An existing login already used that email. It was secured (password reset, other sign-in methods removed, signed out everywhere) before staff access was granted.', { type: 'info', timeout: 9000 });
      onDone?.();
    } catch (e2) {
      err.textContent = friendlyError(e2);
      err.classList.add('is-visible');
      setBusy(send, false);
    }
  };
  send.addEventListener('click', submit);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    submit();
  });
}

/* ================================================================== audit log */

async function audit({ view, m, alive }) {
  let rows = [];
  let q = '';
  let max = 100;
  await loadStaff();
  view.innerHTML = `${headerHtml(m)}
    <div class="toolbar"><input class="input input--sm" type="search" id="au-q" placeholder="Filter by action, actor, target…" aria-label="Filter audit log" style="flex:1 1 14rem;width:auto" />
      <label class="visually-hidden" for="au-max">Entries</label><select class="select select--sm" id="au-max" style="width:auto"><option value="100">Last 100</option><option value="250">Last 250</option><option value="500">Last 500</option></select></div>
    <div class="mt-4" data-list></div>`;
  const list = view.querySelector('[data-list]');
  const render = () => {
    const shown = rows.filter((r) => !q || [r.action, r.target, r.actorTitle, staffName(r.actorId), JSON.stringify(r.details || {})].join(' ').toLowerCase().includes(q));
    list.innerHTML = tableHtml(
      [{ label: 'When' }, { label: 'Actor' }, { label: 'Action' }, { label: 'Target' }, { label: 'Details' }],
      shown.map((r) => `<tr>${td('When', `<span title="${esc(formatDateTime(r.at))}">${esc(formatDateTime(r.at))}</span>`)}
        ${td('Actor', `${esc(staffName(r.actorId) || 'system')}<div class="text-xs text-muted">${esc(STAFF_TITLES[r.actorTitle]?.label || r.actorTitle || '')}</div>`)}
        ${td('Action', `<span class="ops-code">${esc(r.action || '')}</span>`)}
        ${td('Target', `<span class="ops-code">${esc(truncate(String(r.target ?? ''), 48))}</span>`)}
        ${td('Details', r.details ? `<span class="ops-code">${esc(truncate(JSON.stringify(r.details), 220))}</span>` : '—')}</tr>`),
      { empty: q ? 'No entries match.' : 'The audit log is empty.', caption: 'Audit log' },
    );
  };
  const load = () => section(list, 'audit log', async () => {
    rows = await getDocs(col('audit_log'), fb.orderBy('at', 'desc'), fb.limit(max));
    if (alive()) render();
  });
  view.querySelector('#au-q').addEventListener('input', debounce((e) => {
    q = e.target.value.trim().toLowerCase();
    render();
  }, 150));
  view.querySelector('#au-max').addEventListener('change', (e) => {
    max = Number(e.target.value) || 100;
    load();
  });
  await load();
}

/* ================================================================== boot */

const MODULES = { overview, moderation, publish, dispatch, applications, techs, clients, support, sources, billing, compliance, staff: staffModule, audit };

async function boot() {
  wireRoot();
  try {
    fb = await getFirebase();
  } catch {
    fb = null; // session reports available:false and the gate explains it
  }
  onSession(handleSession);
}

boot();
