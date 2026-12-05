/**
 * Session: who is signed in, their role/claims, profile and plan entitlements.
 *
 *   import { onSession, portalUrlFor, safeNext, signOutUser } from '/assets/js/session.js';
 *   onSession(({ user, claims, role, profile, entitlements }) => { ... });
 *
 * Firebase is loaded lazily (getFirebase) so public pages keep working if the SDK CDN is
 * blocked or the project is not configured yet — the session then simply reports "signed out"
 * with `available: false`.
 */
import { isStaff, permsFromClaims, SELF_SERVE_ROLES } from './core/index.js';

let fbPromise = null;
/** Lazy Firebase module (see firebase.js). Rejects if the SDK can't load. */
export function getFirebase() {
  if (!fbPromise) {
    fbPromise = import('./firebase.js');
    fbPromise.catch(() => {
      fbPromise = null; // allow a retry later
    });
  }
  return fbPromise;
}

const AWAIT_CLAIMS_KEY = 'leta:awaitClaims';
const LEGACY_ROLES = ['admin', 'employee', 'support'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const SIGNED_OUT = Object.freeze({
  user: null,
  uid: null,
  claims: {},
  role: null,
  perms: [],
  isStaff: false,
  profile: null,
  entitlements: null,
  emailVerified: false,
  available: true,
});

let current = null;
const listeners = new Set();
let readyResolve;
/** Resolves with the first session snapshot. */
export const sessionReady = new Promise((resolve) => {
  readyResolve = resolve;
});

function emit(next) {
  current = next;
  readyResolve(next);
  for (const cb of [...listeners]) {
    try {
      cb(next);
    } catch (err) {
      console.error('[session] listener failed', err);
    }
  }
}

/** Subscribe to session changes. Called immediately (async) with the current session. Returns unsubscribe. */
export function onSession(cb) {
  listeners.add(cb);
  if (current) queueMicrotask(() => listeners.has(cb) && cb(current));
  start();
  return () => listeners.delete(cb);
}

export function currentSession() {
  return current;
}

/** Call right before creating an account so the next page load waits for role claims. */
export function expectClaims() {
  try {
    sessionStorage.setItem(AWAIT_CLAIMS_KEY, String(Date.now()));
  } catch {
    /* private mode */
  }
}

/**
 * Force-refresh the ID token until `claims.role` appears (Cloud Function syncs it after
 * users/{uid} is written). Returns the claims (possibly without a role on timeout).
 */
export async function waitForClaims(user, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  let result = await user.getIdTokenResult(true);
  while (!result.claims.role && Date.now() < deadline) {
    await sleep(1000);
    result = await user.getIdTokenResult(true);
  }
  if (result.claims.role) {
    try {
      sessionStorage.removeItem(AWAIT_CLAIMS_KEY);
    } catch {
      /* ignore */
    }
  }
  return result.claims;
}

function resolveRole(claims, profile) {
  if (isStaff(claims)) return 'staff';
  if (claims.role === 'staff_inactive') return 'staff_inactive';
  // Legacy 'admin' / 'employee' / 'support' claims grant nothing (they were self-assignable).
  if (claims.role && !LEGACY_ROLES.includes(claims.role)) return claims.role;
  // Claims not synced yet (or functions not deployed): trust the self-serve role on the
  // profile for UI routing only. Rules/functions still enforce the real claim server-side.
  if (profile?.role && SELF_SERVE_ROLES.includes(profile.role)) return profile.role;
  return null;
}

function build(user, claims, profile, entitlements) {
  return {
    user,
    uid: user.uid,
    claims,
    role: resolveRole(claims, profile),
    perms: permsFromClaims(claims),
    isStaff: isStaff(claims),
    profile,
    entitlements,
    emailVerified: Boolean(user.emailVerified),
    available: true,
  };
}

let started = false;
let docUnsubs = [];
let generation = 0;

function stopDocListeners() {
  docUnsubs.forEach((u) => u());
  docUnsubs = [];
}

async function start() {
  if (started) return;
  started = true;
  let fb;
  try {
    fb = await getFirebase();
  } catch (err) {
    console.warn('[session] Firebase unavailable — continuing signed out.', err);
    emit({ ...SIGNED_OUT, available: false });
    return;
  }
  fb.onAuthStateChanged(fb.auth, (user) => handleUser(fb, user));
}

async function handleUser(fb, user) {
  const gen = ++generation;
  stopDocListeners();
  if (!user) {
    emit({ ...SIGNED_OUT });
    return;
  }

  let claims = {};
  try {
    claims = (await user.getIdTokenResult()).claims || {};
    let awaiting = false;
    try {
      awaiting = Boolean(sessionStorage.getItem(AWAIT_CLAIMS_KEY));
    } catch {
      /* ignore */
    }
    const created = new Date(user.metadata?.creationTime || 0).getTime();
    const isNew = Date.now() - created < 10 * 60 * 1000;
    if (!claims.role && (awaiting || isNew)) claims = await waitForClaims(user, 10000);
  } catch (err) {
    console.warn('[session] could not read token claims', err);
  }
  if (gen !== generation) return;

  let profile = null;
  let entitlements = null;
  let profileLoaded = false;
  let entLoaded = false;
  const push = () => {
    if (gen !== generation || !profileLoaded || !entLoaded) return;
    emit(build(user, claims, profile, entitlements));
  };

  const watch = (path, set, markLoaded) => {
    try {
      const unsub = fb.onSnapshot(
        fb.doc(fb.db, ...path),
        (snap) => {
          set(snap.exists() ? { id: snap.id, ...snap.data({ serverTimestamps: 'estimate' }) } : null);
          markLoaded();
          push();
        },
        (err) => {
          // permission-denied / rules not deployed → treat as missing
          if (err?.code !== 'permission-denied') console.warn(`[session] ${path.join('/')}`, err);
          set(null);
          markLoaded();
          push();
        },
      );
      docUnsubs.push(unsub);
    } catch (err) {
      console.warn('[session] snapshot failed', err);
      set(null);
      markLoaded();
      push();
    }
  };
  watch(['users', user.uid], (v) => { profile = v; }, () => { profileLoaded = true; });
  watch(['entitlements', user.uid], (v) => { entitlements = v; }, () => { entLoaded = true; });

  // Never block the UI forever on a slow/offline Firestore.
  setTimeout(() => {
    if (gen !== generation) return;
    if (!profileLoaded || !entLoaded) {
      profileLoaded = true;
      entLoaded = true;
      push();
    }
  }, 6000);
}

/** Re-read claims + profile (e.g. right after signup wrote users/{uid}). */
export async function refreshSession({ waitForRole = false } = {}) {
  const fb = await getFirebase();
  const user = fb.auth.currentUser;
  if (!user) return emit({ ...SIGNED_OUT });
  if (waitForRole) await waitForClaims(user, 10000);
  else await user.getIdTokenResult(true);
  await handleUser(fb, user);
  return current;
}

/** Wait for a session matching `predicate` (e.g. role resolved), or time out with the latest. */
export function waitForSession(predicate, timeoutMs = 12000) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (s) => {
      if (done) return;
      done = true;
      unsub();
      clearTimeout(timer);
      resolve(s);
    };
    const unsub = onSession((s) => {
      if (predicate(s)) finish(s);
    });
    const timer = setTimeout(() => finish(current), timeoutMs);
  });
}

/** Where each role lands after signing in. */
export function portalUrlFor(role) {
  switch (role) {
    case 'field_tech':
      return '/app/tech/';
    case 'customer':
      return '/app/client/';
    case 'staff':
    case 'staff_inactive': // the console explains that access is inactive
      return '/staff/';
    default:
      return '/jobs.html';
  }
}

export function portalLabelFor(role) {
  if (role === 'staff' || role === 'staff_inactive') return 'Leta Ops';
  if (role === 'customer') return 'Client portal';
  if (role === 'field_tech') return 'My portal';
  return 'My account';
}

/**
 * Only same-origin relative paths are accepted as post-login destinations (prevents open
 * redirects via ?next=https://evil.example or //evil.example). Returns null when unsafe.
 */
export function safeNext(param, fallback = null) {
  if (typeof param !== 'string') return fallback;
  const value = param.trim();
  if (!value || value.length > 512) return fallback;
  if (!value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return fallback;
  if (/[\u0000-\u001f\u007f]/.test(value)) return fallback;
  try {
    const url = new URL(value, window.location.origin);
    if (url.origin !== window.location.origin) return fallback;
    if (url.pathname.startsWith('/auth/')) return fallback; // avoid sign-in loops
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return fallback;
  }
}

/** /auth/<page>.html?next=<current page> */
export function authUrl(page = 'signin', next = null, extra = {}) {
  const sp = new URLSearchParams();
  const target = next ?? `${window.location.pathname}${window.location.search}${window.location.hash}`;
  const safe = safeNext(target);
  if (safe) sp.set('next', safe);
  for (const [k, v] of Object.entries(extra)) if (v != null && v !== '') sp.set(k, v);
  const qs = sp.toString();
  return `/auth/${page}.html${qs ? `?${qs}` : ''}`;
}

export async function signOutUser({ redirect = '/' } = {}) {
  try {
    const fb = await getFirebase();
    await fb.signOut(fb.auth);
  } finally {
    if (redirect) window.location.assign(redirect);
  }
}

function isStripeUrl(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && (u.hostname === 'stripe.com' || u.hostname.endsWith('.stripe.com'));
  } catch {
    return false;
  }
}

/**
 * Start Stripe Checkout via the `createCheckoutSession` callable and redirect.
 * Throws the HttpsError on failure (callers show friendlyError(err); `failed-precondition`
 * means Stripe isn't configured yet → "Payments are coming soon").
 */
export async function startCheckout(planId, { jobId } = {}) {
  const fb = await getFirebase();
  const result = await fb.callable('createCheckoutSession')(jobId ? { planId, jobId } : { planId });
  if (!result?.url || !isStripeUrl(result.url)) throw Object.assign(new Error('Checkout is unavailable right now.'), { code: 'functions/unavailable' });
  window.location.assign(result.url);
}

export async function openBillingPortal() {
  const fb = await getFirebase();
  const result = await fb.callable('createBillingPortalSession')({});
  if (!result?.url || !isStripeUrl(result.url)) throw Object.assign(new Error('Billing portal is unavailable right now.'), { code: 'functions/unavailable' });
  window.location.assign(result.url);
}
