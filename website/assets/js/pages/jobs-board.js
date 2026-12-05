/**
 * /jobs.html — one feed of IT field-tech opportunities.
 *
 * Filters live in the URL (paramsFromQuery / queryFromParams) so searches are shareable and the
 * homepage can link with ?q=&loc=&group=. A job opens in a sheet at #job=<id>.
 * Apply flows:
 *   Leta jobs     → apply form → applyToJob callable (signed-in field_tech)
 *   External jobs → guided stepper: requirements → registration (Launchpad steps) → hand-off → "did you submit?"
 */
import {
  APPLY_MODES,
  CATEGORY_GROUPS,
  describeQuery,
  facetCounts,
  formatLocation,
  formatPay,
  getSource,
  JOB_KIND_LABELS,
  JOB_KINDS,
  launchpadSources,
  matchJob,
  normalizeState,
  paramsFromQuery,
  queryFromParams,
  safeUrl,
  searchLink,
  skillLabel,
  SKILLS,
  SORTS,
  SOURCE_CATEGORIES,
  SOURCES,
  sortJobs,
  truncate,
  US_STATES,
} from '../core/index.js';
import { loadJobs, getJob } from '../jobs-data.js';
import { SAMPLE_NOTICE } from '../sample-jobs.js';
import { authUrl, getFirebase, onSession, startCheckout } from '../session.js';
import {
  alertQuota,
  alerts,
  launchpadProgress,
  savedJobs,
  setLaunchpadStatus,
  toggleLaunchpadStep,
  toggleSavedJob,
  tracker,
  trackerQuota,
} from '../stores.js';
import {
  $,
  $$,
  APPLY_MODE_LABELS,
  copyText,
  debounce,
  emptyHtml,
  esc,
  externalLinkAttrs,
  formatDate,
  friendlyError,
  icon,
  isoDay,
  jobCardHtml,
  openModal,
  openSheet,
  relativeTime,
  setBusy,
  skeletonCards,
  sourceBadge,
  syncSaveButtons,
  toast,
  toastError,
} from '../ui.js';

const PAGE_SIZE = 30;
const MIN_HOURLY_OPTIONS = [0, 20, 25, 30, 35, 40, 50, 75];

const state = {
  jobs: [],
  sample: false,
  loaded: false,
  query: queryFromParams(window.location.search),
  sort: new URLSearchParams(window.location.search).get('sort') || 'newest',
  shown: PAGE_SIZE,
  session: null,
  sheet: null,
};
if (!SORTS[state.sort]) state.sort = 'newest';

const els = {};

/* ------------------------------------------------------------------ helpers */

const groupOfJob = (job) => SOURCE_CATEGORIES[job.sourceCategory]?.group || SOURCE_CATEGORIES[getSource(job.sourceId)?.category]?.group || null;
const isSignedIn = () => Boolean(state.session?.user);
const isTech = () => state.session?.role === 'field_tech';
const jobUrl = (id) => `/jobs.html#job=${encodeURIComponent(id)}`;

function savedIdSet() {
  return new Set(savedJobs.list().map((s) => s.jobId || s.id));
}

function syncUrl() {
  const sp = paramsFromQuery(state.query);
  if (state.sort !== 'newest') sp.set('sort', state.sort);
  const qs = sp.toString();
  const next = `${window.location.pathname}${qs ? `?${qs}` : ''}${window.location.hash}`;
  if (next !== `${window.location.pathname}${window.location.search}${window.location.hash}`) history.replaceState(history.state, '', next);
}

/** Jobs matching the query with one facet dimension removed (for facet counts). */
function countsWithout(key) {
  const q = { ...state.query, [key]: key === 'remote' ? false : [] };
  return facetCounts(state.jobs.filter((j) => matchJob(j, q)));
}

function activeFilterCount() {
  const q = state.query;
  return q.groups.length + q.kinds.length + q.skills.length + q.states.length + q.applyModes.length + (q.remote ? 1 : 0) + (q.minHourly ? 1 : 0);
}

/* ------------------------------------------------------------------ filters */

function chip(facet, value, label, title = '') {
  const pressed = state.query[facet].includes(value);
  return `<button type="button" class="chip chip--sm" data-facet="${esc(facet)}" data-value="${esc(value)}" data-label="${esc(label)}" aria-pressed="${pressed}"${title ? ` title="${esc(title)}"` : ''}>
    <span>${esc(label)}</span><span class="chip__count" data-count>0</span></button>`;
}

function renderFilterForm() {
  const all = facetCounts(state.jobs);
  const states = Object.keys(all.states).sort((a, b) => all.states[b] - all.states[a]);
  for (const s of state.query.states) if (!states.includes(s)) states.push(s);
  const skills = SKILLS.map((s) => s.id).sort((a, b) => (all.skills[b] || 0) - (all.skills[a] || 0));

  els.filterForm.innerHTML = `
    <fieldset class="filter-group">
      <legend class="filter-group__title">Where it’s posted</legend>
      <div class="chip-list">${Object.entries(CATEGORY_GROUPS).map(([id, label]) => chip('groups', id, label)).join('')}</div>
    </fieldset>
    <fieldset class="filter-group">
      <legend class="filter-group__title">Type of work</legend>
      <div class="chip-list">${JOB_KINDS.map((k) => chip('kinds', k, JOB_KIND_LABELS[k])).join('')}</div>
    </fieldset>
    <fieldset class="filter-group">
      <legend class="filter-group__title">How you apply</legend>
      <div class="chip-list">${chip('applyModes', APPLY_MODES.LETA, 'Apply in Leta')}</div>
    </fieldset>
    <fieldset class="filter-group">
      <legend class="filter-group__title">Skills</legend>
      <div class="chip-list" data-skill-list>${skills.map((id) => chip('skills', id, skillLabel(id))).join('')}</div>
    </fieldset>
    <fieldset class="filter-group">
      <legend class="filter-group__title">State</legend>
      ${states.length ? `<div class="chip-list">${states.map((s) => chip('states', s, s, US_STATES[s] || s)).join('')}</div>` : '<p class="text-sm text-muted">No locations yet.</p>'}
      <label class="switch mt-2">
        <input type="checkbox" role="switch" class="switch__input" data-filter="remote" ${state.query.remote ? 'checked' : ''} />
        <span class="switch__track" aria-hidden="true"></span>
        Remote OK
      </label>
    </fieldset>
    <div class="field filter-group">
      <label class="filter-group__title" for="min-hourly">Minimum pay</label>
      <select class="select select--sm" id="min-hourly" data-filter="minHourly">
        ${MIN_HOURLY_OPTIONS.map((v) => `<option value="${v}" ${Number(state.query.minHourly || 0) === v ? 'selected' : ''}>${v ? `$${v}/hr or more` : 'Any pay'}</option>`).join('')}
      </select>
      <p class="field__help">Fixed-price work orders count when they list estimated hours.</p>
    </div>
    <button type="button" class="btn btn--ghost btn--sm" data-action="clear-filters">Clear all filters</button>`;
  updateFilterState();
}

function updateFilterState() {
  const facets = { groups: countsWithout('groups').groups, kinds: countsWithout('kinds').kinds, skills: countsWithout('skills').skills, states: countsWithout('states').states };
  const letaCount = state.jobs.filter((j) => j.applyMode === APPLY_MODES.LETA && matchJob(j, { ...state.query, applyModes: [] })).length;
  for (const btn of $$('[data-facet]', els.filterForm)) {
    const { facet, value } = btn.dataset;
    const pressed = state.query[facet].includes(value);
    btn.setAttribute('aria-pressed', String(pressed));
    const count = facet === 'applyModes' ? letaCount : facets[facet]?.[value] || 0;
    btn.querySelector('[data-count]').textContent = count;
    btn.hidden = !count && !pressed;
    btn.setAttribute('aria-label', `${btn.dataset.label}${facet === 'states' ? ` (${US_STATES[value] || value})` : ''}, ${count} ${count === 1 ? 'job' : 'jobs'}`);
  }
  const remote = $('[data-filter="remote"]', els.filterForm);
  if (remote) remote.checked = state.query.remote;
  const min = $('[data-filter="minHourly"]', els.filterForm);
  if (min) min.value = String(MIN_HOURLY_OPTIONS.includes(Number(state.query.minHourly)) ? Number(state.query.minHourly || 0) : 0);
  const n = activeFilterCount();
  els.filterCount.textContent = n ? String(n) : '';
  els.filterCount.hidden = !n;
}

function renderActiveChips() {
  const q = state.query;
  const chips = [];
  const add = (label, facet, value) => chips.push(`<li><span class="chip chip--sm is-active">${esc(label)}<button type="button" class="chip__remove" data-remove="${esc(facet)}" data-value="${esc(value ?? '')}" aria-label="Remove filter: ${esc(label)}">${icon('i-x', 'icon--sm')}</button></span></li>`);
  if (q.q) add(`“${q.q}”`, 'q');
  q.groups.forEach((g) => add(CATEGORY_GROUPS[g] || g, 'groups', g));
  q.kinds.forEach((k) => add(JOB_KIND_LABELS[k] || k, 'kinds', k));
  q.applyModes.forEach((m) => add(APPLY_MODE_LABELS[m] || m, 'applyModes', m));
  q.skills.forEach((s) => add(skillLabel(s), 'skills', s));
  q.states.forEach((s) => add(US_STATES[s] || s, 'states', s));
  if (q.remote) add('Remote OK', 'remote');
  if (q.minHourly) add(`≥ $${q.minHourly}/hr`, 'minHourly');
  els.activeChips.innerHTML = chips.join('');
  els.activeChips.hidden = !chips.length;
}

/* ------------------------------------------------------------------ results */

function filteredJobs() {
  return sortJobs(state.jobs.filter((j) => matchJob(j, state.query)), state.sort, state.query.q);
}

function renderResults() {
  if (!state.loaded) return;
  const results = filteredJobs();
  const saved = savedIdSet();
  const visible = results.slice(0, state.shown);
  els.count.textContent = `${results.length} ${results.length === 1 ? 'opportunity' : 'opportunities'}${state.sample ? ' (sample)' : ''}`;
  els.summary.textContent = describeQuery(state.query);
  if (!results.length) {
    els.list.innerHTML = '';
    els.empty.hidden = false;
    els.empty.innerHTML = emptyHtml({
      iconName: 'i-search',
      title: state.jobs.length ? 'No jobs match these filters' : 'No open jobs right now',
      text: state.jobs.length ? 'Try removing a filter, widening the location, or saving this search to get notified when something matches.' : 'New listings arrive throughout the day. Save a search and we’ll tell you when one matches.',
      actions: `${activeFilterCount() || state.query.q ? '<button type="button" class="btn btn--secondary" data-action="clear-filters">Clear filters</button>' : ''}<button type="button" class="btn btn--primary" data-action="save-search">${icon('i-bell')}Save this search</button>`,
    });
  } else {
    els.empty.hidden = true;
    els.list.innerHTML = visible.map((job) => `<li>${jobCardHtml(job, { saved: saved.has(job.id), heading: 'h3' })}</li>`).join('');
  }
  els.more.hidden = results.length <= state.shown;
  els.more.textContent = `Show more (${results.length - state.shown} left)`;
  els.list.setAttribute('aria-busy', 'false');
  renderClosedPlatforms();
  renderDeepLinks();
}

function update({ resetPaging = true } = {}) {
  if (resetPaging) state.shown = PAGE_SIZE;
  syncUrl();
  updateFilterState();
  renderActiveChips();
  renderResults();
}

/* ------------------------------------------------------- closed platforms rail */

function renderClosedPlatforms() {
  const all = launchpadSources({ audience: 'technician' }).filter((s) => s.access?.integrationMode === 'launchpad_only');
  const groups = state.query.groups;
  const ranked = [...all].sort((a, b) => {
    const ga = SOURCE_CATEGORIES[a.category]?.group;
    const gb = SOURCE_CATEGORIES[b.category]?.group;
    const ma = groups.length && groups.includes(ga) ? 0 : 1;
    const mb = groups.length && groups.includes(gb) ? 0 : 1;
    return ma - mb || String(a.name).localeCompare(String(b.name));
  });
  const items = ranked.slice(0, 6);
  if (!items.length) {
    els.closed.innerHTML = `<div class="card card--sunken">
      <p class="card__title">${icon('i-lock')} Also hiring on closed platforms</p>
      <p class="card__text">Field Nation, WorkMarket and other marketplaces keep their work orders behind a login, so Leta never copies them. Our Launchpad walks you through joining each one — and you can paste any ticket you get into the profit calculator.</p>
      <div class="cluster cluster--sm"><a class="btn btn--secondary btn--sm" href="/launchpad.html">${icon('i-rocket')}Open Launchpad</a><a class="btn btn--ghost btn--sm" href="/calculator.html">${icon('i-calculator')}Profit calculator</a></div>
    </div>`;
    return;
  }
  els.closed.innerHTML = `
    <div class="section-head section-head--split">
      <div><h2 class="h4">Also hiring on closed platforms</h2>
      <p class="text-sm text-soft">These platforms keep work orders behind a login, so Leta never copies them. Get set up with a step-by-step guide.</p></div>
      <a class="link-arrow text-sm" href="/launchpad.html">All platforms</a>
    </div>
    <ul class="closed-grid">
      ${items.map((s) => {
        const p = launchpadProgress(s.id);
        const total = s.onboarding?.steps?.length || 0;
        return `<li><article class="card card--interactive card--pad-sm closed-card" data-category="${esc(s.category)}">
          <div class="cluster cluster--between cluster--sm"><span class="badge" data-category="${esc(s.category)}">${esc(SOURCE_CATEGORIES[s.category]?.label || 'Platform')}</span>
          ${p.status !== 'not_started' ? `<span class="text-xs text-muted">${p.stepsDone.length}/${total} steps</span>` : ''}</div>
          <h3 class="card__title"><a class="card__link" href="/launchpad.html#${encodeURIComponent(s.id)}">${esc(s.name)}</a></h3>
          <p class="card__text text-sm">${esc(truncate(s.fitForLeta || '', 110))}</p>
        </article></li>`;
      }).join('')}
    </ul>`;
}

function renderDeepLinks() {
  const groups = state.query.groups;
  const wantGov = groups.includes('government') || state.query.kinds.includes('bid');
  const deep = SOURCES.filter((s) => s.access?.integrationMode === 'deep_link' && (s.searchUrlTemplate || s.searchUrl))
    .map((s) => ({ s, gov: SOURCE_CATEGORIES[s.category]?.group === 'government', tpl: Boolean(s.searchUrlTemplate) }))
    .filter(({ gov }) => !groups.length || groups.includes(gov ? 'government' : 'staffing') || (gov && wantGov))
    .sort((a, b) => Number(b.gov === wantGov) - Number(a.gov === wantGov) || Number(b.tpl) - Number(a.tpl) || a.s.name.localeCompare(b.s.name))
    .slice(0, 12)
    .map(({ s }) => s);
  if (!deep.length) {
    els.deep.hidden = true;
    return;
  }
  const loc = state.query.states[0] ? US_STATES[state.query.states[0]] || state.query.states[0] : '';
  const links = deep.map((s) => {
    const url = safeUrl(searchLink(s, { q: state.query.q || 'IT field technician', location: loc, state: state.query.states[0] || '' }));
    if (!url) return '';
    return `<li><a class="chip" ${externalLinkAttrs(url)} data-category="${esc(s.category)}"><span class="cat-dot" data-category="${esc(s.category)}"></span>${esc(s.name)}${icon('i-external', 'icon--sm')}</a></li>`;
  }).filter(Boolean);
  els.deep.hidden = !links.length;
  els.deep.innerHTML = `<h2 class="h4">Search these boards directly</h2>
    <p class="text-sm text-soft">Their listings are public but they don’t offer a feed Leta may use, so we link you to ${state.query.q ? 'a pre-filled search' : 'their search'} instead of copying listings.</p>
    <ul class="chip-list mt-2">${links.join('')}</ul>`;
}

/* ------------------------------------------------------------------ job detail */

function detailBody(job) {
  const source = getSource(job.sourceId);
  const rows = [
    ['Location', formatLocation(job.location)],
    ['Pay', job.kind === 'bid' && formatPay(job.pay) === 'Pay not listed' ? 'See solicitation' : formatPay(job.pay)],
    ['Type', JOB_KIND_LABELS[job.kind] || job.kind],
    ['Work', job.workType === 'remote' ? 'Remote' : job.workType === 'hybrid' ? 'Hybrid' : 'On site'],
  ];
  if (job.schedule?.estHours) rows.push(['Est. time', `About ${job.schedule.estHours} hours`]);
  if (job.schedule?.durationLabel) rows.push(['Duration', job.schedule.durationLabel]);
  if (job.schedule?.startDate) rows.push(['Starts', formatDate(job.schedule.startDate)]);
  if (job.postedAt) rows.push(['Posted', relativeTime(job.postedAt)]);
  if (job.expiresAt) rows.push([job.kind === 'bid' ? 'Responses due' : 'Closes', formatDate(job.expiresAt, { month: 'short', day: 'numeric', year: 'numeric' })]);
  if (job.identifiers?.solicitationNumber) rows.push(['Solicitation #', job.identifiers.solicitationNumber]);
  if (job.identifiers?.naics?.length) rows.push(['NAICS', job.identifiers.naics.join(', ')]);
  const text = job.description || job.summary || '';
  const external = job.applyMode !== APPLY_MODES.LETA;
  return `
    <div class="cluster cluster--sm">${sourceBadge(job)}${job.sample ? '<span class="badge badge--warning">Sample listing</span>' : ''}${job.featured ? '<span class="badge badge--accent">Featured</span>' : ''}<span class="apply-mode" data-apply-mode="${esc(job.applyMode)}">${esc(APPLY_MODE_LABELS[job.applyMode] || '')}</span></div>
    ${job.poster?.name ? `<p class="fw-600 text-sm">${esc(job.poster.name)}</p>` : ''}
    <dl class="kv">${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>
    ${text ? `<div class="stack stack--xs"><h3 class="h4">${external ? 'Summary' : 'About this job'}</h3><p class="pre-line">${esc(text)}</p></div>` : ''}
    ${job.skills?.length ? `<div class="stack stack--xs"><h3 class="h4">Skills</h3><ul class="chip-list">${job.skills.map((s) => `<li><span class="chip chip--sm chip--static">${esc(skillLabel(s))}</span></li>`).join('')}</ul></div>` : ''}
    ${job.requirements?.length ? `<div class="stack stack--xs"><h3 class="h4">Requirements</h3><ul class="list-check">${job.requirements.map((r) => `<li>${esc(r)}</li>`).join('')}</ul></div>` : ''}
    ${external ? `<div class="callout callout--info">${icon('i-info')}<div class="callout__body">
        <p><strong>Listed by ${esc(job.sourceName)}.</strong> Leta shows a summary and links to the original posting — you apply on ${esc(job.sourceName)}. ${source?.access?.tosNotes ? esc(source.access.tosNotes) : ''}</p>
      </div></div>` : ''}
    ${job.sample ? `<div class="callout callout--warning">${icon('i-alert')}<div class="callout__body"><p>${esc(SAMPLE_NOTICE)}</p></div></div>` : ''}`;
}

function detailFoot(job) {
  const saved = savedIdSet().has(job.id);
  const applyLabel = job.applyMode === APPLY_MODES.LETA ? 'Apply in Leta' : `Apply via ${job.sourceName}`;
  return `
    <button type="button" class="btn btn--ghost btn--icon" data-action="save" data-job-id="${esc(job.id)}" aria-pressed="${saved}" aria-label="${saved ? 'Remove from saved jobs' : 'Save job'}: ${esc(job.title)}">${icon('i-bookmark')}</button>
    <button type="button" class="btn btn--ghost btn--icon" data-action="share" data-job-id="${esc(job.id)}" aria-label="Share link to this job">${icon('i-share')}</button>
    <button type="button" class="btn btn--primary" data-action="apply" data-job-id="${esc(job.id)}">${esc(applyLabel)}${icon('i-arrow-right')}</button>`;
}

async function openJob(id, { fromHash = false } = {}) {
  const job = await getJob(id);
  if (!job) {
    toast('That job is no longer available.', { type: 'warning' });
    if (fromHash) clearJobHash();
    return;
  }
  if (state.sheet && state.sheet.el.open && state.sheet.jobId === job.id) return;
  if (state.sheet?.el.open) state.sheet.close();
  if (!fromHash) history.pushState({ job: job.id }, '', `${window.location.pathname}${window.location.search}#job=${encodeURIComponent(job.id)}`);
  const sheet = openSheet({ title: job.title, label: job.sourceName, body: detailBody(job), foot: detailFoot(job), wide: true });
  sheet.jobId = job.id;
  sheet.job = job;
  state.sheet = sheet;
  sheet.onClose(() => {
    if (state.sheet === sheet) state.sheet = null;
    if (window.location.hash.startsWith('#job=')) clearJobHash();
  });
  wireSheetActions(sheet);
}

function clearJobHash() {
  history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
}

function showDetail(sheet) {
  sheet.setTitle(sheet.job.title);
  sheet.body.innerHTML = detailBody(sheet.job);
  sheet.setFoot(detailFoot(sheet.job));
}

function wireSheetActions(sheet) {
  sheet.el.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn || !sheet.el.contains(btn)) return;
    const { action } = btn.dataset;
    if (action === 'apply') {
      if (sheet.job.applyMode === APPLY_MODES.LETA) renderLetaApply(sheet);
      else renderGuidedApply(sheet);
    } else if (action === 'back') {
      showDetail(sheet);
    } else if (action === 'share') {
      shareJob(sheet.job);
    }
  });
}

async function shareJob(job) {
  const url = `${window.location.origin}${jobUrl(job.id)}`;
  if (navigator.share && window.matchMedia('(pointer: coarse)').matches) {
    try {
      await navigator.share({ title: job.title, text: `${job.title} — ${formatLocation(job.location)}`, url });
      return;
    } catch {
      /* fall back to copy */
    }
  }
  const ok = await copyText(url);
  toast(ok ? 'Link copied to clipboard.' : url, { type: ok ? 'success' : 'info' });
}

async function handleSave(jobId, btn) {
  const job = state.jobs.find((j) => j.id === jobId) || (state.sheet?.job?.id === jobId ? state.sheet.job : await getJob(jobId));
  if (!job) return;
  btn?.setAttribute('aria-busy', 'true');
  try {
    const nowSaved = await toggleSavedJob(job);
    if (nowSaved) {
      toast(isSignedIn() ? 'Saved to your portal.' : 'Saved on this device. Sign in to keep it everywhere.', {
        type: 'success',
        action: isSignedIn() && isTech() ? { label: 'View saved', href: '/app/tech/#saved' } : !isSignedIn() ? { label: 'Sign in', href: authUrl('signin') } : undefined,
      });
    } else toast('Removed from saved jobs.');
  } catch (err) {
    toastError(err);
  } finally {
    btn?.removeAttribute('aria-busy');
  }
}

/* ------------------------------------------------------------------ apply: Leta */

function backButton() {
  return '<button type="button" class="btn btn--ghost" data-action="back">Back to details</button>';
}

async function renderLetaApply(sheet) {
  const { job } = sheet;
  sheet.setTitle(`Apply: ${job.title}`);
  const next = jobUrl(job.id);
  if (!isSignedIn()) {
    sheet.body.innerHTML = `
      <div class="callout callout--accent">${icon('i-user')}<div class="callout__body">
        <p class="callout__title">Sign in to apply</p>
        <p>Applications on Leta go straight to the client or the Leta dispatch team. It takes a minute to create a free technician account.</p>
      </div></div>
      <div class="cluster">
        <a class="btn btn--primary" href="${esc(authUrl('signup', next, { role: 'field_tech' }))}">Create technician account</a>
        <a class="btn btn--secondary" href="${esc(authUrl('signin', next))}">Sign in</a>
      </div>`;
    sheet.setFoot(backButton());
    return;
  }
  if (!isTech()) {
    sheet.body.innerHTML = `<div class="callout callout--warning">${icon('i-info')}<div class="callout__body">
      <p class="callout__title">Applications are for technician accounts</p>
      <p>You’re signed in with a ${state.session.role === 'customer' ? 'client' : 'staff'} account. Sign in with a technician account to apply.</p></div></div>`;
    sheet.setFoot(backButton());
    return;
  }

  // Already applied?
  sheet.body.innerHTML = '<p class="text-soft">Checking your applications…</p>';
  const existing = job.sample ? null : await findExistingApplication(job.id);
  if (existing) {
    sheet.body.innerHTML = `<div class="callout callout--success">${icon('i-check-circle')}<div class="callout__body">
      <p class="callout__title">You applied ${esc(relativeTime(existing.createdAt))}</p>
      <p>Status: <strong>${esc(String(existing.status || 'submitted').replace(/_/g, ' '))}</strong>. You’ll get a notification when the client responds.</p></div></div>
      <a class="btn btn--secondary" href="/app/tech/#applications">View my applications</a>`;
    sheet.setFoot(backButton());
    return;
  }

  const hourly = job.pay?.period === 'hour';
  const name = state.session.profile?.displayName || state.session.user.displayName || '';
  sheet.body.innerHTML = `
    <form class="form" data-apply-form novalidate>
      <p class="text-sm">Applying as <strong>${esc(name || state.session.user.email)}</strong>. The client sees your profile, note and rate.</p>
      <div class="field">
        <label class="field__label" for="apply-note">Note to the client <span class="field__optional">(optional)</span></label>
        <textarea class="textarea" id="apply-note" name="note" maxlength="1000" rows="4" placeholder="Relevant experience, tools you’ll bring, questions about scope…"></textarea>
      </div>
      <div class="form-grid">
        <div class="field">
          <label class="field__label" for="apply-rate">Your rate <span class="field__optional">(optional)</span></label>
          <div class="input-group"><span class="input-group__addon">$</span><input class="input" id="apply-rate" name="rate" type="number" inputmode="decimal" min="0" max="100000" step="1" placeholder="${job.pay?.min ?? ''}" /><span class="input-group__addon">${hourly ? '/hr' : 'total'}</span></div>
          <p class="field__help">Leave blank to accept the posted pay (${esc(formatPay(job.pay))}).</p>
        </div>
        <div class="field">
          <label class="field__label" for="apply-availability">Availability</label>
          <select class="select" id="apply-availability" name="availability">
            <option>As scheduled</option><option>Today or tomorrow</option><option>This week</option><option>Next week</option><option>Flexible — let’s discuss</option>
          </select>
        </div>
      </div>
      <p class="field__error" data-form-error role="alert"></p>
    </form>`;
  sheet.setFoot(`${backButton()}<button type="button" class="btn btn--primary" data-submit-apply>Send application</button>`);
  const submit = sheet.foot.querySelector('[data-submit-apply]');
  const form = sheet.body.querySelector('[data-apply-form]');
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    submit.click();
  });
  submit.addEventListener('click', async () => {
    const fd = new FormData(form);
    const rateRaw = String(fd.get('rate') || '').trim();
    const rate = rateRaw ? Number(rateRaw) : null;
    const errorEl = form.querySelector('[data-form-error]');
    errorEl.classList.remove('is-visible');
    if (rateRaw && (!Number.isFinite(rate) || rate < 0)) {
      errorEl.textContent = 'Enter a valid rate or leave it blank.';
      errorEl.classList.add('is-visible');
      return;
    }
    if (job.sample) {
      sheet.body.innerHTML = `<div class="callout callout--warning">${icon('i-info')}<div class="callout__body"><p class="callout__title">This is a sample listing</p><p>Nothing was sent. When live Leta jobs are posted, this form sends your application straight to the client.</p></div></div>`;
      sheet.setFoot(backButton());
      return;
    }
    setBusy(submit, true);
    try {
      const fb = await getFirebase();
      const payload = { jobId: job.id, note: String(fd.get('note') || '').trim().slice(0, 1000), availability: String(fd.get('availability') || '') };
      if (rate != null) payload.rate = rate;
      await fb.callable('applyToJob')(payload);
      sheet.body.innerHTML = `<div class="callout callout--success">${icon('i-check-circle')}<div class="callout__body"><p class="callout__title">Application sent</p><p>We’ll notify you when the client shortlists, hires or declines. You can withdraw any time from your portal.</p></div></div>
        <a class="btn btn--secondary" href="/app/tech/#applications">View my applications</a>`;
      sheet.setFoot(backButton());
      toast('Application sent.', { type: 'success' });
    } catch (err) {
      errorEl.textContent = friendlyError(err);
      errorEl.classList.add('is-visible');
    } finally {
      if (submit.isConnected) setBusy(submit, false);
    }
  });
}

async function findExistingApplication(jobId) {
  try {
    const fb = await getFirebase();
    const snap = await fb.getDocs(fb.query(fb.collection(fb.db, 'applications'), fb.where('techId', '==', state.session.uid), fb.where('jobId', '==', jobId), fb.limit(1)));
    return snap.empty ? null : { id: snap.docs[0].id, ...snap.docs[0].data() };
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ apply: guided */

function needsAccount(job, source) {
  if (source?.onboarding?.steps?.length) return true;
  if (job.applyMode === APPLY_MODES.EXTERNAL_GUIDED) return true;
  return Boolean(source?.signupUrl && job.kind === 'bid');
}

async function logTracker(job, status, extra = {}) {
  const existing = tracker.list().find((t) => t.jobId === job.id);
  const data = { jobId: job.id, title: job.title, sourceId: job.sourceId, sourceName: job.sourceName, url: safeUrl(job.externalUrl) || null, status, ...extra };
  if (existing) {
    await tracker.put(existing.id, data);
    return existing.id;
  }
  const quota = trackerQuota(state.session?.entitlements);
  if (quota.remaining <= 0) {
    toast(`Your tracker is full (${quota.limit} items on the free plan). Upgrade to Pro for unlimited tracking.`, { type: 'warning', action: { label: 'See Pro', href: '/pricing.html' } });
    return null;
  }
  return tracker.add({ ...data, notes: '' });
}

function renderGuidedApply(sheet) {
  const { job } = sheet;
  const source = getSource(job.sourceId);
  const flow = sheet.flow || (sheet.flow = { step: 1, registered: null, followUp: isoDay(Date.now() + 7 * 864e5) });
  const account = needsAccount(job, source);
  const sourceName = job.sourceName || source?.name || 'the source';
  const steps = source?.onboarding?.steps || [];
  const progress = launchpadProgress(job.sourceId);
  if (flow.registered == null && progress.status === 'approved') flow.registered = true;
  const reqs = [...new Set([...(job.requirements || []), ...(source?.onboarding?.requirements || source?.requirements || [])])];
  const handoffUrl = safeUrl(job.externalUrl);

  const stateOf = (n) => (flow.step > n ? 'done' : flow.step === n ? 'active' : 'todo');

  const step1 = `
    <p class="stepper__desc">Check you can meet these before you apply.</p>
    ${reqs.length ? `<ul class="check-group">${reqs.map((r, i) => `<li><label class="check"><input type="checkbox" name="req-${i}" /><span class="check__text">${esc(r)}</span></label></li>`).join('')}</ul>` : `<p class="text-sm text-soft">No specific requirements are listed. Read the full posting on ${esc(sourceName)} before you submit.</p>`}
    <div class="stepper__actions"><button type="button" class="btn btn--primary btn--sm" data-flow="next">Looks good — next</button></div>`;

  let step2;
  if (!account) {
    step2 = `<p class="stepper__desc">No account needed — ${esc(sourceName)} accepts applications on the original posting.</p>
      <div class="stepper__actions"><button type="button" class="btn btn--primary btn--sm" data-flow="next">Next</button></div>`;
  } else if (flow.registered === false) {
    const signup = externalLinkAttrs(source?.signupUrl);
    step2 = `
      <p class="stepper__desc">Get registered first — your progress is saved${isSignedIn() ? ' to your portal' : ' on this device'}.</p>
      ${steps.length ? `<ol class="stack stack--sm" role="list">${steps.map((s, i) => `<li><label class="check"><input type="checkbox" data-lp-step="${i}" ${progress.stepsDone.includes(i) ? 'checked' : ''} />
          <span class="check__text"><strong>${esc(s.title || `Step ${i + 1}`)}</strong>${s.detail ? `<span class="check__hint">${esc(s.detail)}</span>` : ''}</span></label>
          ${safeUrl(s.url) ? `<a class="text-sm" ${externalLinkAttrs(s.url)}>Open ${icon('i-external', 'icon--sm')}</a>` : ''}</li>`).join('')}</ol>`
        : `<p class="text-sm">${esc(source?.fitForLeta || `Create an account on ${sourceName} to respond.`)}</p>`}
      ${source?.onboarding?.typicalApprovalTime || source?.typicalApprovalTime ? `<p class="text-sm text-muted">Typical approval: ${esc(source.onboarding?.typicalApprovalTime || source.typicalApprovalTime)}</p>` : ''}
      <div class="stepper__actions">
        ${signup ? `<a class="btn btn--secondary btn--sm" ${signup}>Register on ${esc(sourceName)} ${icon('i-external')}</a>` : ''}
        ${steps.length ? `<a class="btn btn--ghost btn--sm" href="/launchpad.html#${encodeURIComponent(job.sourceId)}">Full guide</a>` : ''}
        <button type="button" class="btn btn--primary btn--sm" data-flow="registered">I’m registered — next</button>
        <button type="button" class="btn btn--ghost btn--sm" data-flow="next">Skip for now</button>
      </div>`;
  } else {
    step2 = `<p class="stepper__desc">Are you registered on ${esc(sourceName)}?</p>
      <div class="stepper__actions">
        <button type="button" class="btn btn--primary btn--sm" data-flow="registered">Yes, I have an account</button>
        <button type="button" class="btn btn--secondary btn--sm" data-flow="not-registered">Not yet</button>
      </div>`;
  }

  const step3 = `
    <p class="stepper__desc">Opens the original posting on ${esc(sourceName)} in a new tab. We’ll add it to your tracker.</p>
    ${source?.access?.integrationMode === 'launchpad_only' ? `<p class="text-sm text-muted">Leta never logs in to ${esc(sourceName)} for you.</p>` : ''}
    ${job.sample ? `<p class="text-sm text-warning">Sample listing — ${handoffUrl ? `this opens ${esc(sourceName)}’s public search instead of a real posting.` : 'there is no live posting to open.'}</p>` : ''}
    <div class="stepper__actions">
      ${handoffUrl ? `<a class="btn btn--primary btn--sm" data-flow="handoff" ${externalLinkAttrs(handoffUrl)}>Continue to ${esc(sourceName)} ${icon('i-external')}</a>`
        : `<button type="button" class="btn btn--primary btn--sm" disabled>Continue to ${esc(sourceName)}</button>`}
      ${!handoffUrl ? '<button type="button" class="btn btn--ghost btn--sm" data-flow="next">Skip</button>' : ''}
    </div>`;

  const step4 = flow.step > 4
    ? ''
    : `<p class="stepper__desc">Did you submit your application on ${esc(sourceName)}?</p>
      <div class="field">
        <label class="field__label" for="followup">Follow up on <span class="field__optional">(optional)</span></label>
        <input class="input input--sm" type="date" id="followup" value="${esc(flow.followUp)}" />
      </div>
      <div class="stepper__actions">
        <button type="button" class="btn btn--primary btn--sm" data-flow="applied">Yes, I applied</button>
        <button type="button" class="btn btn--ghost btn--sm" data-flow="not-yet">Not yet</button>
      </div>`;

  const titles = ['Check the requirements', account ? `Your ${sourceName} account` : 'Account', `Continue to ${sourceName}`, 'Mark it applied'];
  const bodies = [step1, step2, step3, step4];
  const summaries = [
    reqs.length ? `${reqs.length} requirement${reqs.length === 1 ? '' : 's'} reviewed` : 'Reviewed',
    !account ? 'No account needed' : flow.registered ? 'Registered' : 'Skipped for now',
    'Posting opened',
    'Tracked',
  ];

  sheet.setTitle(`Apply via ${sourceName}`);
  if (flow.step > 4) {
    sheet.body.innerHTML = `<div class="callout callout--success">${icon('i-check-circle')}<div class="callout__body">
        <p class="callout__title">${flow.applied ? 'Marked as applied' : 'Saved to your tracker'}</p>
        <p>${flow.applied ? `We’ll remind you to follow up${flow.followUp ? ` on ${esc(formatDate(flow.followUp))}` : ''}.` : 'Come back and mark it applied when you submit.'} ${isSignedIn() ? '' : 'Your tracker is saved on this device — create a free account to keep it everywhere.'}</p>
      </div></div>
      <div class="cluster">${isSignedIn() && isTech() ? '<a class="btn btn--secondary" href="/app/tech/#tracker">Open my tracker</a>' : !isSignedIn() ? `<a class="btn btn--secondary" href="${esc(authUrl('signup', jobUrl(job.id), { role: 'field_tech' }))}">Create free account</a>` : ''}
      <a class="btn btn--ghost" href="/calculator.html?source=${encodeURIComponent(job.sourceId)}">${icon('i-calculator')}Check the profit</a></div>`;
    sheet.setFoot(backButton());
    return;
  }

  sheet.body.innerHTML = `
    <p class="text-sm text-soft">${esc(job.title)} · ${esc(formatLocation(job.location))}</p>
    <ol class="stepper" aria-label="Guided apply steps">
      ${bodies.map((b, i) => {
        const n = i + 1;
        const st = stateOf(n);
        return `<li class="stepper__step" data-state="${st}" ${st === 'active' ? 'aria-current="step"' : ''}>
          <span class="stepper__marker" aria-hidden="true"></span>
          <div class="stepper__content">
            <p class="stepper__title">${esc(titles[i])}<span class="sr-only"> — ${st === 'done' ? 'completed' : st === 'active' ? 'current step' : 'not started'}</span></p>
            ${st === 'active' ? b : st === 'done' ? `<p class="stepper__desc">${esc(summaries[i])}</p>` : ''}
          </div></li>`;
      }).join('')}
    </ol>`;
  sheet.setFoot(backButton());
  const active = sheet.body.querySelector('.stepper__step[data-state="active"]');
  active?.querySelector('button, a, input')?.focus({ preventScroll: false });

  sheet.body.onchange = async (e) => {
    const box = e.target.closest('[data-lp-step]');
    if (!box) return;
    try {
      await toggleLaunchpadStep(job.sourceId, Number(box.dataset.lpStep), box.checked);
    } catch (err) {
      toastError(err);
    }
  };
  sheet.body.onclick = async (e) => {
    const el = e.target.closest('[data-flow]');
    if (!el) return;
    const action = el.dataset.flow;
    try {
      if (action === 'next') flow.step += 1;
      else if (action === 'registered') {
        flow.registered = true;
        flow.step = 3;
        if (steps.length && launchpadProgress(job.sourceId).status !== 'approved') await setLaunchpadStatus(job.sourceId, 'approved');
      } else if (action === 'not-registered') {
        flow.registered = false;
        if (launchpadProgress(job.sourceId).status === 'not_started' && steps.length) await setLaunchpadStatus(job.sourceId, 'in_progress');
      } else if (action === 'handoff') {
        // Let the link open in a new tab; record it and advance.
        flow.trackerId = await logTracker(job, account && flow.registered === false ? 'registering' : 'interested');
        flow.step = 4;
      } else if (action === 'applied') {
        const date = sheet.body.querySelector('#followup')?.value || '';
        flow.followUp = date;
        flow.applied = true;
        await logTracker(job, 'applied', date ? { followUpAt: date } : {});
        flow.step = 5;
        toast('Marked as applied.', { type: 'success' });
      } else if (action === 'not-yet') {
        if (!flow.trackerId) flow.trackerId = await logTracker(job, 'interested');
        flow.step = 5;
      }
    } catch (err) {
      toastError(err);
    }
    renderGuidedApply(sheet);
  };
}

/* ------------------------------------------------------------------ saved searches */

async function saveSearch() {
  await alerts.ready();
  const quota = alertQuota(state.session?.entitlements);
  if (quota.remaining <= 0) {
    const dlg = openModal({
      title: 'Saved search limit reached',
      body: `<p>Your plan includes ${quota.limit} saved ${quota.limit === 1 ? 'search' : 'searches'}. <strong>Tech Pro</strong> gives you 25 saved searches with alerts when new matches are found (checked several times a day), unlimited tracker items and priority dispatch for $12/mo.</p>
        <p class="text-sm text-muted">You can also replace an existing saved search from your portal.</p>`,
      foot: `<a class="btn btn--ghost" href="${isSignedIn() ? '/app/tech/#alerts' : '/pricing.html'}">${isSignedIn() ? 'Manage saved searches' : 'See plans'}</a><button type="button" class="btn btn--primary" data-upgrade>Upgrade to Pro</button>`,
    });
    dlg.foot.querySelector('[data-upgrade]').addEventListener('click', async (e) => {
      if (!isSignedIn()) {
        window.location.assign(authUrl('signup', '/jobs.html', { plan: 'tech_pro_monthly', role: 'field_tech' }));
        return;
      }
      setBusy(e.currentTarget, true);
      try {
        await startCheckout('tech_pro_monthly');
      } catch (err) {
        toast(friendlyError(err, { context: 'checkout' }), { type: 'warning', timeout: 8000 });
        setBusy(e.currentTarget, false);
      }
    });
    return;
  }
  const name = describeQuery(state.query);
  const dlg = openModal({
    title: 'Save this search',
    body: `<form class="form" data-alert-form>
        <div class="field"><label class="field__label" for="alert-name">Name</label><input class="input" id="alert-name" name="name" maxlength="80" value="${esc(name)}" autofocus /></div>
        <fieldset class="fieldset"><legend>Notify me</legend>
          <label class="check"><input type="radio" name="channel" value="in_app" checked /><span class="check__text">In my Leta portal</span></label>
          <label class="check"><input type="radio" name="channel" value="email" ${isSignedIn() ? '' : 'disabled'} /><span class="check__text">By email${isSignedIn() ? '' : ' <span class="check__hint">Sign in to get email alerts</span>'}</span></label>
        </fieldset>
        <p class="text-sm text-muted">${isSignedIn() ? `You’re using ${quota.used} of ${quota.limit === Infinity ? 'unlimited' : quota.limit} saved searches.` : 'Saved on this device. Sign in and it moves to your account automatically.'}</p>
      </form>`,
    foot: '<button type="button" class="btn btn--ghost" data-close>Cancel</button><button type="button" class="btn btn--primary" data-save-alert>Save search</button>',
  });
  const form = dlg.body.querySelector('form');
  const save = dlg.foot.querySelector('[data-save-alert]');
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    save.click();
  });
  save.addEventListener('click', async () => {
    const fd = new FormData(form);
    setBusy(save, true);
    try {
      const { q, skills, kinds, categories, groups, states, remote, minHourly, sourceIds, applyModes } = state.query;
      await alerts.add({
        name: String(fd.get('name') || name).trim().slice(0, 80) || name,
        query: { q, skills, kinds, categories, groups, states, remote, minHourly, sourceIds, applyModes },
        active: true,
        channel: fd.get('channel') === 'email' ? 'email' : 'in_app',
      });
      dlg.close();
      toast('Search saved. We’ll let you know when new jobs match.', { type: 'success', action: isSignedIn() && isTech() ? { label: 'Manage', href: '/app/tech/#alerts' } : undefined });
    } catch (err) {
      toastError(err);
      setBusy(save, false);
    }
  });
}

/* ------------------------------------------------------------------ mobile filter sheet */

function openFilterSheet() {
  const sheet = openSheet({
    title: 'Filters',
    body: '',
    foot: '<button type="button" class="btn btn--ghost" data-action="clear-filters">Clear all</button><button type="button" class="btn btn--primary" data-close data-show-results>Show results</button>',
    className: 'filters-sheet',
  });
  // Move the live form into the sheet (keeps state and listeners) and back on close.
  sheet.body.append(els.filterForm);
  const label = () => {
    const n = filteredJobs().length;
    const btn = sheet.foot.querySelector('[data-show-results]');
    if (btn) btn.textContent = `Show ${n} result${n === 1 ? '' : 's'}`;
  };
  label();
  const onChange = () => label();
  els.filterForm.addEventListener('leta:filters', onChange);
  sheet.foot.addEventListener('click', (e) => {
    if (e.target.closest('[data-action="clear-filters"]')) clearFilters();
  });
  sheet.onClose(() => {
    els.filterForm.removeEventListener('leta:filters', onChange);
    els.rail.append(els.filterForm);
    els.filterToggle.setAttribute('aria-expanded', 'false');
  });
  els.filterToggle.setAttribute('aria-expanded', 'true');
}

function clearFilters() {
  state.query = { ...queryFromParams(''), q: '' };
  els.keyword.value = '';
  els.location.value = '';
  update();
  els.filterForm.dispatchEvent(new CustomEvent('leta:filters'));
}

/* ------------------------------------------------------------------ boot */

function bindEvents() {
  els.filterForm.addEventListener('submit', (e) => e.preventDefault());
  els.filterForm.addEventListener('click', (e) => {
    const chipBtn = e.target.closest('[data-facet]');
    if (chipBtn) {
      const { facet, value } = chipBtn.dataset;
      const list = new Set(state.query[facet]);
      if (list.has(value)) list.delete(value);
      else list.add(value);
      state.query = { ...state.query, [facet]: [...list] };
      update();
      els.filterForm.dispatchEvent(new CustomEvent('leta:filters'));
      return;
    }
    if (e.target.closest('[data-action="clear-filters"]')) clearFilters();
  });
  els.filterForm.addEventListener('change', (e) => {
    const f = e.target.dataset.filter;
    if (f === 'remote') state.query = { ...state.query, remote: e.target.checked };
    else if (f === 'minHourly') state.query = { ...state.query, minHourly: Number(e.target.value) || null };
    else return;
    update();
    els.filterForm.dispatchEvent(new CustomEvent('leta:filters'));
  });

  els.activeChips.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-remove]');
    if (!btn) return;
    const { remove, value } = btn.dataset;
    if (remove === 'q') {
      state.query = { ...state.query, q: '' };
      els.keyword.value = '';
    } else if (remove === 'remote') state.query = { ...state.query, remote: false };
    else if (remove === 'minHourly') state.query = { ...state.query, minHourly: null };
    else state.query = { ...state.query, [remove]: state.query[remove].filter((v) => v !== value) };
    update();
  });

  els.searchForm.addEventListener('submit', (e) => {
    e.preventDefault();
    applySearchInputs();
  });
  els.keyword.addEventListener('input', debounce(() => applySearchInputs({ fromTyping: true }), 300));

  els.sort.addEventListener('change', () => {
    state.sort = els.sort.value;
    update();
  });
  els.more.addEventListener('click', () => {
    state.shown += PAGE_SIZE;
    renderResults();
    els.list.querySelectorAll('li')[state.shown - PAGE_SIZE]?.querySelector('a')?.focus();
  });
  els.filterToggle.addEventListener('click', openFilterSheet);

  document.addEventListener('click', (e) => {
    const save = e.target.closest('[data-action="save"][data-job-id]');
    if (save) {
      e.preventDefault();
      handleSave(save.dataset.jobId, save);
      return;
    }
    if (e.target.closest('[data-action="save-search"]')) {
      saveSearch();
      return;
    }
    if (e.target.closest('main [data-action="clear-filters"]') && !els.filterForm.contains(e.target)) {
      clearFilters();
      return;
    }
    const link = e.target.closest('a[data-job-link]');
    if (link && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0) {
      e.preventDefault();
      openJob(link.dataset.jobId);
    }
  });

  window.addEventListener('hashchange', routeHash);
  window.addEventListener('popstate', routeHash);
}

function applySearchInputs({ fromTyping = false } = {}) {
  const kw = els.keyword.value.trim().slice(0, 120);
  const loc = els.location.value.trim();
  const next = { ...state.query, q: kw };
  if (!fromTyping) {
    const code = normalizeState(loc);
    if (loc && code) next.states = [code];
    else if (loc) next.q = [kw, loc].filter(Boolean).join(' ');
    else if (state.query.states.length === 1 && !loc) next.states = [];
  }
  state.query = next;
  update();
}

function routeHash() {
  const m = window.location.hash.match(/^#job=(.+)$/);
  if (m) {
    openJob(decodeURIComponent(m[1]), { fromHash: true });
  } else if (state.sheet?.el.open) {
    state.sheet.close();
  }
}

async function main() {
  Object.assign(els, {
    searchForm: $('[data-search-form]'),
    keyword: $('#job-q'),
    location: $('#job-loc'),
    rail: $('[data-filter-rail]'),
    filterForm: $('[data-filter-form]'),
    filterToggle: $('[data-filter-toggle]'),
    filterCount: $('[data-filter-count]'),
    activeChips: $('[data-active-filters]'),
    sort: $('#job-sort'),
    count: $('[data-result-count]'),
    summary: $('[data-result-summary]'),
    list: $('[data-job-list]'),
    empty: $('[data-job-empty]'),
    more: $('[data-more]'),
    notice: $('[data-sample-notice]'),
    error: $('[data-feed-error]'),
    closed: $('[data-closed-platforms]'),
    deep: $('[data-deep-links]'),
  });

  els.keyword.value = state.query.q;
  if (state.query.states.length === 1) els.location.value = state.query.states[0];
  els.sort.innerHTML = Object.entries(SORTS).map(([id, label]) => `<option value="${id}" ${state.sort === id ? 'selected' : ''}>${esc(label)}</option>`).join('');
  els.list.innerHTML = Array.from({ length: 4 }, () => `<li>${skeletonCards(1)}</li>`).join('');
  els.list.setAttribute('aria-busy', 'true');

  onSession((s) => {
    state.session = s;
  });
  savedJobs.subscribe(() => syncSaveButtons(document, savedIdSet()));
  bindEvents();
  renderFilterForm();
  renderActiveChips();

  const feed = await loadJobs();
  state.jobs = feed.jobs;
  state.sample = feed.sample;
  state.loaded = true;
  els.notice.hidden = !feed.sample;
  renderFilterForm();
  update({ resetPaging: false });
  if (window.location.hash.startsWith('#job=')) routeHash();
}

main().catch((err) => {
  console.error(err);
  const box = document.querySelector('[data-feed-error]');
  if (box) {
    box.hidden = false;
    box.textContent = 'Something went wrong loading jobs. Please refresh the page.';
  }
});
