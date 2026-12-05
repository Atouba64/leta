/**
 * Shared UI helpers for Leta app pages (vanilla, design-system markup from leta.css).
 *
 *   toast(), openSheet(), openModal(), confirmDialog(), initTabs()
 *   relativeTime(), formatDate(), formatMoney(), friendlyError()
 *   jobCardHtml(), emptyHtml(), skeletonCards(), icon()
 *
 * Every third-party string is escaped here; callers pass raw values.
 */
import {
  APPLY_MODES,
  escapeHtml,
  formatLocation,
  formatPay,
  getSource,
  JOB_KIND_LABELS,
  safeUrl,
  skillLabel,
} from './core/index.js';

export const esc = escapeHtml;
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const ICON_SPRITE = '/assets/img/icons.svg';
export function icon(name, cls = '') {
  return `<svg class="icon${cls ? ` ${cls}` : ''}" aria-hidden="true" focusable="false"><use href="${ICON_SPRITE}#${name}"></use></svg>`;
}

export function debounce(fn, ms = 200) {
  let t;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

export const prefersReducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/* ---------------------------------------------------------------- dates & numbers */

/** Date from Firestore Timestamp | ISO string | millis | Date. */
export function toDate(v) {
  if (!v) return null;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v;
  if (typeof v.toDate === 'function') return v.toDate();
  if (typeof v === 'object' && typeof v.seconds === 'number') return new Date(v.seconds * 1000);
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

const RTF = typeof Intl !== 'undefined' && Intl.RelativeTimeFormat ? new Intl.RelativeTimeFormat('en', { numeric: 'auto' }) : null;
const UNITS = [
  ['year', 365 * 24 * 3600],
  ['month', 30 * 24 * 3600],
  ['week', 7 * 24 * 3600],
  ['day', 24 * 3600],
  ['hour', 3600],
  ['minute', 60],
];

/** "3 hours ago", "in 2 days", "just now". */
export function relativeTime(v, now = Date.now()) {
  const d = toDate(v);
  if (!d) return '';
  const diff = (d.getTime() - now) / 1000;
  const abs = Math.abs(diff);
  if (abs < 45) return 'just now';
  for (const [unit, secs] of UNITS) {
    if (abs >= secs || unit === 'minute') {
      const n = Math.round(diff / secs);
      return RTF ? RTF.format(n, unit) : `${Math.abs(n)} ${unit}${Math.abs(n) === 1 ? '' : 's'} ${n < 0 ? 'ago' : 'from now'}`;
    }
  }
  return '';
}

/** Compact relative label for cards: "3h", "2d", "Dec 4". */
export function shortAge(v, now = Date.now()) {
  const d = toDate(v);
  if (!d) return '';
  const mins = Math.max(0, Math.round((now - d.getTime()) / 60000));
  if (mins < 60) return `${Math.max(1, mins)}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 14) return `${days}d ago`;
  return formatDate(d);
}

export function formatDate(v, opts = { month: 'short', day: 'numeric', year: undefined }) {
  const d = toDate(v);
  if (!d) return '';
  const o = { ...opts };
  if (o.year === undefined && d.getFullYear() !== new Date().getFullYear()) o.year = 'numeric';
  return d.toLocaleDateString('en-US', o);
}

export function formatDateTime(v) {
  const d = toDate(v);
  if (!d) return '';
  return d.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

/** yyyy-mm-dd for <input type=date>. */
export function isoDay(v) {
  const d = toDate(v);
  if (!d) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const USD = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const USD0 = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
export function formatMoney(n, { cents = true } = {}) {
  if (n == null || !Number.isFinite(Number(n))) return '—';
  return (cents ? USD : USD0).format(Number(n));
}

export function pluralize(n, one, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}

/* ---------------------------------------------------------------- errors */

const AUTH_MESSAGES = {
  'auth/invalid-credential': 'Email or password is incorrect.',
  'auth/invalid-login-credentials': 'Email or password is incorrect.',
  'auth/wrong-password': 'Email or password is incorrect.',
  'auth/user-not-found': 'No account uses that email. Check it or create an account.',
  'auth/email-already-in-use': 'An account already exists for this email. Sign in instead, or reset your password.',
  'auth/weak-password': 'Choose a stronger password — at least 8 characters.',
  'auth/invalid-email': 'That email address doesn’t look right.',
  'auth/missing-email': 'Enter your email address.',
  'auth/missing-password': 'Enter your password.',
  'auth/too-many-requests': 'Too many attempts. Wait a minute and try again, or reset your password.',
  'auth/network-request-failed': 'Can’t reach the sign-in service. Check your connection and try again.',
  'auth/user-disabled': 'This account has been disabled. Contact support if you think this is a mistake.',
  'auth/operation-not-allowed': 'This sign-in method isn’t enabled yet.',
  'auth/popup-closed-by-user': 'The sign-in window was closed before finishing.',
  'auth/popup-blocked': 'Your browser blocked the sign-in window. Allow pop-ups and try again.',
  'auth/requires-recent-login': 'Please sign in again to continue.',
  'auth/expired-action-code': 'This link has expired. Request a new one.',
  'auth/invalid-action-code': 'This link is invalid or was already used.',
  'auth/api-key-not-valid.-please-pass-a-valid-api-key.': 'Sign-in isn’t configured on this site yet.',
  // Email/Password provider not enabled in the Firebase project (or sign-ups disabled).
  'auth/configuration-not-found': 'Accounts aren’t switched on yet — we’re finishing setup. Please try again soon or contact support.',
  'auth/admin-restricted-operation': 'New sign-ups are paused right now. Please try again soon or contact support.',
  'auth/unauthorized-domain': 'Sign-in isn’t enabled on this web address yet.',
};

function cleanServerMessage(msg) {
  const m = String(msg || '').replace(/^Firebase(Error)?:\s*/i, '').replace(/\s*\((?:auth|functions|firestore)\/[a-z-]+\)\.?$/i, '').trim();
  if (!m || /^(internal|INTERNAL|not-found|NOT_FOUND)$/i.test(m)) return '';
  return m;
}

/**
 * Human message for Firebase Auth / Functions / Firestore errors.
 * @param {any} err
 * @param {{ context?: 'checkout'|'billing'|'generic' }} [opts]
 */
export function friendlyError(err, { context = 'generic' } = {}) {
  const code = String(err?.code || '').toLowerCase();
  if (AUTH_MESSAGES[code]) return AUTH_MESSAGES[code];
  const bare = code.replace(/^(functions|firestore)\//, '');
  const serverMsg = cleanServerMessage(err?.message);
  if ((context === 'checkout' || context === 'billing') && (bare === 'failed-precondition' || bare === 'not-found' || bare === 'internal' || bare === 'unimplemented')) {
    return context === 'checkout' ? 'Payments are coming soon — you haven’t been charged. We’ll let you know when upgrades open.' : 'Billing management isn’t available yet. Contact support for plan changes.';
  }
  switch (bare) {
    case 'unauthenticated':
      return 'Please sign in to continue.';
    case 'permission-denied':
      return serverMsg && !/missing or insufficient permissions/i.test(serverMsg) ? serverMsg : 'You don’t have permission to do that.';
    case 'invalid-argument':
    case 'failed-precondition':
    case 'already-exists':
    case 'resource-exhausted':
    case 'out-of-range':
      return serverMsg || (bare === 'resource-exhausted' ? 'You’ve reached your plan’s limit.' : 'That request couldn’t be completed.');
    case 'not-found':
      return serverMsg || 'That item no longer exists.';
    case 'unavailable':
    case 'deadline-exceeded':
      return 'Can’t reach Leta right now. Check your connection and try again.';
    case 'internal':
    case 'unimplemented':
      return 'This feature isn’t live yet, or our servers hit a snag. Please try again later.';
    case 'cancelled':
      return 'The request was cancelled.';
    default:
      if (code.startsWith('auth/')) return 'Sign-in failed. Please try again.';
      return serverMsg || 'Something went wrong. Please try again.';
  }
}

/* ---------------------------------------------------------------- toasts */

function toastRegion() {
  let region = document.querySelector('[data-toast-region]');
  if (!region) {
    region = document.createElement('div');
    region.className = 'toast-region';
    region.setAttribute('data-toast-region', '');
    region.setAttribute('aria-live', 'polite');
    region.setAttribute('aria-atomic', 'false');
    document.body.append(region);
  }
  return region;
}

/**
 * @param {string} message plain text
 * @param {{ type?: 'info'|'success'|'warning'|'danger', timeout?: number, action?: { label: string, onClick: () => void, href?: string } }} [opts]
 */
export function toast(message, { type = 'info', timeout = 5000, action } = {}) {
  const region = toastRegion();
  const el = document.createElement('div');
  el.className = `toast${type !== 'info' ? ` toast--${type}` : ''}`;
  el.setAttribute('role', type === 'danger' ? 'alert' : 'status');
  const body = document.createElement('div');
  body.className = 'toast__body';
  body.textContent = message;
  el.append(body);
  if (action?.label) {
    const a = document.createElement(action.href ? 'a' : 'button');
    a.className = 'btn btn--sm btn--link';
    a.textContent = action.label;
    if (action.href) a.href = action.href;
    else a.type = 'button';
    a.addEventListener('click', () => {
      action.onClick?.();
      dismiss();
    });
    body.append(' ', a);
  }
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'toast__close';
  close.setAttribute('aria-label', 'Dismiss notification');
  close.innerHTML = icon('i-x', 'icon--sm');
  close.addEventListener('click', () => dismiss());
  el.append(close);
  region.append(el);
  let timer = timeout ? setTimeout(() => dismiss(), timeout) : null;
  el.addEventListener('mouseenter', () => clearTimeout(timer));
  el.addEventListener('focusin', () => clearTimeout(timer));
  function dismiss() {
    clearTimeout(timer);
    if (!el.isConnected) return;
    el.classList.add('is-leaving');
    setTimeout(() => el.remove(), prefersReducedMotion() ? 0 : 220);
  }
  return dismiss;
}

export function toastError(err, opts) {
  console.warn(err);
  return toast(friendlyError(err, opts), { type: 'danger', timeout: 8000 });
}

/* ---------------------------------------------------------------- dialogs & sheets */

let dialogSeq = 0;

function setContent(target, content) {
  if (content == null) return;
  if (content instanceof Node) target.replaceChildren(content);
  else target.innerHTML = content;
}

function updateDialogLock() {
  document.documentElement.classList.toggle('has-dialog-open', Boolean(document.querySelector('dialog[open]')));
}

/**
 * Generic dialog builder (kind = 'sheet' | 'modal'). Content strings are trusted HTML —
 * escape third-party values before passing them.
 * @returns {{ el: HTMLDialogElement, body: HTMLElement, foot: HTMLElement, title: HTMLElement, close: () => void, setTitle: (t:string)=>void, onClose: (fn)=>void }}
 */
function openDialog(kind, { title = '', body = '', foot = '', wide = false, size = '', className = '', label = '', onClose } = {}) {
  const id = `dlg-${(dialogSeq += 1)}`;
  const dialog = document.createElement('dialog');
  dialog.className = `${kind}${wide ? ` ${kind}--wide` : ''}${size ? ` ${kind}--${size}` : ''}${className ? ` ${className}` : ''}`;
  dialog.setAttribute('aria-labelledby', `${id}-title`);
  const opener = document.activeElement;
  dialog.innerHTML = `
    <div class="${kind}__inner">
      <header class="${kind}__head">
        <div class="stack stack--xs">
          ${label ? `<p class="eyebrow">${esc(label)}</p>` : ''}
          <h2 class="${kind}__title" id="${id}-title"></h2>
        </div>
        <button type="button" class="btn btn--ghost btn--icon" data-close aria-label="Close">${icon('i-x')}</button>
      </header>
      <div class="${kind}__body" id="${id}-body"></div>
      <footer class="${kind}__foot" hidden></footer>
    </div>`;
  const titleEl = dialog.querySelector(`.${kind}__title`);
  const bodyEl = dialog.querySelector(`.${kind}__body`);
  const footEl = dialog.querySelector(`.${kind}__foot`);
  titleEl.textContent = title;
  setContent(bodyEl, body);
  if (foot) {
    setContent(footEl, foot);
    footEl.hidden = false;
  }
  const closers = onClose ? [onClose] : [];
  dialog.addEventListener('click', (e) => {
    if (e.target.closest('[data-close], [data-dialog-close]')) dialog.close();
    else if (e.target === dialog) dialog.close(); // backdrop click
  });
  dialog.addEventListener('close', () => {
    closers.forEach((fn) => {
      try {
        fn(dialog.returnValue);
      } catch (err) {
        console.error(err);
      }
    });
    setTimeout(() => {
      dialog.remove();
      updateDialogLock();
    }, prefersReducedMotion() ? 0 : 380);
    updateDialogLock();
    if (opener && opener.isConnected && typeof opener.focus === 'function') opener.focus({ preventScroll: true });
  });
  document.body.append(dialog);
  dialog.showModal();
  updateDialogLock();
  // Focus the first meaningful control (not the close button) for keyboard users.
  const first = bodyEl.querySelector('[autofocus], input:not([type=hidden]):not([disabled]), select, textarea, button:not([disabled]), a[href]');
  if (first && first.matches('[autofocus]')) {
    first.focus();
  } else {
    bodyEl.setAttribute('tabindex', '-1');
    bodyEl.focus({ preventScroll: true });
  }
  return {
    el: dialog,
    body: bodyEl,
    foot: footEl,
    title: titleEl,
    close: (value) => dialog.open && dialog.close(value),
    setTitle: (t) => {
      titleEl.textContent = t;
    },
    setFoot: (content) => {
      setContent(footEl, content);
      footEl.hidden = !content;
    },
    onClose: (fn) => closers.push(fn),
  };
}

export const openSheet = (opts) => openDialog('sheet', opts);
export const openModal = (opts) => openDialog('modal', opts);

/** Promise<boolean> confirmation dialog. */
export function confirmDialog({ title = 'Are you sure?', message = '', confirmLabel = 'Confirm', cancelLabel = 'Cancel', danger = false } = {}) {
  return new Promise((resolve) => {
    let result = false;
    const dlg = openModal({
      title,
      body: `<p>${esc(message)}</p>`,
      foot: `<button type="button" class="btn btn--secondary" data-close>${esc(cancelLabel)}</button>
             <button type="button" class="btn ${danger ? 'btn--danger' : 'btn--primary'}" data-confirm>${esc(confirmLabel)}</button>`,
      onClose: () => resolve(result),
    });
    dlg.foot.querySelector('[data-confirm]').addEventListener('click', () => {
      result = true;
      dlg.close();
    });
    dlg.foot.querySelector('[data-confirm]').focus();
  });
}

/* ---------------------------------------------------------------- tabs (ARIA) */

/**
 * Wire an ARIA tablist: root contains [role=tablist] > [role=tab][aria-controls] and panels.
 * Arrow keys / Home / End move between tabs (automatic activation).
 */
export function initTabs(root, { onChange } = {}) {
  const tabs = $$('[role="tab"]', root);
  const select = (tab, focus = false) => {
    for (const t of tabs) {
      const on = t === tab;
      t.setAttribute('aria-selected', on ? 'true' : 'false');
      t.tabIndex = on ? 0 : -1;
      const panel = document.getElementById(t.getAttribute('aria-controls'));
      if (panel) panel.hidden = !on;
    }
    if (focus) tab.focus();
    onChange?.(tab.dataset.tab || tab.id, tab);
  };
  tabs.forEach((tab, i) => {
    tab.addEventListener('click', () => select(tab));
    tab.addEventListener('keydown', (e) => {
      let next = null;
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = tabs[(i + 1) % tabs.length];
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = tabs[(i - 1 + tabs.length) % tabs.length];
      else if (e.key === 'Home') next = tabs[0];
      else if (e.key === 'End') next = tabs[tabs.length - 1];
      if (next) {
        e.preventDefault();
        select(next, true);
      }
    });
  });
  const initial = tabs.find((t) => t.getAttribute('aria-selected') === 'true') || tabs[0];
  if (initial) select(initial);
  return { select: (idOrTab) => select(typeof idOrTab === 'string' ? tabs.find((t) => t.dataset.tab === idOrTab || t.id === idOrTab) : idOrTab) };
}

/* ---------------------------------------------------------------- buttons, clipboard */

export function setBusy(btn, busy, busyLabel) {
  if (!btn) return;
  if (busy) {
    btn.setAttribute('aria-busy', 'true');
    btn.disabled = true;
    if (busyLabel) {
      btn.dataset.label = btn.textContent;
      btn.textContent = busyLabel;
    }
  } else {
    btn.removeAttribute('aria-busy');
    btn.disabled = false;
    if (btn.dataset.label) {
      btn.textContent = btn.dataset.label;
      delete btn.dataset.label;
    }
  }
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.append(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    ta.remove();
    return ok;
  }
}

/** Anchor attributes for a third-party link (validated URL or null). */
export function externalLinkAttrs(url) {
  const safe = safeUrl(url);
  return safe ? `href="${esc(safe)}" target="_blank" rel="noopener noreferrer nofollow"` : null;
}

/* ---------------------------------------------------------------- empty / loading */

export function emptyHtml({ iconName = 'i-inbox', title = 'Nothing here yet', text = '', actions = '' } = {}) {
  return `<div class="empty">
    <div class="empty__icon">${icon(iconName, 'icon--lg')}</div>
    <p class="empty__title">${esc(title)}</p>
    ${text ? `<p class="empty__text">${esc(text)}</p>` : ''}
    ${actions ? `<div class="empty__actions">${actions}</div>` : ''}
  </div>`;
}

export function skeletonCards(n = 3) {
  return Array.from({ length: n }, () => `<div class="card skeleton-card" aria-hidden="true">
      <span class="skeleton skeleton--text" style="--w:35%"></span>
      <span class="skeleton skeleton--title"></span>
      <span class="skeleton skeleton--text" style="--w:80%"></span>
      <span class="skeleton skeleton--text" style="--w:55%"></span>
    </div>`).join('');
}

export function loadingHtml(label = 'Loading…') {
  return `<div class="cluster" role="status"><span class="spinner" aria-hidden="true"></span><span class="text-soft">${esc(label)}</span></div>`;
}

/* ---------------------------------------------------------------- domain renderers */

export function sourceBadge(job) {
  const cat = job.sourceCategory || getSource(job.sourceId)?.category || 'other';
  return `<span class="badge" data-category="${esc(cat)}">${esc(job.sourceName || job.sourceId || 'Leta')}</span>`;
}

export const APPLY_MODE_LABELS = {
  [APPLY_MODES.LETA]: 'Apply in Leta',
  [APPLY_MODES.EXTERNAL_GUIDED]: 'Launchpad · guided',
  [APPLY_MODES.EXTERNAL_DIRECT]: 'Apply on source',
};

const JOB_STATUS_BADGE = {
  draft: ['neutral', 'Draft'],
  pending_review: ['warning', 'In review'],
  open: ['success', 'Open'],
  filled: ['info', 'Filled'],
  closed: ['neutral', 'Closed'],
  rejected: ['danger', 'Rejected'],
  submitted: ['info', 'Submitted'],
  shortlisted: ['accent', 'Shortlisted'],
  hired: ['success', 'Hired'],
  declined: ['neutral', 'Declined'],
  withdrawn: ['neutral', 'Withdrawn'],
  pending: ['warning', 'Pending'],
  resolved: ['success', 'Resolved'],
  approved: ['success', 'Approved'],
  needs_info: ['warning', 'Needs info'],
  new: ['info', 'New'],
  active: ['success', 'Active'],
  inactive: ['neutral', 'Inactive'],
};

export function statusBadge(status) {
  const [tone, label] = JOB_STATUS_BADGE[status] || ['neutral', String(status || 'Unknown').replace(/_/g, ' ')];
  return `<span class="badge badge--${tone}">${esc(label)}</span>`;
}

/**
 * Job card markup (article.card.job-card). Whole card opens `href` via a stretched link;
 * the save button sits above it.
 * @param {object} job normalized job
 * @param {{ href?: string, saved?: boolean, compact?: boolean, heading?: 'h2'|'h3'|'h4', showSave?: boolean, actions?: string, preview?: boolean }} [opts]
 */
export function jobCardHtml(job, { href, saved = false, compact = false, heading = 'h3', showSave = true, actions = '', preview = false } = {}) {
  const link = href ?? `/jobs.html#job=${encodeURIComponent(job.id)}`;
  const H = heading;
  const pay = formatPay(job.pay);
  const isBid = job.kind === 'bid';
  const meta = [
    `<li>${icon('i-pin')}<span>${esc(formatLocation(job.location))}</span></li>`,
    `<li>${icon('i-dollar')}<span class="job-card__pay">${esc(isBid && pay === 'Pay not listed' ? 'See solicitation' : pay)}</span></li>`,
  ];
  if (job.schedule?.estHours) meta.push(`<li>${icon('i-clock')}<span>~${esc(job.schedule.estHours)} hr</span></li>`);
  else if (job.schedule?.durationLabel) meta.push(`<li>${icon('i-clock')}<span>${esc(job.schedule.durationLabel)}</span></li>`);
  if (isBid && job.expiresAt) meta.push(`<li>${icon('i-calendar')}<span>Due ${esc(formatDate(job.expiresAt))}</span></li>`);
  const skills = (job.skills || []).slice(0, 4);
  const badges = [sourceBadge(job), `<span class="badge badge--neutral">${esc(JOB_KIND_LABELS[job.kind] || job.kind)}</span>`];
  if (job.sample) badges.push('<span class="badge badge--warning">Sample</span>');
  if (job.featured) badges.push(`<span class="badge badge--accent">${icon('i-star', 'icon--sm')}Featured</span>`);
  const saveBtn = showSave && !preview
    ? `<button type="button" class="btn btn--ghost btn--sm btn--icon" data-action="save" data-job-id="${esc(job.id)}" aria-pressed="${saved ? 'true' : 'false'}" aria-label="${saved ? 'Remove from saved jobs' : 'Save job'}: ${esc(job.title)}" title="${saved ? 'Saved' : 'Save'}">${icon('i-bookmark')}</button>`
    : '';
  const titleInner = preview ? esc(job.title || 'Untitled job') : `<a class="card__link" href="${esc(link)}" data-job-link data-job-id="${esc(job.id)}">${esc(job.title)}</a>`;
  const applyLabel = APPLY_MODE_LABELS[job.applyMode] || 'Apply';
  return `<article class="card ${preview ? '' : 'card--interactive '}job-card${compact ? ' job-card--compact' : ''}" data-category="${esc(job.sourceCategory || 'leta')}" data-job-id="${esc(job.id)}">
    <header class="job-card__head">
      <div class="job-card__source">${badges.join('')}</div>
      ${job.postedAt ? `<time class="job-card__time" datetime="${esc(job.postedAt)}">${esc(shortAge(job.postedAt))}</time>` : ''}
    </header>
    <${H} class="job-card__title">${titleInner}</${H}>
    ${job.poster?.name ? `<p class="job-card__org">${esc(job.poster.name)}</p>` : ''}
    <ul class="job-card__meta">${meta.join('')}</ul>
    ${!compact && skills.length ? `<ul class="job-card__skills" aria-label="Skills">${skills.map((s) => `<li class="chip chip--sm chip--static">${esc(skillLabel(s))}</li>`).join('')}</ul>` : ''}
    <footer class="job-card__foot">
      <span class="apply-mode" data-apply-mode="${esc(job.applyMode)}">${esc(applyLabel)}${job.applyMode !== APPLY_MODES.LETA ? `<span class="visually-hidden"> (${esc(job.sourceName || '')})</span>` : ''}</span>
      <div class="job-card__actions">${actions}${saveBtn}</div>
    </footer>
  </article>`;
}

/** Update every rendered save button for a job id. */
export function syncSaveButtons(root, savedIds) {
  for (const btn of $$('[data-action="save"][data-job-id]', root)) {
    const on = savedIds.has(btn.dataset.jobId);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    const label = btn.getAttribute('aria-label') || '';
    const title = label.includes(':') ? label.slice(label.indexOf(':') + 1).trim() : '';
    btn.setAttribute('aria-label', `${on ? 'Remove from saved jobs' : 'Save job'}${title ? `: ${title}` : ''}`);
    btn.title = on ? 'Saved' : 'Save';
  }
}

/** Initials for an avatar. */
export function initials(name = '') {
  const parts = String(name).trim().split(/\s+/).filter(Boolean);
  return (parts[0]?.[0] || '?').toUpperCase() + (parts[1]?.[0] || '').toUpperCase();
}

/* ---------------------------------------------------------------- app shell (portals / staff) */

/**
 * Render the design-system app shell into `root` (body-level container).
 * @param {HTMLElement} root
 * @param {{
 *   nav: { id: string, label: string, icon: string, section?: string }[],
 *   tabs?: string[],            // ids shown in the phone tab bar (max 5; default first 5)
 *   title?: string,
 *   label?: string,             // aria-label for the workspace nav, e.g. "Technician portal"
 *   brandHref?: string,
 *   sidebarFoot?: string,       // trusted HTML
 *   actions?: string,           // trusted HTML in the top bar
 *   className?: string,
 * }} opts
 * @returns {{ main: HTMLElement, setTitle(t:string):void, setActive(id:string):void, setBadge(id:string, n:number|string|null):void, actions: HTMLElement }}
 */
export function mountAppShell(root, { nav, tabs, title = '', label = 'Workspace', brandHref = '/', sidebarFoot = '', actions = '', className = '' }) {
  const tabIds = (tabs || nav.slice(0, 5).map((n) => n.id)).slice(0, 5);
  let lastSection = null;
  const navHtml = nav.map((n) => {
    const head = n.section && n.section !== lastSection ? `<li class="app-nav__section" role="presentation">${esc(n.section)}</li>` : '';
    lastSection = n.section || lastSection;
    return `${head}<li><a class="app-nav__link" href="#${esc(n.id)}" data-route="${esc(n.id)}">${icon(n.icon)}<span class="app-nav__label">${esc(n.label)}</span><span class="badge badge--accent app-nav__badge" data-badge="${esc(n.id)}" hidden></span></a></li>`;
  }).join('');
  const tabHtml = tabIds.map((id) => {
    const n = nav.find((x) => x.id === id);
    return n ? `<a class="app-tab" href="#${esc(n.id)}" data-route="${esc(n.id)}">${icon(n.icon)}${esc(n.short || n.label)}</a>` : '';
  }).join('');
  root.innerHTML = `
    <a class="skip-link" href="#main">Skip to content</a>
    <div class="app-shell${className ? ` ${className}` : ''}">
      <aside class="app-shell__sidebar" aria-label="${esc(label)}">
        <a class="brand app-shell__brand" href="${esc(brandHref)}" aria-label="Leta home"><span class="brand__mark" aria-hidden="true"></span><span class="brand__word" aria-hidden="true">Leta<span class="brand__dot">.</span></span></a>
        <nav aria-label="${esc(label)}"><ul class="app-nav">${navHtml}</ul></nav>
        <div class="app-shell__sidebar-foot">${sidebarFoot}</div>
      </aside>
      <header class="app-shell__topbar">
        <a class="brand hide-lg-up" href="${esc(brandHref)}" aria-label="Leta home" data-topbar-brand><span class="brand__mark" aria-hidden="true"></span></a>
        <h1 class="app-shell__title" data-shell-title>${esc(title)}</h1>
        <div class="app-shell__topbar-actions" data-shell-actions>${actions}</div>
      </header>
      <main class="app-shell__main" id="main" tabindex="-1"><div class="app-shell__content" data-shell-main></div></main>
      <nav class="app-shell__tabbar" aria-label="${esc(label)}">${tabHtml}</nav>
    </div>`;
  const titleEl = root.querySelector('[data-shell-title]');
  return {
    main: root.querySelector('[data-shell-main]'),
    actions: root.querySelector('[data-shell-actions]'),
    setTitle(t) {
      titleEl.textContent = t;
      document.title = `${t} · Leta`;
    },
    setActive(id) {
      for (const a of root.querySelectorAll('[data-route]')) {
        if (a.dataset.route === id) a.setAttribute('aria-current', 'page');
        else a.removeAttribute('aria-current');
      }
    },
    setBadge(id, n) {
      for (const b of root.querySelectorAll(`[data-badge="${CSS.escape(id)}"]`)) {
        b.textContent = n == null ? '' : String(n);
        b.hidden = n == null || n === 0 || n === '';
      }
    },
  };
}

/**
 * Minimal hash router: "#tracker" or "#tracker/abc123" → onRoute(route, param).
 * Unknown routes fall back to `fallback`. Returns { go(route), current() }.
 */
export function hashRouter(routes, fallback, onRoute) {
  const parse = () => {
    const raw = decodeURIComponent(window.location.hash.replace(/^#/, ''));
    const [route, ...rest] = raw.split('/');
    return routes.includes(route) ? { route, param: rest.join('/') || null } : { route: fallback, param: null };
  };
  const run = () => {
    // In-page anchors (e.g. the skip link's #main) are not routes — let the browser handle them.
    const raw = decodeURIComponent(window.location.hash.replace(/^#/, '')).split('/')[0];
    if (raw && !routes.includes(raw) && document.getElementById(raw)) return;
    const { route, param } = parse();
    onRoute(route, param);
  };
  window.addEventListener('hashchange', run);
  run();
  return {
    go(route, param) {
      const next = `#${route}${param ? `/${encodeURIComponent(param)}` : ''}`;
      if (window.location.hash === next) run();
      else window.location.hash = next;
    },
    current: parse,
  };
}

/** Full-page gate (signed-out / wrong role / loading) for app-shell pages. Trusted HTML for actions. */
export function gateHtml({ iconName = 'i-lock', title, text = '', actions = '' }) {
  return `<main class="container portal-gate" id="main">
    <div class="card card--pad-lg stack" style="max-width:32rem">
      <a class="brand" href="/" aria-label="Leta home"><span class="brand__mark" aria-hidden="true"></span><span class="brand__word" aria-hidden="true">Leta<span class="brand__dot">.</span></span></a>
      <span class="icon-tile">${icon(iconName)}</span>
      <h1 class="h3">${esc(title)}</h1>
      ${text ? `<p class="text-soft">${esc(text)}</p>` : ''}
      ${actions ? `<div class="cluster">${actions}</div>` : ''}
    </div>
  </main>`;
}

/** Account block for the sidebar foot: name/email + sign-out button (wire [data-sign-out]). */
export function accountFootHtml(session) {
  const name = session.profile?.displayName || session.user?.displayName || '';
  return `<div class="cluster cluster--sm" style="flex-wrap:nowrap;min-width:0">
      <span class="avatar avatar--sm" aria-hidden="true">${esc(initials(name || session.user?.email || '?'))}</span>
      <span class="stack stack--xs app-nav__label" style="min-width:0">${name ? `<strong class="text-sm truncate">${esc(name)}</strong>` : ''}<span class="text-xs text-muted truncate">${esc(session.user?.email || '')}</span></span>
    </div>
    <button type="button" class="app-nav__link" data-sign-out style="border:0;background:none;cursor:pointer;width:100%">${icon('i-log-in')}<span class="app-nav__label">Sign out</span></button>`;
}
