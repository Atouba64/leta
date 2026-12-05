/**
 * Auth pages: /auth/signin.html, signup.html, forgot-password.html, verify-email.html, index.html
 * (selected by <body data-auth="signin|signup|forgot|verify|index">).
 *
 * Query params (all optional):
 *   next=/same-origin/path   where to go afterwards (validated by safeNext — no open redirects)
 *   plan=<PLANS id>          start Stripe Checkout once signed in (pricing page CTAs)
 *   role=field_tech|customer preselect the signup role
 *   email=<address>          prefill (e.g. staff invite)
 */
import { APP_CONFIG } from '../app-config.js';
import { PLANS } from '../core/index.js';
import {
  expectClaims,
  getFirebase,
  onSession,
  portalUrlFor,
  refreshSession,
  safeNext,
  signOutUser,
  startCheckout,
} from '../session.js';
import { $, esc, friendlyError, icon, setBusy, toast } from '../ui.js';

const params = new URLSearchParams(window.location.search);
const next = safeNext(params.get('next'));
const plan = PLANS[params.get('plan')]?.stripePriceEnv ? params.get('plan') : null;
const page = document.body.dataset.auth;

function roleForPlan(planId) {
  const audience = PLANS[planId]?.audience;
  if (audience === 'technician') return 'field_tech';
  if (audience === 'client') return 'customer';
  return null; // 'business' (Bid Desk) fits either — let the user choose
}

function planLabel(planId) {
  const p = PLANS[planId];
  if (!p) return '';
  const per = p.interval === 'month' ? '/mo' : p.interval === 'year' ? '/yr' : '';
  return `${p.name} (${p.price ? `$${p.price}${per}` : 'free'})`;
}

/** Firebase rejects continue URLs on domains not in the authorized list — retry without one. */
async function withContinueUrl(send, url) {
  try {
    await send({ url });
  } catch (err) {
    if (/continue-uri|unauthorized-domain/.test(String(err?.code || ''))) await send(undefined);
    else throw err;
  }
}

/** Carry next/plan/role between auth pages. */
function carry(path, extra = {}) {
  const sp = new URLSearchParams();
  if (next) sp.set('next', next);
  if (plan) sp.set('plan', plan);
  for (const [k, v] of Object.entries(extra)) if (v) sp.set(k, v);
  const qs = sp.toString();
  return `${path}${qs ? `?${qs}` : ''}`;
}

function showError(form, message) {
  const box = form.querySelector('[data-auth-error]');
  box.innerHTML = `${icon('i-alert')}<div class="callout__body"><p>${esc(message)}</p></div>`;
  box.hidden = false;
  box.focus?.();
}

function clearError(form) {
  const box = form.querySelector('[data-auth-error]');
  if (box) box.hidden = true;
  for (const f of form.querySelectorAll('.field.is-invalid')) f.classList.remove('is-invalid');
  for (const c of form.querySelectorAll('[aria-invalid="true"]')) c.removeAttribute('aria-invalid');
}

function fieldError(input, message) {
  const field = input.closest('.field');
  field?.classList.add('is-invalid');
  input.setAttribute('aria-invalid', 'true');
  const err = field?.querySelector('.field__error');
  if (err) err.textContent = message;
  return false;
}

function setStatus(text) {
  const el = $('[data-auth-status]');
  if (!el) return;
  el.textContent = text || '';
  el.hidden = !text;
}

/**
 * After a successful sign-in/sign-up: plan → checkout, else next, else the role's portal.
 */
async function routeAfterAuth(session) {
  const dest = next || portalUrlFor(session?.role);
  if (plan) {
    setStatus('Opening secure checkout…');
    try {
      await startCheckout(plan);
      return; // redirected to Stripe
    } catch (err) {
      // Account is ready; checkout isn't (e.g. failed-precondition → "Payments are coming soon").
      setStatus('');
      showCheckoutProblem(friendlyError(err, { context: 'checkout' }), dest);
      return;
    }
  }
  window.location.assign(dest);
}

function showCheckoutProblem(message, dest) {
  const card = $('.auth-card');
  for (const el of card.querySelectorAll('form, [data-google-wrap], [data-plan-note], [data-signed-in]')) el.hidden = true;
  let box = card.querySelector('[data-checkout-problem]');
  if (!box) {
    box = document.createElement('div');
    box.className = 'callout callout--warning';
    box.dataset.checkoutProblem = '';
    box.setAttribute('role', 'alert');
    card.querySelector('header').after(box);
  }
  box.innerHTML = `${icon('i-info')}<div class="callout__body">
    <p class="callout__title" tabindex="-1">Your account is ready</p>
    <p>${esc(message)}</p>
    <div class="cluster cluster--sm mt-2"><a class="btn btn--primary btn--sm" href="${esc(dest)}">Continue</a></div>
  </div>`;
  box.querySelector('.callout__title').focus();
}

/* ------------------------------------------------------------------ sign in */

async function initSignin() {
  const form = $('[data-auth-form="signin"]');
  const signupLink = $('[data-link="signup"]');
  const forgotLink = $('[data-link="forgot"]');
  if (signupLink) signupLink.href = carry('/auth/signup.html');
  if (forgotLink) forgotLink.href = carry('/auth/forgot-password.html');
  if (params.get('email')) form.email.value = params.get('email');
  if (params.get('reason') === 'expired') toast('Your session ended. Please sign in again.', { type: 'info' });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearError(form);
    const email = form.email.value.trim();
    const password = form.password.value;
    if (!email) return fieldError(form.email, 'Enter your email address.');
    if (!password) return fieldError(form.password, 'Enter your password.');
    const btn = form.querySelector('[type="submit"]');
    setBusy(btn, true);
    try {
      const fb = await getFirebase();
      signingIn = true;
      await fb.signInWithEmailAndPassword(fb.auth, email, password);
      setStatus('Signing you in…');
      const session = await refreshSession();
      if (!session?.role && !session?.profile) {
        // Auth account without a Leta profile (e.g. created elsewhere) → finish setup.
        window.location.assign(carry('/auth/signup.html', { complete: '1' }));
        return;
      }
      await routeAfterAuth(session);
    } catch (err) {
      signingIn = false;
      setStatus('');
      showError(form, friendlyError(err));
      setBusy(btn, false);
    }
  });
  wireGoogle(form);
  showSignedInNotice();
}

/* ------------------------------------------------------------------ sign up */

async function writeProfile(fb, user, role, displayName) {
  await fb.setDoc(fb.doc(fb.db, 'users', user.uid), {
    role,
    email: user.email,
    displayName: displayName || user.displayName || '',
    createdAt: fb.serverTimestamp(),
  });
}

async function initSignup() {
  const form = $('[data-auth-form="signup"]');
  const signinLink = $('[data-link="signin"]');
  if (signinLink) signinLink.href = carry('/auth/signin.html');
  const preRole = ['field_tech', 'customer'].includes(params.get('role')) ? params.get('role') : roleForPlan(plan);
  if (preRole) {
    const radio = form.querySelector(`input[name="role"][value="${preRole}"]`);
    if (radio) radio.checked = true;
  }
  if (params.get('email')) form.email.value = params.get('email');
  if (plan) {
    const note = $('[data-plan-note]');
    if (note) {
      note.hidden = false;
      note.querySelector('[data-plan-name]').textContent = planLabel(plan);
    }
  }

  // "Complete your account" mode: signed in but no users/{uid} profile yet.
  let completeMode = false;
  onSession((s) => {
    if (signingUp) return;
    if (s.user && !s.profile && !s.role) {
      completeMode = true;
      form.querySelector('[data-credentials]').hidden = true;
      for (const input of form.querySelectorAll('[data-credentials] input')) input.required = false;
      $('[data-auth-title]').textContent = 'Finish setting up your account';
      $('[data-auth-sub]').textContent = `Signed in as ${s.user.email}. Tell us how you’ll use Leta.`;
      if (s.user.displayName && !form.displayName.value) form.displayName.value = s.user.displayName;
    } else if (s.user && s.role) {
      showSignedInNotice(s);
    }
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearError(form);
    const role = form.querySelector('input[name="role"]:checked')?.value;
    const displayName = form.displayName.value.trim().slice(0, 80);
    const email = form.email.value.trim();
    const password = form.password.value;
    let ok = true;
    if (!role) {
      showError(form, 'Choose whether you’re a technician or hiring.');
      return;
    }
    if (!displayName) ok = fieldError(form.displayName, 'Enter your name.');
    if (!completeMode) {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) ok = fieldError(form.email, 'Enter a valid email address.') && ok;
      if (password.length < 8) ok = fieldError(form.password, 'Use at least 8 characters.') && ok;
    }
    if (!ok) return;

    const btn = form.querySelector('[type="submit"]');
    setBusy(btn, true);
    signingUp = true;
    try {
      const fb = await getFirebase();
      expectClaims(); // session.js keeps polling claims if we navigate away before they land
      let user = completeMode ? fb.auth.currentUser : null;
      if (!user) {
        setStatus('Creating your account…');
        user = (await fb.createUserWithEmailAndPassword(fb.auth, email, password)).user;
        try {
          await fb.updateProfile(user, { displayName });
        } catch {
          /* non-fatal: users/{uid}.displayName is the source of truth */
        }
      }
      setStatus('Saving your profile…');
      await writeProfile(fb, user, role, displayName);
      if (!user.emailVerified) {
        try {
          await withContinueUrl((settings) => fb.sendEmailVerification(user, settings), `${window.location.origin}${portalUrlFor(role)}`);
        } catch (err) {
          console.warn('[auth] verification email', err?.code || err);
        }
      }
      setStatus('Setting up your workspace…');
      const session = await refreshSession({ waitForRole: true });
      await routeAfterAuth(session?.role ? session : { role });
    } catch (err) {
      signingUp = false;
      setStatus('');
      showError(form, friendlyError(err));
      setBusy(btn, false);
    }
  });
  wireGoogle(form);
}

/* ------------------------------------------------------------------ Google (optional) */

function wireGoogle(form) {
  const btn = $('[data-google]');
  if (!btn) return;
  if (!APP_CONFIG.googleSignIn) {
    btn.closest('[data-google-wrap]')?.setAttribute('hidden', '');
    return;
  }
  btn.closest('[data-google-wrap]')?.removeAttribute('hidden');
  btn.addEventListener('click', async () => {
    clearError(form);
    setBusy(btn, true);
    try {
      const fb = await getFirebase();
      signingIn = true;
      await fb.signInWithPopup(fb.auth, new fb.GoogleAuthProvider());
      const session = await refreshSession();
      if (!session?.role && !session?.profile) {
        window.location.assign(carry('/auth/signup.html', { complete: '1' }));
        return;
      }
      await routeAfterAuth(session);
    } catch (err) {
      signingIn = false;
      showError(form, friendlyError(err));
      setBusy(btn, false);
    }
  });
}

/* ------------------------------------------------------------------ signed-in notice */

let signingIn = false;
let signingUp = false;

function showSignedInNotice(sessionArg) {
  const render = (s) => {
    if (signingIn || signingUp || !s?.user || !s.role) return;
    const box = $('[data-signed-in]');
    if (!box) return;
    box.hidden = false;
    box.innerHTML = `${icon('i-user')}<div class="callout__body">
      <p class="callout__title">You’re signed in as ${esc(s.user.email)}</p>
      <div class="cluster cluster--sm mt-2">
        <button type="button" class="btn btn--primary btn--sm" data-continue>Continue</button>
        <button type="button" class="btn btn--ghost btn--sm" data-switch>Use another account</button>
      </div></div>`;
    box.querySelector('[data-continue]').addEventListener('click', (e) => {
      setBusy(e.currentTarget, true);
      routeAfterAuth(s);
    });
    box.querySelector('[data-switch]').addEventListener('click', () => signOutUser({ redirect: window.location.href }));
  };
  if (sessionArg) render(sessionArg);
  else onSession(render);
}

/* ------------------------------------------------------------------ forgot password */

function initForgot() {
  const form = $('[data-auth-form="forgot"]');
  const signinLink = $('[data-link="signin"]');
  if (signinLink) signinLink.href = carry('/auth/signin.html');
  if (params.get('email')) form.email.value = params.get('email');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearError(form);
    const email = form.email.value.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fieldError(form.email, 'Enter a valid email address.');
    const btn = form.querySelector('[type="submit"]');
    setBusy(btn, true);
    try {
      const fb = await getFirebase();
      await withContinueUrl(
        (settings) => fb.sendPasswordResetEmail(fb.auth, email, settings),
        `${window.location.origin}${carry('/auth/signin.html', { email })}`,
      );
    } catch (err) {
      // Don't reveal whether an account exists; only surface input / network problems.
      const code = String(err?.code || '');
      if (code !== 'auth/user-not-found') {
        showError(form, friendlyError(err));
        setBusy(btn, false);
        return;
      }
    }
    form.hidden = true;
    const done = $('[data-forgot-done]');
    done.hidden = false;
    done.querySelector('[data-email]').textContent = email;
    done.querySelector('h2, p')?.focus?.();
  });
}

/* ------------------------------------------------------------------ verify email */

function initVerify() {
  const resend = $('[data-resend]');
  const check = $('[data-check-verified]');
  const who = $('[data-verify-email]');
  onSession((s) => {
    if (!s.user) {
      who.textContent = 'your email address';
      resend.hidden = true;
      check.textContent = 'Sign in';
      check.onclick = () => window.location.assign(carry('/auth/signin.html'));
      return;
    }
    who.textContent = s.user.email;
    if (s.user.emailVerified) {
      $('[data-verified]').hidden = false;
    }
  });
  resend?.addEventListener('click', async () => {
    setBusy(resend, true);
    try {
      const fb = await getFirebase();
      await fb.sendEmailVerification(fb.auth.currentUser);
      toast('Verification email sent.', { type: 'success' });
    } catch (err) {
      toast(friendlyError(err), { type: 'danger' });
    } finally {
      setBusy(resend, false);
    }
  });
  check?.addEventListener('click', async () => {
    const fb = await getFirebase();
    const user = fb.auth.currentUser;
    if (!user) return;
    setBusy(check, true);
    try {
      await user.reload();
      if (fb.auth.currentUser.emailVerified) {
        const session = await refreshSession();
        await routeAfterAuth(session);
      } else {
        toast('Not verified yet — open the link in the email we sent, then try again.', { type: 'warning' });
        setBusy(check, false);
      }
    } catch (err) {
      toast(friendlyError(err), { type: 'danger' });
      setBusy(check, false);
    }
  });
}

/* ------------------------------------------------------------------ /auth/ index */

function initIndex() {
  onSession((s) => {
    if (s.user && s.role) window.location.replace(next || portalUrlFor(s.role));
    else if (s.user && !s.role) window.location.replace(carry('/auth/signup.html', { complete: '1' }));
    else window.location.replace(carry('/auth/signin.html'));
  });
}

/* ------------------------------------------------------------------ password visibility */

function wirePasswordToggles() {
  for (const btn of document.querySelectorAll('[data-toggle-password]')) {
    const input = document.getElementById(btn.getAttribute('aria-controls'));
    btn.addEventListener('click', () => {
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      btn.setAttribute('aria-pressed', String(show));
      btn.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
    });
  }
}

wirePasswordToggles();
if (page === 'signin') initSignin();
else if (page === 'signup') initSignup();
else if (page === 'forgot') initForgot();
else if (page === 'verify') initVerify();
else if (page === 'index') initIndex();
