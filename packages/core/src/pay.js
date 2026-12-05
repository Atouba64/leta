/**
 * Pay parsing & formatting.
 *
 * Normalized pay shape:
 *   { type: 'hourly' | 'fixed' | 'range' | 'unknown', min: number|null, max: number|null,
 *     currency: 'USD', period: 'hour' | 'job' | 'day' | 'week' | 'month' | 'year' | null }
 */

export function emptyPay() {
  return { type: 'unknown', min: null, max: null, currency: 'USD', period: null };
}

function toNumber(raw) {
  if (raw == null) return null;
  let s = String(raw).replace(/[$,\s]/g, '').toLowerCase();
  let mult = 1;
  if (s.endsWith('k')) {
    mult = 1000;
    s = s.slice(0, -1);
  }
  const n = Number.parseFloat(s);
  return Number.isFinite(n) ? Math.round(n * mult * 100) / 100 : null;
}

const PERIOD_PATTERNS = [
  ['hour', /(\/|per|an?|each)\s*(hr|hour)\b|\bhourly\b|\/h\b|\bph\b/i],
  ['day', /(\/|per|a)\s*day\b|\bdaily\b/i],
  ['week', /(\/|per|a)\s*(wk|week)\b|\bweekly\b/i],
  ['month', /(\/|per|a)\s*(mo|month)\b|\bmonthly\b/i],
  ['year', /(\/|per|a)\s*(yr|year|annum)\b|\bannual(ly)?\b|\bsalary\b/i],
  ['job', /\b(flat|fixed|per (job|visit|ticket|work order|site)|total|lump sum)\b/i],
];

function detectPeriod(context) {
  for (const [period, re] of PERIOD_PATTERNS) if (re.test(context)) return period;
  return null;
}

/**
 * Parse pay from free text. Picks the first money expression and reads its surrounding context.
 *   "$45/hr"                 → hourly 45
 *   "$35 - $50 per hour"     → range 35–50 hour
 *   "Flat rate $180"         → fixed 180 job
 *   "$85k-$95k salary"       → range 85000–95000 year
 */
export function parsePay(text) {
  const pay = emptyPay();
  if (!text) return pay;
  const s = String(text);
  const money = /\$\s?(\d{1,3}(?:,\d{3})+|\d+(?:\.\d{1,2})?)\s*(k)?\b(?:\s*(?:-|–|—|to)\s*\$?\s?(\d{1,3}(?:,\d{3})+|\d+(?:\.\d{1,2})?)\s*(k)?\b)?/i;
  const m = s.match(money);
  if (!m) return pay;

  const min = toNumber(m[1] + (m[2] || ''));
  const max = m[3] ? toNumber(m[3] + (m[4] || m[2] || '')) : null;
  const start = Math.max(0, m.index - 40);
  const context = s.slice(start, m.index + m[0].length + 40);
  let period = detectPeriod(context);

  if (!period) {
    // Heuristic: large numbers without a period are usually annual; small ones per hour.
    const ref = max ?? min;
    if (ref >= 20000) period = 'year';
    else if (ref != null && ref <= 150 && /\b(rate|hourly|hr)\b/i.test(s)) period = 'hour';
    else period = 'job';
  }

  pay.min = min;
  pay.max = max && max !== min ? max : null;
  pay.period = period;
  if (pay.max != null) pay.type = 'range';
  else if (period === 'hour') pay.type = 'hourly';
  else pay.type = 'fixed';
  return pay;
}

const PERIOD_SUFFIX = { hour: '/hr', day: '/day', week: '/wk', month: '/mo', year: '/yr', job: ' flat' };

function money(n) {
  if (n == null) return '';
  if (n >= 10000) return `$${Math.round(n / 1000)}k`;
  return Number.isInteger(n) ? `$${n}` : `$${n.toFixed(2)}`;
}

export function formatPay(pay) {
  if (!pay || pay.type === 'unknown' || pay.min == null) return 'Pay not listed';
  const suffix = PERIOD_SUFFIX[pay.period] || '';
  if (pay.max != null) return `${money(pay.min)}–${money(pay.max)}${suffix}`;
  return `${money(pay.min)}${suffix}`;
}

/** Rough hourly-equivalent for sorting/filtering (null when not derivable). */
export function hourlyEquivalent(pay, estHours = null) {
  if (!pay || pay.min == null) return null;
  const mid = pay.max != null ? (pay.min + pay.max) / 2 : pay.min;
  switch (pay.period) {
    case 'hour':
      return mid;
    case 'day':
      return mid / 8;
    case 'week':
      return mid / 40;
    case 'month':
      return mid / 173;
    case 'year':
      return mid / 2080;
    case 'job':
      return estHours ? mid / estHours : null;
    default:
      return null;
  }
}
