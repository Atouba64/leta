/**
 * Header auth slot. Loaded on every page by the footer partial.
 *
 * Signed out → keeps the default "Sign in / Get started" (sign-in link gains ?next=<this page>).
 * Signed in  → "My portal" + an account menu (portal links, sign out).
 */
import { escapeHtml as esc } from './core/index.js';
import { authUrl, onSession, portalLabelFor, portalUrlFor, signOutUser } from './session.js';

const SPRITE = '/assets/img/icons.svg';
const icon = (name) => `<svg class="icon" aria-hidden="true" focusable="false"><use href="${SPRITE}#${name}"></use></svg>`;

function initialsOf(user, profile) {
  const name = profile?.displayName || user.displayName || user.email || '?';
  const parts = String(name).replace(/@.*/, '').split(/[\s._-]+/).filter(Boolean);
  return ((parts[0]?.[0] || '?') + (parts[1]?.[0] || '')).toUpperCase();
}

let menuSeq = 0;

function renderSignedIn(slot, session) {
  const { user, profile, role } = session;
  const id = `account-menu-${(menuSeq += 1)}`;
  const portal = portalUrlFor(role);
  const name = profile?.displayName || user.displayName || '';
  const extraLinks = role === 'field_tech'
    ? [['/app/tech/#saved', 'Saved jobs', 'i-bookmark'], ['/app/tech/#tracker', 'Tracker', 'i-list'], ['/app/tech/#billing', 'Plan & billing', 'i-receipt']]
    : role === 'customer'
      ? [['/app/client/#post', 'Post a job', 'i-plus'], ['/app/client/#jobs', 'My jobs', 'i-briefcase'], ['/app/client/#billing', 'Plan & billing', 'i-receipt']]
      : [];
  slot.innerHTML = `
    <a class="btn btn--ghost btn--sm" href="${esc(portal)}">${esc(portalLabelFor(role))}</a>
    <div class="account-menu" data-account-menu style="position:relative">
      <button type="button" class="btn btn--ghost btn--icon" aria-haspopup="menu" aria-expanded="false" aria-controls="${id}" aria-label="Account menu">
        <span class="avatar avatar--sm" aria-hidden="true">${esc(initialsOf(user, profile))}</span>
      </button>
      <div class="card card--pad-sm" id="${id}" role="menu" aria-label="Account" hidden
        style="position:absolute;right:0;top:calc(100% + .5rem);min-width:15rem;z-index:var(--z-header);box-shadow:var(--shadow-lg);gap:var(--space-1)">
        <div class="stack stack--xs" style="padding:var(--space-2) var(--space-3)" role="none">
          ${name ? `<strong class="text-sm" role="none">${esc(name)}</strong>` : ''}
          <span class="text-xs text-muted truncate" role="none">${esc(user.email || '')}</span>
        </div>
        <hr class="divider" role="separator" />
        <a class="drawer__link" role="menuitem" href="${esc(portal)}">${icon('i-home')}${esc(portalLabelFor(role))}</a>
        ${extraLinks.map(([href, label, ic]) => `<a class="drawer__link" role="menuitem" href="${href}">${icon(ic)}${esc(label)}</a>`).join('')}
        <hr class="divider" role="separator" />
        <button type="button" class="drawer__link" role="menuitem" data-sign-out style="width:100%;border:0;background:none;text-align:left;cursor:pointer">${icon('i-log-in')}Sign out</button>
      </div>
    </div>`;

  const wrap = slot.querySelector('[data-account-menu]');
  const btn = wrap.querySelector('[aria-haspopup]');
  const menu = wrap.querySelector('[role="menu"]');
  const items = () => [...menu.querySelectorAll('[role="menuitem"]')];
  const setOpen = (open, focusFirst = false) => {
    menu.hidden = !open;
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open && focusFirst) items()[0]?.focus();
  };
  btn.addEventListener('click', () => setOpen(menu.hidden, false));
  btn.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      setOpen(true, true);
    }
  });
  menu.addEventListener('keydown', (e) => {
    const list = items();
    const i = list.indexOf(document.activeElement);
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      list[(i + 1) % list.length]?.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      list[(i - 1 + list.length) % list.length]?.focus();
    } else if (e.key === 'Home') {
      e.preventDefault();
      list[0]?.focus();
    } else if (e.key === 'End') {
      e.preventDefault();
      list[list.length - 1]?.focus();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setOpen(false);
      btn.focus();
    } else if (e.key === 'Tab') {
      setOpen(false);
    }
  });
  document.addEventListener('click', (e) => {
    if (!wrap.contains(e.target)) setOpen(false);
  });
  menu.querySelector('[data-sign-out]').addEventListener('click', () => signOutUser({ redirect: '/' }));
}

function init() {
  if (window.__letaAuthNav) return;
  window.__letaAuthNav = true;
  const slots = [...document.querySelectorAll('[data-nav-auth]')];
  if (!slots.length) return;
  const defaults = new Map(slots.map((s) => [s, s.innerHTML]));

  onSession((session) => {
    for (const slot of slots) {
      if (session.user) {
        renderSignedIn(slot, session);
      } else {
        slot.innerHTML = defaults.get(slot);
        const path = window.location.pathname;
        if (path !== '/' && path !== '/index.html' && !path.startsWith('/auth/')) {
          const signIn = slot.querySelector('a[href^="/auth/signin"]');
          if (signIn) signIn.href = authUrl('signin');
        }
      }
    }
  });
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
else init();
