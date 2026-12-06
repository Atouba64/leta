import { parseTicketText, skillLabel } from './core/index.js';

const STAFF_PUBLISH_BASE = 'https://leta.repair/staff/#publish';
const SUPPORT_PHONE = '(470) 252-6681';

const el = (id) => document.getElementById(id);

let currentSkills = [];
let currentRequirements = [];
let currentTabUrl = '';

function redactSensitiveText(text) {
  return String(text || '')
    .replace(/\b(?:\+?1[-.\s]?)?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}\b/g, '[PHONE REDACTED UNTIL HIRE]')
    .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '[EMAIL REDACTED UNTIL HIRE]')
    .trim();
}

function encodeBase64Url(obj) {
  const json = JSON.stringify(obj);
  const bytes = new TextEncoder().encode(json);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function updateMargin() {
  const bill = Math.max(0, Number(el('clientPay').value) || 0);
  const pct = Math.min(80, Math.max(0, Number(el('marginPct').value) || 0));
  const payout = Math.round(bill * (1 - pct / 100));
  const profit = Math.max(0, Math.round(bill - payout));
  const unit = el('period').value === 'hour' ? '/hr' : el('period').value === 'day' ? '/day' : ' flat';
  el('marginSummary').textContent = `Advertise to Leta techs: $${payout}${unit} · Leta spread: $${profit}${unit}`;
  return { bill, pct, payout };
}

function applyParsedText(raw) {
  const text = String(raw || '').trim();
  if (!text) return;
  const parsed = parseTicketText(text);

  if (parsed.title && !el('title').dataset.edited) el('title').value = parsed.title.slice(0, 160);
  if (parsed.location?.city) el('city').value = parsed.location.city;
  if (parsed.location?.state) el('state').value = parsed.location.state;
  if (parsed.location?.zip) el('zip').value = parsed.location.zip;
  if (parsed.estHours != null) el('estHours').value = String(parsed.estHours);

  if (parsed.payType === 'hourly') {
    el('period').value = 'hour';
    if (parsed.amount != null) el('clientPay').value = String(parsed.amount);
  } else if (parsed.payType === 'fixed' && parsed.amount != null) {
    el('period').value = 'job';
    el('clientPay').value = String(parsed.amount);
  } else if (parsed.payType === 'blended' && parsed.blended?.baseAmount != null) {
    el('period').value = 'job';
    el('clientPay').value = String(parsed.blended.baseAmount);
  }

  currentSkills = Array.isArray(parsed.skills) ? parsed.skills : [];
  currentRequirements = Array.isArray(parsed.requirements) ? parsed.requirements : [];
  el('skillsLine').textContent = currentSkills.length
    ? `Skills: ${currentSkills.map(skillLabel).join(', ')}`
    : 'Skills: choose in Staff Console if needed';

  if (currentTabUrl.includes('barrister')) el('poster').value = 'Leta Dispatch (Barrister Partner)';
  else if (currentTabUrl.includes('fieldnation') || currentTabUrl.includes('workmarket')) {
    el('poster').value = 'Leta Dispatch (Managed Partner WO)';
  }

  updateMargin();
}

async function grabFromActiveTab() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id || !tab.url || !/^https?:/i.test(tab.url)) {
      el('status').textContent = 'Paste work-order email or ticket text above.';
      return;
    }
    currentTabUrl = tab.url;
    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => {
        const sel = window.getSelection()?.toString()?.trim();
        if (sel && sel.length >= 15) return sel.slice(0, 8000);
        return (document.body?.innerText || '').slice(0, 8000);
      },
    });
    const text = results?.[0]?.result || '';
    if (text.trim()) {
      el('raw').value = text.trim();
      applyParsedText(text);
      el('status').textContent = 'Extracted text from current tab. Review redaction & margin before publishing.';
    } else {
      el('status').textContent = 'No text found in tab — highlight text or paste manually.';
    }
  } catch (err) {
    el('status').textContent = 'Highlight text on the page and click Re-read tab, or paste directly.';
  }
}

function buildPayload() {
  const { payout } = updateMargin();
  const rawDesc = el('raw').value.trim();
  const safeDesc = el('redactPii').checked ? redactSensitiveText(rawDesc) : rawDesc;
  const applyMode = el('applyMode').value;
  return {
    title: el('title').value.trim() || 'IT Field Service Dispatch',
    description: safeDesc.slice(0, 12000),
    kind: 'gig',
    workType: 'onsite',
    city: el('city').value.trim() || '',
    state: el('state').value.trim().toUpperCase(),
    zip: el('zip').value.trim() || '',
    poster: el('poster').value.trim() || 'Leta Dispatch',
    payMin: payout > 0 ? payout : undefined,
    period: el('period').value || 'job',
    estHours: Number(el('estHours').value) || undefined,
    skills: currentSkills,
    requirements: currentRequirements,
    applyMode,
    externalUrl: applyMode === 'leta' ? undefined : currentTabUrl || undefined,
  };
}

document.addEventListener('DOMContentLoaded', () => {
  el('title').addEventListener('input', () => {
    el('title').dataset.edited = '1';
  });
  el('raw').addEventListener('input', () => applyParsedText(el('raw').value));
  el('clientPay').addEventListener('input', updateMargin);
  el('marginPct').addEventListener('input', updateMargin);
  el('period').addEventListener('change', updateMargin);

  el('btn-grab').addEventListener('click', () => void grabFromActiveTab());

  el('btn-send').addEventListener('click', async () => {
    const payload = buildPayload();
    if (!payload.title || payload.title.length < 4) {
      el('status').textContent = 'Enter a title (at least 4 characters).';
      return;
    }
    const token = encodeBase64Url(payload);
    const url = `${STAFF_PUBLISH_BASE}/${token}`;
    await chrome.tabs.create({ url });
    el('status').textContent = 'Opened Leta Staff Publish with prefilled draft!';
  });

  el('btn-copy-sms').addEventListener('click', async () => {
    const p = buildPayload();
    const loc = [p.city, p.state, p.zip].filter(Boolean).join(', ') || 'your area';
    const unit = p.period === 'hour' ? '/hr' : p.period === 'day' ? '/day' : ' flat';
    const payLine = p.payMin ? `$${p.payMin}${unit}` : 'confirm rate';
    const msg = `Leta 1099 Dispatch: ${p.title} in ${loc} (${payLine}). Apply on https://leta.repair/jobs.html or call/text ${SUPPORT_PHONE}.`;
    await navigator.clipboard.writeText(msg);
    el('status').textContent = 'Copied SMS / email outreach pitch to clipboard.';
  });

  void grabFromActiveTab();
});
