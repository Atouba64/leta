/**
 * /calculator.html — Paste-a-Ticket profitability calculator.
 *
 * Everything runs in the browser (parseTicketText + calculateProfit from core). The pasted text
 * never leaves the device unless the tech chooses "Save to tracker" (signed in), which stores
 * only the title, platform, link and the numbers — not the pasted text.
 *
 *   /calculator.html?source=field-nation   → platform preselected (fee prefilled)
 */
import {
  CALCULATOR_DEFAULTS,
  calculateProfit,
  ECONOMICS,
  getSource,
  launchpadSources,
  parseTicketText,
  SOURCES,
  ticketToCalculatorInput,
} from '../core/index.js';
import { authUrl, onSession, startCheckout } from '../session.js';
import { tracker, trackerQuota } from '../stores.js';
import { $, $$, copyText, debounce, esc, formatMoney, friendlyError, icon, openModal, setBusy, toast, toastError } from '../ui.js';

const PREFS_KEY = 'leta:calc:prefs';
const els = {};
const state = { payType: CALCULATOR_DEFAULTS.payType, parsed: null, session: null, lastResult: null };

const money0 = (n) => formatMoney(n, { cents: false });
const num = (el) => {
  if (!el || el.value === '') return null;
  const n = Number(el.value);
  return Number.isFinite(n) ? n : null;
};

function readPrefs() {
  try {
    return JSON.parse(localStorage.getItem(PREFS_KEY)) || {};
  } catch {
    return {};
  }
}

function savePrefs() {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify({ mileageRate: num(els.mileageRate), taxRatePct: num(els.taxRate), targetHourly: num(els.target), roundTrip: els.roundTrip.checked }));
  } catch {
    /* ignore */
  }
}

/* ------------------------------------------------------------------ platform select */

function platformOptions() {
  const techs = launchpadSources({ audience: 'technician' });
  const withFees = SOURCES.filter((s) => s.economics && !techs.includes(s));
  const all = [...techs, ...withFees].filter((s, i, arr) => arr.indexOf(s) === i).sort((a, b) => a.name.localeCompare(b.name));
  const marketplaces = all.filter((s) => s.category === 'b2b_marketplace' || s.economics);
  const others = all.filter((s) => !marketplaces.includes(s));
  const opt = (s) => `<option value="${esc(s.id)}">${esc(s.name)}${Number.isFinite(s.economics?.providerFeePct) ? ` (${s.economics.providerFeePct}% fee)` : ''}</option>`;
  return `<option value="">Direct client / not listed</option>
    ${marketplaces.length ? `<optgroup label="Field marketplaces">${marketplaces.map(opt).join('')}</optgroup>` : ''}
    ${others.length ? `<optgroup label="Other platforms">${others.map(opt).join('')}</optgroup>` : ''}`;
}

function applyPlatform(id, { prefillFee = true } = {}) {
  const source = id ? getSource(id) : null;
  els.platform.value = source ? source.id : '';
  const pct = source?.economics?.providerFeePct;
  if (prefillFee) els.feePct.value = Number.isFinite(pct) ? String(pct) : source ? els.feePct.value : '0';
  const note = source?.economics?.feeNote || (source && !source.economics ? 'We don’t have this platform’s fee on file — check its provider terms.' : '');
  els.feeNote.textContent = note;
  els.feeNote.hidden = !note;
  els.platformLink.innerHTML = source && source.onboarding?.steps?.length ? `<a href="/launchpad.html#${encodeURIComponent(source.id)}">${esc(source.name)} onboarding guide</a>` : '';
}

/* ------------------------------------------------------------------ pay type */

function setPayType(type) {
  state.payType = type;
  for (const b of $$('[data-pay-type]')) b.setAttribute('aria-pressed', String(b.dataset.payType === type));
  for (const p of $$('[data-pay-panel]')) p.hidden = p.dataset.payPanel !== type;
  els.maxHoursField.hidden = type === 'fixed';
}

/* ------------------------------------------------------------------ paste → prefill */

function readTicket() {
  const text = els.paste.value;
  if (!text.trim()) {
    els.parseStatus.innerHTML = '<span class="text-warning">Paste the ticket text first.</span>';
    els.paste.focus();
    return;
  }
  const parsed = parseTicketText(text);
  state.parsed = parsed;
  const source = parsed.sourceId ? getSource(parsed.sourceId) : els.platform.value ? getSource(els.platform.value) : null;
  const input = ticketToCalculatorInput(parsed, source);
  if (parsed.sourceId) applyPlatform(parsed.sourceId);
  else if (source) applyPlatform(source.id, { prefillFee: true });
  if (input.payType) setPayType(input.payType);
  if (input.amount != null) els[input.payType === 'hourly' ? 'rate' : 'amount'].value = String(input.amount);
  if (input.blended) {
    els.baseAmount.value = String(input.blended.baseAmount);
    els.baseHours.value = String(input.blended.baseHours);
    els.hourlyAfter.value = String(input.blended.hourlyAfter);
  }
  if (input.estHours != null) els.estHours.value = String(input.estHours);
  if (input.maxHours != null) els.maxHours.value = String(input.maxHours);
  if (input.travelMilesOneWay != null) {
    els.miles.value = String(input.travelMilesOneWay);
    // ~40 mph average including stops, rounded to 5 min.
    els.minutes.value = String(Math.max(5, Math.round((input.travelMilesOneWay / 40) * 60 / 5) * 5));
  }
  if (parsed.title) els.title.value = parsed.title;
  const found = [];
  if (parsed.payType) found.push(parsed.payType === 'blended' ? 'blended pay' : `${parsed.payType} pay`);
  if (parsed.estHours != null) found.push('hours');
  if (parsed.travelMilesOneWay != null) found.push('distance');
  if (parsed.sourceName) found.push(parsed.sourceName);
  if (parsed.location?.city || parsed.location?.state) found.push([parsed.location.city, parsed.location.state].filter(Boolean).join(', '));
  els.parseStatus.innerHTML = `${found.length ? `${icon('i-check-circle', 'icon--sm')} Found ${esc(found.join(' · '))}.` : 'We couldn’t read much from that — fill in the numbers below.'}
    ${parsed.missing.length ? ` <span class="text-warning">Check: ${esc(parsed.missing.join(', '))}.</span>` : ''}
    ${parsed.requirements.length ? `<details class="mt-2"><summary class="text-sm">Requirements we spotted (${parsed.requirements.length})</summary><ul class="list-check text-sm mt-2">${parsed.requirements.map((r) => `<li>${esc(r)}</li>`).join('')}</ul></details>` : ''}`;
  recalc();
  const firstMissing = parsed.missing.includes('pay') ? (state.payType === 'hourly' ? els.rate : els.amount) : parsed.missing.includes('estimated hours') ? els.estHours : parsed.missing.includes('distance') ? els.miles : null;
  if (firstMissing && window.matchMedia('(min-width: 1024px)').matches) firstMissing.focus();
}

/* ------------------------------------------------------------------ calculate */

function currentInput() {
  return {
    payType: state.payType,
    amount: state.payType === 'hourly' ? num(els.rate) ?? 0 : num(els.amount) ?? 0,
    blended: { baseAmount: num(els.baseAmount) ?? 0, baseHours: num(els.baseHours) ?? 0, hourlyAfter: num(els.hourlyAfter) ?? 0 },
    estHours: num(els.estHours) ?? 0,
    maxHours: state.payType === 'fixed' ? null : num(els.maxHours),
    travelMilesOneWay: num(els.miles) ?? 0,
    travelMinutesOneWay: num(els.minutes) ?? 0,
    roundTrip: els.roundTrip.checked,
    mileageRate: num(els.mileageRate) ?? ECONOMICS.irsMileageRate,
    platformFeePct: num(els.feePct) ?? 0,
    platformFeeFixed: num(els.feeFixed) ?? 0,
    expenses: { parking: num(els.parking) ?? 0, tolls: num(els.tolls) ?? 0, parts: num(els.parts) ?? 0, tools: num(els.tools) ?? 0, other: num(els.other) ?? 0 },
    taxRatePct: num(els.taxRate) ?? CALCULATOR_DEFAULTS.taxRatePct,
    targetHourly: num(els.target) ?? CALCULATOR_DEFAULTS.targetHourly,
  };
}

const VERDICT = {
  take: { tone: 'success', title: 'Take it', iconName: 'i-check-circle' },
  negotiate: { tone: 'warning', title: 'Negotiate first', iconName: 'i-handshake' },
  pass: { tone: 'danger', title: 'Pass', iconName: 'i-alert' },
};

function counterMessage(r, input) {
  const platform = els.platform.value ? getSource(els.platform.value)?.name : null;
  const travel = input.travelMilesOneWay ? `the ${Math.round(r.miles)}-mile ${input.roundTrip ? 'round trip' : 'drive'}` : 'travel';
  const ask = input.payType === 'hourly' && r.counterOffer.hourly ? `$${r.counterOffer.hourly}/hr` : `$${r.counterOffer.gross}`;
  return `Hi — thanks for sending this${platform ? ` on ${platform}` : ''}. I'd like to take it. Once I account for ${travel} and about ${r.hours.onsite} hour${r.hours.onsite === 1 ? '' : 's'} on site, I can do it for ${ask}${input.payType === 'fixed' ? ' total' : ''}. If that works, I'm ready to confirm the schedule. Thanks!`;
}

function recalc() {
  const input = currentInput();
  const r = calculateProfit(input);
  state.lastResult = { input, result: r };
  const empty = r.gross <= 0;
  const v = VERDICT[r.verdict];
  els.verdict.className = `callout callout--${empty ? 'info' : v.tone} calc-verdict`;
  els.verdict.innerHTML = empty
    ? `${icon('i-calculator')}<div class="callout__body"><p class="callout__title">Enter the pay to get a verdict</p><p>Paste a ticket above or type the numbers in.</p></div>`
    : `${icon(v.iconName)}<div class="callout__body"><p class="callout__title">${esc(v.title)}</p><p>${esc(r.verdictReason)}</p></div>`;

  els.hourly.textContent = r.effectiveHourly == null ? '—' : `${formatMoney(r.effectiveHourly)}/hr`;
  els.hourlyMeta.textContent = r.effectiveHourlyBeforeTax == null ? 'Add your time on site' : `${formatMoney(r.effectiveHourlyBeforeTax)}/hr before tax set-aside · target $${input.targetHourly}/hr`;
  els.hourlyMeta.className = `stat__meta ${r.effectiveHourly != null && r.effectiveHourly >= input.targetHourly ? 'stat__meta--up' : r.effectiveHourly != null ? 'stat__meta--down' : ''}`;
  els.net.textContent = formatMoney(r.netAfterTax);

  const row = (label, value, cls = '') => `<div class="calc-breakdown__row ${cls}"><span>${esc(label)}</span><span>${esc(value)}</span></div>`;
  els.breakdown.innerHTML = [
    row('Gross pay', formatMoney(r.gross)),
    row(`Platform fee (${input.platformFeePct}%${input.platformFeeFixed ? ` + ${formatMoney(input.platformFeeFixed)}` : ''})`, `− ${formatMoney(r.platformFee)}`),
    row(`Vehicle (${r.miles} mi × $${input.mileageRate})`, `− ${formatMoney(r.vehicleCost)}`),
    r.otherExpenses ? row('Parking, tolls, parts & other', `− ${formatMoney(r.otherExpenses)}`) : '',
    row('Net before tax', formatMoney(r.netBeforeTax), 'calc-breakdown__row--total'),
    row(`Tax set-aside (${input.taxRatePct}%)`, `− ${formatMoney(r.taxSetAside)}`),
    row('You keep', formatMoney(r.netAfterTax), 'calc-breakdown__row--total'),
    row('Time', `${r.hours.onsite} h on site + ${r.hours.travel} h driving = ${r.hours.total} h`),
    row('Break-even pay', Number.isFinite(r.breakEvenGross) ? formatMoney(r.breakEvenGross) : '—'),
  ].join('');

  const showCounter = !empty && r.verdict !== 'take' && Number.isFinite(r.counterOffer.gross) && r.counterOffer.gross > r.gross;
  els.counter.hidden = !showCounter;
  if (showCounter) {
    els.counterAsk.textContent = input.payType === 'hourly' && r.counterOffer.hourly ? `$${r.counterOffer.hourly}/hr` : money0(r.counterOffer.gross);
    els.counterMsg.value = counterMessage(r, input);
  }
  els.warnings.innerHTML = r.warnings.map((w) => `<li>${esc(w)}</li>`).join('');
  els.warningsBox.hidden = !r.warnings.length;
}

/* ------------------------------------------------------------------ save to tracker */

async function saveToTracker(btn) {
  if (!state.session?.user) {
    openModal({
      title: 'Sign in to save tickets',
      body: '<p>Your tracker keeps every ticket and application in one place across Field Nation, WorkMarket, Leta and the rest. It’s free for up to 10 items.</p><p class="text-sm text-muted">The pasted ticket text is never saved — only the title, platform, link and the numbers.</p>',
      foot: `<a class="btn btn--ghost" href="${esc(authUrl('signin'))}">Sign in</a><a class="btn btn--primary" href="${esc(authUrl('signup', null, { role: 'field_tech' }))}">Create free account</a>`,
    });
    return;
  }
  await tracker.ready();
  const quota = trackerQuota(state.session.entitlements);
  if (quota.remaining <= 0) {
    const dlg = openModal({
      title: 'Your tracker is full',
      body: `<p>The free plan tracks up to ${quota.limit} tickets and applications. <strong>Tech Pro</strong> ($12/mo or $99/yr) gives you unlimited tracking, calculator history, 25 saved searches with alerts when new matches are found and priority dispatch.</p>`,
      foot: '<a class="btn btn--ghost" href="/app/tech/#tracker">Manage tracker</a><button type="button" class="btn btn--primary" data-upgrade>Upgrade to Pro</button>',
    });
    dlg.foot.querySelector('[data-upgrade]').addEventListener('click', async (e) => {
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
  const { input, result } = state.lastResult;
  const source = els.platform.value ? getSource(els.platform.value) : null;
  const title = els.title.value.trim().slice(0, 160) || `Ticket${source ? ` from ${source.name}` : ''}`;
  setBusy(btn, true);
  try {
    await tracker.add({
      title,
      sourceId: source?.id || 'direct',
      sourceName: source?.name || 'Direct client',
      url: state.parsed?.url || null,
      status: 'interested',
      notes: '',
      calc: {
        payType: input.payType,
        gross: result.gross,
        netAfterTax: result.netAfterTax,
        effectiveHourly: result.effectiveHourly,
        verdict: result.verdict,
        counterOffer: result.counterOffer.gross,
        hours: result.hours.total,
        miles: result.miles,
        platformFeePct: input.platformFeePct,
        targetHourly: input.targetHourly,
      },
    });
    toast('Saved to your tracker.', { type: 'success', action: { label: 'Open tracker', href: '/app/tech/#tracker' } });
  } catch (err) {
    toastError(err);
  } finally {
    setBusy(btn, false);
  }
}

/* ------------------------------------------------------------------ boot */

function main() {
  const ids = ['paste', 'title', 'platform', 'feePct', 'feeFixed', 'feeNote', 'platformLink', 'amount', 'rate', 'baseAmount', 'baseHours', 'hourlyAfter', 'estHours', 'maxHours', 'maxHoursField', 'miles', 'minutes', 'roundTrip', 'mileageRate', 'parking', 'tolls', 'parts', 'tools', 'other', 'taxRate', 'target', 'parseStatus', 'verdict', 'hourly', 'hourlyMeta', 'net', 'breakdown', 'counter', 'counterAsk', 'counterMsg', 'warnings', 'warningsBox', 'form'];
  for (const id of ids) els[id] = document.querySelector(`[data-calc="${id}"]`);

  els.platform.innerHTML = platformOptions();
  const prefs = readPrefs();
  els.mileageRate.value = String(prefs.mileageRate ?? ECONOMICS.irsMileageRate);
  els.mileageRate.nextElementSibling?.setAttribute('title', `IRS ${ECONOMICS.irsMileageRateYear} standard rate`);
  document.querySelector('[data-irs-year]').textContent = `IRS ${ECONOMICS.irsMileageRateYear} rate: $${ECONOMICS.irsMileageRate}/mi`;
  els.taxRate.value = String(prefs.taxRatePct ?? CALCULATOR_DEFAULTS.taxRatePct);
  els.target.value = String(prefs.targetHourly ?? CALCULATOR_DEFAULTS.targetHourly);
  els.roundTrip.checked = prefs.roundTrip ?? CALCULATOR_DEFAULTS.roundTrip;
  els.estHours.value = String(CALCULATOR_DEFAULTS.estHours);
  els.miles.value = String(CALCULATOR_DEFAULTS.travelMilesOneWay);
  els.minutes.value = String(CALCULATOR_DEFAULTS.travelMinutesOneWay);

  const preset = new URLSearchParams(window.location.search).get('source');
  applyPlatform(preset && getSource(preset) ? preset : '');
  setPayType(CALCULATOR_DEFAULTS.payType);

  for (const b of $$('[data-pay-type]')) b.addEventListener('click', () => {
    setPayType(b.dataset.payType);
    recalc();
  });
  els.platform.addEventListener('change', () => {
    applyPlatform(els.platform.value);
    recalc();
  });
  const live = debounce(() => {
    recalc();
    savePrefs();
  }, 120);
  els.form.addEventListener('input', live);
  els.form.addEventListener('change', live);
  els.form.addEventListener('submit', (e) => e.preventDefault());
  $('[data-action="read-ticket"]').addEventListener('click', readTicket);
  $('[data-action="clear-ticket"]').addEventListener('click', () => {
    els.paste.value = '';
    els.parseStatus.textContent = '';
    state.parsed = null;
    els.paste.focus();
  });
  els.paste.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      readTicket();
    }
  });
  $('[data-action="copy-counter"]').addEventListener('click', async () => {
    const ok = await copyText(els.counterMsg.value);
    toast(ok ? 'Message copied — paste it into the platform’s counter-offer box.' : 'Select the message and copy it manually.', { type: ok ? 'success' : 'warning' });
  });
  $('[data-action="save-tracker"]').addEventListener('click', (e) => saveToTracker(e.currentTarget));
  $('[data-action="reset"]').addEventListener('click', () => {
    els.form.reset();
    els.paste.value = '';
    els.parseStatus.textContent = '';
    state.parsed = null;
    els.mileageRate.value = String(ECONOMICS.irsMileageRate);
    els.taxRate.value = String(CALCULATOR_DEFAULTS.taxRatePct);
    els.target.value = String(CALCULATOR_DEFAULTS.targetHourly);
    els.estHours.value = String(CALCULATOR_DEFAULTS.estHours);
    els.miles.value = String(CALCULATOR_DEFAULTS.travelMilesOneWay);
    els.minutes.value = String(CALCULATOR_DEFAULTS.travelMinutesOneWay);
    els.roundTrip.checked = true;
    applyPlatform('');
    setPayType('fixed');
    savePrefs();
    recalc();
  });

  onSession((s) => {
    state.session = s;
    const btn = $('[data-action="save-tracker"]');
    btn.querySelector('[data-save-label]').textContent = s.user ? 'Save to tracker' : 'Save to tracker (sign in)';
  });
  recalc();
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', main, { once: true });
else main();
