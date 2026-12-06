/**
 * /launchpad.html — role-personalized onboarding guides + progress tracker.
 *   - Signed-in field_tech: defaults to Tech platforms, highlights matching state/skills & Leta readiness.
 *   - Signed-in customer:   defaults to Customer & Business portals, highlights hiring milestones & regional vendor portals.
 *   - Signed-in staff:      balanced view across tech marketplaces and business procurement.
 *   - Guest:                balanced 50/50 dual track across 1099 Technicians and Customers / Service Businesses.
 *
 *   launchpad.html                 → audience derived from signed-in role (guests: All / balanced)
 *   launchpad.html?for=business    → business/customer tab preselected
 *   launchpad.html?for=tech        → tech tab preselected
 *   launchpad.html#<sourceId>      → detail view
 */
import {
  buildAccountChecklist,
  CATEGORY_GROUPS,
  defaultLaunchpadAudience,
  getSource,
  launchpadHeroCopy,
  launchpadSources,
  prioritizeLaunchpadSources,
  safeUrl,
  searchLink,
  SOURCE_CATEGORIES,
  truncate,
} from '../core/index.js';
import { authUrl, onSession, portalUrlFor } from '../session.js';
import { alerts, launchpad, launchpadProgress, LAUNCHPAD_STATUSES, setLaunchpadStatus, toggleLaunchpadStep, tracker } from '../stores.js';
import { $, debounce, emptyHtml, esc, externalLinkAttrs, formatDate, icon, toast, toastError } from '../ui.js';

const AUDIENCES = {
  all: { label: 'All platforms', desc: 'Balanced view for 1099 technicians getting onboarded and customers / service businesses setting up dispatch and vendor accounts.' },
  technician: { label: 'Platforms for techs', desc: 'Marketplaces, staffing boards and local buyers an individual 1099 technician can join.' },
  business: { label: 'Customers & businesses', desc: 'Hiring readiness plus vendor registrations for government buyers and federal primes.' },
};

const STATUS_TONE = { not_started: 'neutral', in_progress: 'info', approved: 'success', blocked: 'danger' };
const STATUS_LABEL = Object.fromEntries(LAUNCHPAD_STATUSES.map((s) => [s.id, s.label]));

const initialFor = new URLSearchParams(window.location.search).get('for');
const initialAudience = initialFor === 'business' ? 'business' : initialFor === 'tech' ? 'technician' : 'all';

const state = {
  audience: initialAudience,
  audiencePinned: Boolean(initialFor === 'business' || initialFor === 'tech' || initialFor === 'all'),
  q: '',
  category: '',
  status: '',
  session: null,
};

const els = {};

const stepsOf = (s) => s.onboarding?.steps || [];
const reqsOf = (s) => s.onboarding?.requirements || s.requirements || [];
const feesOf = (s) => s.onboarding?.fees || s.fees || null;
const termsOf = (s) => s.onboarding?.paymentTerms || s.paymentTerms || null;
const approvalOf = (s) => s.onboarding?.typicalApprovalTime || s.typicalApprovalTime || null;
const firstSentence = (t) => String(t || '').split(/(?<=[.!?])\s+/)[0] || '';
const groupOf = (s) => SOURCE_CATEGORIES[s.category]?.group || 'staffing';

function activeSourcesForAudience(aud = state.audience) {
  return launchpadSources({ audience: aud === 'all' ? null : aud });
}

function statusBadgeHtml(status) {
  return `<span class="badge badge--${STATUS_TONE[status] || 'neutral'}">${esc(STATUS_LABEL[status] || 'Not started')}</span>`;
}

function feeLabel(s) {
  const pct = s.economics?.providerFeePct;
  if (Number.isFinite(pct)) return pct === 0 ? 'No provider fee' : `${pct}% provider fee`;
  return null;
}

/* ------------------------------------------------------------------ hero & summary */

function renderHero() {
  const copy = launchpadHeroCopy({ role: state.session?.role || null, profile: state.session?.profile || null });
  if (els.eyebrow) els.eyebrow.textContent = copy.eyebrow;
  if (els.heroTitle) els.heroTitle.textContent = copy.title;
  if (els.heroLede) els.heroLede.textContent = copy.subtitle;
}

function launchpadStatsForRole(sources) {
  const counts = { approved: 0, in_progress: 0, blocked: 0 };
  let stepsDone = 0;
  let stepsTotal = 0;
  for (const s of sources) {
    const p = launchpadProgress(s.id);
    if (counts[p.status] != null) counts[p.status] += 1;
    if (p.status !== 'not_started' || p.stepsDone.length > 0) {
      if (p.status === 'not_started') counts.in_progress += 1;
      stepsDone += p.stepsDone.filter((i) => i < stepsOf(s).length).length;
      stepsTotal += stepsOf(s).length;
    }
  }
  const started = counts.approved + counts.in_progress + counts.blocked;
  return { counts, started, stepsDone, stepsTotal };
}

function checklistPanelHtml(checklist) {
  if (checklist.items?.length) {
    return `
      <div class="lp-track-card">
        <div class="stack stack--xs">
          <div class="cluster cluster--between cluster--sm">
            <h2 class="h4">${esc(checklist.title)}</h2>
            <span class="badge badge--accent">${checklist.doneCount}/${checklist.totalCount} complete</span>
          </div>
          <p class="text-xs text-muted">${esc(checklist.subtitle)}</p>
          <ul class="lp-checklist">
            ${checklist.items.map((item) => `
              <li class="lp-checklist__item">
                <div class="stack stack--xs" style="min-width:0">
                  <span class="text-sm fw-600">${item.done ? '✓ ' : ''}${esc(item.title)}</span>
                  <span class="text-xs text-muted">${esc(item.detail)}</span>
                </div>
                ${item.done
                  ? '<span class="badge badge--success">Done</span>'
                  : `<a class="btn btn--secondary btn--sm" href="${esc(item.webHref)}">${esc(item.actionLabel)}</a>`}
              </li>
            `).join('')}
          </ul>
          ${checklist.mode === 'customer' ? `<p class="text-xs text-soft">Dispatch playbook: define clear scope &amp; NTE, include site POC/IVR check-in, or call <a href="tel:+14702526681">(470) 252-6681</a> for Leta managed backup.</p>` : ''}
        </div>
      </div>`;
  }

  const dual = checklist.balancedPreview;
  if (!dual) return '';
  return `
    <div class="lp-split">
      ${[dual.tech, dual.customer].map((track, idx) => `
        <section class="lp-track-card" aria-label="${esc(track.title)}">
          <div class="stack stack--xs">
            <div class="cluster cluster--between cluster--sm">
              <span class="badge ${idx === 0 ? 'badge--info' : 'badge--accent'}">${idx === 0 ? 'Technicians' : 'Customers & Teams'}</span>
            </div>
            <h2 class="h4">${esc(track.title)}</h2>
            <p class="text-sm text-soft">${esc(track.summary)}</p>
            <ul class="list-check text-xs text-muted">
              ${track.bullets.map((b) => `<li>${esc(b)}</li>`).join('')}
            </ul>
          </div>
          <div class="cluster cluster--sm">
            <a class="btn ${idx === 0 ? 'btn--secondary' : 'btn--primary'} btn--sm" href="${esc(track.webHref)}">${esc(track.ctaLabel)}</a>
            <button type="button" class="btn btn--ghost btn--sm" data-switch-aud="${idx === 0 ? 'technician' : 'business'}">Filter guides</button>
          </div>
        </section>
      `).join('')}
    </div>`;
}

function renderSummary() {
  const role = state.session?.role || null;
  const profile = state.session?.profile || null;
  const signedIn = Boolean(state.session?.user);
  const sources = activeSourcesForAudience(state.audience);
  const { counts, started, stepsDone, stepsTotal } = launchpadStatsForRole(sources);
  const pct = sources.length ? Math.round((counts.approved / sources.length) * 100) : 0;

  const checklist = buildAccountChecklist({
    role,
    profile,
    entitlements: state.session?.entitlements || null,
    stats: {
      launchpadStarted: started,
      launchpadApproved: counts.approved,
      trackerCount: tracker.size,
      alertsCount: alerts.size,
    },
  });

  const portalHref = role ? portalUrlFor(role) : null;
  const roleBadge = role === 'customer'
    ? '<span class="badge badge--accent">Customer account</span>'
    : role === 'field_tech'
      ? '<span class="badge badge--info">1099 Tech account</span>'
      : role === 'staff'
        ? '<span class="badge badge--neutral">Leta staff</span>'
        : '<span class="badge badge--neutral">Guest preview</span>';

  els.summary.innerHTML = `
    <div class="stack stack--xs">
      <div class="cluster cluster--sm">${roleBadge}${profile?.state ? `<span class="badge badge--neutral">${esc(profile.state)} priority</span>` : ''}</div>
      <p class="h3">${started ? `Approved on ${counts.approved} of ${started} started platform${started === 1 ? '' : 's'}` : role === 'customer' ? 'Manage vendor & hiring setup' : 'Pick a platform or milestone to start'}</p>
      <p class="text-sm text-soft">${signedIn
        ? `Saved to your Leta account.${portalHref ? ` <a href="${esc(portalHref)}#launchpad">Open in portal</a>` : ''}`
        : `Saved in this browser. <a href="${esc(authUrl('signin'))}">Sign in</a> as a Tech or Customer to sync across web &amp; mobile.`}</p>
    </div>
    <div class="stack stack--sm">
      <div class="stat-row">
        <div class="stat"><p class="stat__label">Approved</p><p class="stat__value">${counts.approved}</p></div>
        <div class="stat"><p class="stat__label">In progress</p><p class="stat__value">${counts.in_progress}</p></div>
        <div class="stat"><p class="stat__label">Blocked</p><p class="stat__value">${counts.blocked}</p></div>
      </div>
      <div class="progress" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100" aria-label="Platforms approved"><span class="progress__bar" style="--value:${pct}%"></span></div>
      <p class="progress-label text-xs text-muted"><span>${counts.approved} of ${sources.length} platforms approved</span>${stepsTotal ? `<span>${stepsDone}/${stepsTotal} steps on started platforms</span>` : ''}</p>
    </div>
    ${checklistPanelHtml(checklist)}`;
}

/* ------------------------------------------------------------------ directory */

function filtered() {
  const q = state.q.trim().toLowerCase();
  const list = activeSourcesForAudience(state.audience).filter((s) => {
    if (state.category && s.category !== state.category) return false;
    if (state.status && launchpadProgress(s.id).status !== state.status) return false;
    if (q && !`${s.name} ${s.fitForLeta || ''} ${SOURCE_CATEGORIES[s.category]?.label || ''} ${s.region || ''}`.toLowerCase().includes(q)) return false;
    return true;
  });
  return prioritizeLaunchpadSources(list, {
    role: state.session?.role || null,
    state: state.session?.profile?.state || null,
    skills: state.session?.profile?.skills || [],
  });
}

function cardHtml(entry) {
  const { source: s, regionMatch, dcOnlyWarning, matchReason } = entry;
  const p = launchpadProgress(s.id);
  const steps = stepsOf(s);
  const total = steps.length;
  const done = p.stepsDone.filter((i) => i < total).length;
  const pct = total ? Math.round((done / total) * 100) : 0;
  const nextIdx = steps.findIndex((_, i) => !p.stepsDone.includes(i));
  const nextStep = p.status !== 'approved' && (p.status !== 'not_started' || done > 0) && nextIdx >= 0 ? steps[nextIdx]?.title : null;
  const fee = feeLabel(s);
  const regionBadge = regionMatch
    ? `<span class="badge badge--accent">${esc(matchReason)}</span>`
    : dcOnlyWarning
      ? '<span class="badge badge--warning">DC-based only</span>'
      : '';
  return `<li><article class="card card--interactive lp-card" data-category="${esc(s.category)}">
    <div class="cluster cluster--between cluster--sm">
      <div class="cluster cluster--xs">
        <span class="badge" data-category="${esc(s.category)}">${esc(SOURCE_CATEGORIES[s.category]?.label || 'Platform')}</span>
        ${regionBadge}
      </div>
      ${statusBadgeHtml(p.status)}
    </div>
    <h3 class="card__title"><a class="card__link" href="#${encodeURIComponent(s.id)}">${esc(s.name)}</a></h3>
    <p class="card__text text-sm">${esc(truncate(firstSentence(s.fitForLeta), 150))}</p>
    ${nextStep ? `<p class="text-xs text-soft"><strong>Next:</strong> ${esc(truncate(nextStep, 68))}</p>` : ''}
    <div class="card__footer stack stack--xs">
      <div class="progress" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100" aria-label="${esc(s.name)} onboarding steps"><span class="progress__bar" style="--value:${pct}%"></span></div>
      <p class="progress-label text-xs text-muted"><span>${done}/${total} steps</span>${fee ? `<span>${esc(fee)}</span>` : matchReason && !regionMatch && !dcOnlyWarning ? `<span>${esc(matchReason)}</span>` : ''}</p>
    </div>
  </article></li>`;
}

function renderCategoryChips() {
  const cats = [...new Set(activeSourcesForAudience(state.audience).map((s) => s.category))];
  if (state.category && !cats.includes(state.category)) state.category = '';
  els.categories.innerHTML = [`<button type="button" class="chip chip--sm" data-category-filter="" aria-pressed="${!state.category}">All types</button>`]
    .concat(cats.map((c) => `<button type="button" class="chip chip--sm" data-category-filter="${esc(c)}" aria-pressed="${state.category === c}"><span class="cat-dot" data-category="${esc(c)}" aria-hidden="true"></span>${esc(SOURCE_CATEGORIES[c]?.label || c)}</button>`))
    .join('');
}

function renderDirectory() {
  const panelMap = { all: els.panelAll, technician: els.panelTech, business: els.panelBusiness };
  const panel = panelMap[state.audience] || els.panelAll;
  for (const [k, el] of Object.entries(panelMap)) {
    if (el && k !== state.audience) el.innerHTML = '';
  }
  const list = filtered();
  els.count.textContent = `${list.length} platform${list.length === 1 ? '' : 's'}`;
  if (!list.length) {
    panel.innerHTML = emptyHtml({
      iconName: 'i-compass',
      title: activeSourcesForAudience(state.audience).length ? 'No platforms match' : 'Guides are on the way',
      text: activeSourcesForAudience(state.audience).length ? 'Try a different search or clear the filters.' : 'We’re researching each platform’s signup steps, fees and payment terms.',
      actions: state.q || state.category || state.status ? '<button type="button" class="btn btn--secondary" data-clear>Clear filters</button>' : '',
    });
    return;
  }
  const groups = {};
  for (const entry of list) (groups[groupOf(entry.source)] ||= []).push(entry);
  const order = state.audience === 'business'
    ? ['government', 'marketplaces', 'staffing', 'leta']
    : ['marketplaces', 'government', 'staffing', 'leta'];
  panel.innerHTML = `<p class="text-sm text-soft">${esc(AUDIENCES[state.audience].desc)}</p>` + order.filter((g) => groups[g]?.length).map((g) => `
    <section class="lp-group" aria-labelledby="lp-g-${g}">
      <h2 class="h4" id="lp-g-${g}">${esc(CATEGORY_GROUPS[g] || g)} <span class="text-sm text-muted">${groups[g].length}</span></h2>
      <ul class="lp-grid mt-4">${groups[g].map(cardHtml).join('')}</ul>
    </section>`).join('');
}

/* ------------------------------------------------------------------ detail */

function stepperHtml(s, p) {
  const steps = stepsOf(s);
  const firstOpen = steps.findIndex((_, i) => !p.stepsDone.includes(i));
  return `<ol class="stepper">${steps.map((step, i) => {
    const done = p.stepsDone.includes(i);
    const st = done ? 'done' : i === firstOpen ? 'active' : 'todo';
    const link = safeUrl(step.url);
    return `<li class="stepper__step" data-state="${st}" ${st === 'active' ? 'aria-current="step"' : ''}>
      <span class="stepper__marker" aria-hidden="true"></span>
      <div class="stepper__content">
        <p class="stepper__title">${done ? '<span class="visually-hidden">Completed: </span>' : ''}${esc(step.title || `Step ${i + 1}`)}</p>
        ${step.detail ? `<p class="stepper__desc">${esc(step.detail)}</p>` : ''}
        <div class="stepper__actions">
          <label class="check"><input type="checkbox" data-step="${i}" ${done ? 'checked' : ''} /><span class="check__text">Done</span></label>
          ${link ? `<a class="btn btn--ghost btn--sm" ${externalLinkAttrs(link)}>Open on ${esc(s.name)} ${icon('i-external')}</a>` : ''}
        </div>
      </div>
    </li>`;
  }).join('')}</ol>`;
}

function detailHtml(s) {
  const p = launchpadProgress(s.id);
  const steps = stepsOf(s);
  const done = p.stepsDone.filter((i) => i < steps.length).length;
  const pct = steps.length ? Math.round((done / steps.length) * 100) : 0;
  const signup = externalLinkAttrs(s.signupUrl);
  const searchUrl = safeUrl(searchLink(s, { q: 'IT field technician' }));
  const tosUrl = externalLinkAttrs(s.access?.tosUrl);
  const reqs = reqsOf(s);
  const fee = feesOf(s);
  const terms = termsOf(s);
  const approval = approvalOf(s);
  const audience = s.onboarding?.audience;
  const role = state.session?.role || null;
  const userState = state.session?.profile?.state || null;
  const regionMatch = Boolean(userState && (s.region === userState || (userState === 'VA' && s.region === 'Central VA')));
  const isCustomer = role === 'customer';
  const showCalculator = !isCustomer && audience !== 'business';
  const showCustomerPost = isCustomer || role === null;

  return `
    <nav class="breadcrumb" aria-label="Breadcrumb"><ol><li><a href="/launchpad.html${state.audience === 'business' ? '?for=business' : state.audience === 'technician' ? '?for=tech' : ''}">Launchpad</a></li><li><span aria-current="page">${esc(s.name)}</span></li></ol></nav>
    <header class="stack stack--sm">
      <div class="cluster cluster--sm"><span class="badge" data-category="${esc(s.category)}">${esc(SOURCE_CATEGORIES[s.category]?.label || 'Platform')}</span>
        ${audience ? `<span class="badge badge--neutral">${audience === 'both' ? 'Techs &amp; businesses' : audience === 'business' ? 'Businesses' : 'Technicians'}</span>` : ''}
        ${regionMatch ? `<span class="badge badge--accent">Matches ${esc(userState)}</span>` : ''}
        ${statusBadgeHtml(p.status)}</div>
      <h1 class="h2" id="lp-detail-title">${esc(s.name)}</h1>
      ${s.fitForLeta ? `<p class="lede">${esc(s.fitForLeta)}</p>` : ''}
    </header>
    <div class="lp-detail">
      <div class="stack stack--lg">
        <section class="card stack" aria-labelledby="lp-status-h">
          <div class="cluster cluster--between"><h2 class="h4" id="lp-status-h">Your status</h2><span class="text-sm text-muted">${done}/${steps.length} steps</span></div>
          <div class="status-picker" role="group" aria-label="Status on ${esc(s.name)}">
            ${LAUNCHPAD_STATUSES.map((st) => `<button type="button" class="chip chip--sm" data-status="${st.id}" aria-pressed="${p.status === st.id}">${esc(st.label)}</button>`).join('')}
          </div>
          <div class="progress" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100" aria-label="Steps completed"><span class="progress__bar" style="--value:${pct}%"></span></div>
          <p class="text-xs text-muted">${state.session?.user ? 'Progress is saved to your Leta account.' : `Progress is saved on this device. <a href="${esc(authUrl('signin'))}">Sign in</a> to sync it.`}</p>
        </section>

        <section class="stack" aria-labelledby="lp-steps-h">
          <h2 class="h4" id="lp-steps-h">Step by step</h2>
          ${steps.length ? stepperHtml(s, p) : `<p class="text-soft">A step-by-step guide for ${esc(s.name)} is coming soon.${signup ? ' You can start registering now:' : ''}</p>`}
        </section>

        <section class="field" aria-labelledby="lp-notes-l">
          <label class="field__label" id="lp-notes-l" for="lp-notes">Your notes <span class="field__optional">(private)</span></label>
          <textarea class="textarea" id="lp-notes" rows="3" maxlength="2000" placeholder="Login email, rep you spoke with, documents still needed…">${esc(p.notes)}</textarea>
          <p class="field__help" data-notes-status aria-live="polite"></p>
        </section>
      </div>

      <aside class="lp-detail__aside stack" aria-label="${esc(s.name)} facts">
        <div class="card stack">
          <div class="stack stack--sm">
            ${signup ? `<a class="btn btn--primary btn--block" ${signup}>Sign up on ${esc(s.name)} ${icon('i-external')}</a>` : ''}
            ${searchUrl ? `<a class="btn btn--secondary btn--block" ${externalLinkAttrs(searchUrl)}>${icon('i-search')}Search public listings</a>` : ''}
            ${showCalculator ? `<a class="btn btn--ghost btn--block" href="/calculator.html?source=${encodeURIComponent(s.id)}">${icon('i-calculator')}Paste a ticket from ${esc(s.name)}</a>` : ''}
            ${showCustomerPost ? `<a class="btn btn--ghost btn--block" href="${isCustomer ? '/app/client/#post' : '/clients.html'}">${icon('i-briefcase')}${isCustomer ? 'Post a work order on Leta' : 'Hire Leta techs instead'}</a>` : ''}
          </div>
          <dl class="kv">
            ${fee ? `<dt>Fees</dt><dd>${esc(fee)}</dd>` : s.economics?.feeNote ? `<dt>Fees</dt><dd>${esc(s.economics.feeNote)}</dd>` : ''}
            ${terms ? `<dt>Payment</dt><dd>${esc(terms)}</dd>` : ''}
            ${approval ? `<dt>Approval</dt><dd>${esc(approval)}</dd>` : ''}
          </dl>
        </div>
        ${reqs.length ? `<div class="card stack stack--sm"><h2 class="h4">Requirements</h2><ul class="list-check text-sm">${reqs.map((r) => `<li>${esc(r)}</li>`).join('')}</ul></div>` : ''}
        <div class="callout callout--info">${icon('i-shield')}<div class="callout__body">
          <p class="callout__title">Leta never logs in to ${esc(s.name)} for you</p>
          ${s.access?.tosNotes ? `<p>${esc(s.access.tosNotes)}</p>` : ''}
          ${tosUrl ? `<p><a ${tosUrl}>Read ${esc(s.name)}’s terms ${icon('i-external', 'icon--sm')}</a></p>` : ''}
        </div></div>
        ${s.lastVerified ? `<p class="text-xs text-muted">Facts last verified ${esc(formatDate(s.lastVerified, { month: 'short', day: 'numeric', year: 'numeric' }))}. Platforms change their terms — check the source before you rely on a detail.</p>` : ''}
      </aside>
    </div>`;
}

let currentDetail = null;

function showDetail(id) {
  const s = getSource(id);
  if (!s || s.id === 'leta') {
    toast('That platform isn’t in the Launchpad.', { type: 'warning' });
    history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
    showDirectory();
    return;
  }
  currentDetail = s.id;
  els.directory.hidden = true;
  els.hero.hidden = true;
  els.detail.hidden = false;
  els.detail.innerHTML = detailHtml(s);
  document.title = `${s.name} onboarding guide · Leta Launchpad`;
  els.detail.querySelector('#lp-detail-title')?.setAttribute('tabindex', '-1');
  els.detail.querySelector('#lp-detail-title')?.focus({ preventScroll: true });
  window.scrollTo({ top: 0 });
}

function refreshDetail() {
  if (!currentDetail) return;
  const s = getSource(currentDetail);
  const active = document.activeElement;
  const focusKey = active?.dataset?.step != null ? `[data-step="${active.dataset.step}"]` : active?.dataset?.status ? `[data-status="${active.dataset.status}"]` : active?.id === 'lp-notes' ? null : undefined;
  if (focusKey === null) return;
  els.detail.innerHTML = detailHtml(s);
  if (focusKey) els.detail.querySelector(focusKey)?.focus({ preventScroll: true });
}

function showDirectory() {
  currentDetail = null;
  els.detail.hidden = true;
  els.detail.innerHTML = '';
  els.hero.hidden = false;
  els.directory.hidden = false;
  document.title = 'Launchpad: 1099 onboarding & hiring readiness · Leta';
  renderHero();
  selectTab(state.audience);
  renderCategoryChips();
  renderSummary();
  renderDirectory();
}

function route() {
  const id = decodeURIComponent(window.location.hash.replace(/^#/, ''));
  if (id && id !== 'main' && getSource(id)) showDetail(id);
  else if (!id || id === 'main') {
    if (currentDetail) showDirectory();
  } else showDetail(id);
}

function selectTab(audience) {
  const idMap = { all: 'lp-tab-all', technician: 'lp-tab-tech', business: 'lp-tab-business' };
  const tab = document.getElementById(idMap[audience] || 'lp-tab-all');
  if (tab && tab.getAttribute('aria-selected') !== 'true') tab.click();
}

/* ------------------------------------------------------------------ boot */

function bind() {
  els.tabs.addEventListener('leta:tabchange', (e) => {
    const id = e.detail.tab.id;
    const audience = id === 'lp-tab-business' ? 'business' : id === 'lp-tab-tech' ? 'technician' : 'all';
    if (audience === state.audience && (els.panelAll.innerHTML || els.panelTech.innerHTML || els.panelBusiness.innerHTML)) return;
    state.audience = audience;
    state.audiencePinned = true;
    const url = new URL(window.location.href);
    if (audience === 'business') url.searchParams.set('for', 'business');
    else if (audience === 'technician') url.searchParams.set('for', 'tech');
    else url.searchParams.delete('for');
    history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
    renderCategoryChips();
    renderSummary();
    renderDirectory();
  });
  els.search.addEventListener('input', debounce(() => {
    state.q = els.search.value;
    renderDirectory();
  }, 150));
  els.categories.addEventListener('click', (e) => {
    const chip = e.target.closest('[data-category-filter]');
    if (!chip) return;
    state.category = chip.dataset.categoryFilter;
    renderCategoryChips();
    renderDirectory();
  });
  els.statusFilter.addEventListener('change', () => {
    state.status = els.statusFilter.value;
    renderDirectory();
  });
  els.summary.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-switch-aud]');
    if (!btn) return;
    state.audiencePinned = true;
    selectTab(btn.dataset.switchAud);
    els.tabs.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  els.directory.addEventListener('click', (e) => {
    if (e.target.closest('[data-clear]')) {
      state.q = '';
      state.category = '';
      state.status = '';
      els.search.value = '';
      els.statusFilter.value = '';
      renderCategoryChips();
      renderDirectory();
    }
  });

  els.detail.addEventListener('change', async (e) => {
    const box = e.target.closest('[data-step]');
    if (!box || !currentDetail) return;
    try {
      await toggleLaunchpadStep(currentDetail, Number(box.dataset.step), box.checked);
      const s = getSource(currentDetail);
      const p = launchpadProgress(currentDetail);
      if (stepsOf(s).length && p.stepsDone.length >= stepsOf(s).length && p.status !== 'approved') {
        toast(`All steps done on ${s.name}. Mark it approved once they confirm your account.`, { type: 'success' });
      }
    } catch (err) {
      toastError(err);
    }
  });
  els.detail.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-status]');
    if (!btn || !currentDetail) return;
    try {
      await setLaunchpadStatus(currentDetail, btn.dataset.status);
    } catch (err) {
      toastError(err);
    }
  });
  const saveNotes = debounce(async (value) => {
    const statusEl = els.detail.querySelector('[data-notes-status]');
    try {
      const p = launchpadProgress(currentDetail);
      await launchpad.put(currentDetail, { sourceId: currentDetail, stepsDone: p.stepsDone, status: p.status, notes: value.slice(0, 2000) });
      if (statusEl) statusEl.textContent = 'Saved.';
    } catch (err) {
      if (statusEl) statusEl.textContent = 'Couldn’t save your notes.';
      toastError(err);
    }
  }, 700);
  els.detail.addEventListener('input', (e) => {
    if (e.target.id !== 'lp-notes' || !currentDetail) return;
    const statusEl = els.detail.querySelector('[data-notes-status]');
    if (statusEl) statusEl.textContent = 'Saving…';
    saveNotes(e.target.value);
  });

  window.addEventListener('hashchange', route);
}

function main() {
  Object.assign(els, {
    hero: $('[data-lp-hero]'),
    eyebrow: $('[data-lp-eyebrow]'),
    heroTitle: $('#lp-title'),
    heroLede: $('[data-lp-lede]'),
    summary: $('[data-lp-summary]'),
    directory: $('[data-lp-directory]'),
    detail: $('[data-lp-detail]'),
    tabs: $('[data-lp-tabs]'),
    panelAll: $('#lp-panel-all'),
    panelTech: $('#lp-panel-tech'),
    panelBusiness: $('#lp-panel-business'),
    search: $('#lp-search'),
    categories: $('[data-lp-categories]'),
    statusFilter: $('#lp-status'),
    count: $('[data-lp-count]'),
  });
  els.statusFilter.innerHTML = `<option value="">Any status</option>${LAUNCHPAD_STATUSES.map((s) => `<option value="${s.id}">${esc(s.label)}</option>`).join('')}`;
  for (const [aud, id] of [['all', 'lp-tab-all'], ['technician', 'lp-tab-tech'], ['business', 'lp-tab-business']]) {
    const tab = document.getElementById(id);
    if (tab) tab.innerHTML = `${esc(AUDIENCES[aud].label)} <span class="chip__count">${activeSourcesForAudience(aud).length}</span>`;
  }
  bind();
  onSession((s) => {
    state.session = s;
    if (!state.audiencePinned) state.audience = defaultLaunchpadAudience(s?.role || null);
    if (currentDetail) refreshDetail();
    else showDirectory();
  });
  launchpad.subscribe(() => {
    if (currentDetail) refreshDetail();
    else {
      renderSummary();
      renderDirectory();
    }
  });
  const hashId = decodeURIComponent(window.location.hash.replace(/^#/, ''));
  if (hashId && hashId !== 'main') showDetail(hashId);
  else showDirectory();
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', main, { once: true });
else main();
